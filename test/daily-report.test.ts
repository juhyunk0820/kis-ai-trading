import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { completedSession } from '../src/daily-report-data.ts';
import { collectDailyReport, finishDailyReport } from '../src/daily-report.ts';

const date = '2026-12-03';
const am = new Date(date + 'T08:30:00+09:00');
const pm = new Date(date + 'T18:00:00+09:00');

test('아침과 저녁의 국내·미국 최근 완료 거래일 및 미국 휴장', () => {
  assert.equal(completedSession('KR', am)?.date, '2026-12-02');
  assert.equal(completedSession('US', am)?.date, '2026-12-02');
  assert.equal(completedSession('KR', pm)?.date, date);
  assert.equal(completedSession('US', pm)?.date, '2026-12-02');
  assert.equal(completedSession('US', new Date('2026-11-27T18:00:00+09:00'))?.date, '2026-11-25');
});

test('합성 및 키 미등록 시 사실 보고서, AI는 별도 허용 자료만 받고 오류를 재시도에 전달', async () => {
  const d = {
    title: '정기 보고서',
    lines: ['내부 표시 전용 시세 334455'],
    sources: ['Q1', 'local'],
    facts: [{ ref: 'Q1', data: { changePct: 2 } }],
  };
  const key = { model: 'synthetic-model', apiKey: 'non-secret-fixture' };
  const forbid = async () => {
    throw Error('의도하지 않은 모델 호출');
  };
  assert.equal((await finishDailyReport(d, 'fixture', key, forbid)).body, d.lines[0]);
  assert.equal((await finishDailyReport(d, 'paper', null, forbid)).body, d.lines[0]);
  const response =
    (evidence: string[]): typeof fetch =>
    async (_, request) => {
      const body = JSON.parse(String(request?.body));
      assert.doesNotMatch(body.input, /334455|non-secret-fixture|local/);
      assert.ok(body.input.includes('changePct'));
      assert.equal(body.store, false);
      return Response.json({
        status: 'completed',
        output: [
          {
            type: 'message',
            content: [{ type: 'output_text', text: JSON.stringify({ summary: '관측된 변화입니다.', evidence }) }],
          },
        ],
      });
    };
  assert.match((await finishDailyReport(d, 'paper', key, response(['Q1']))).body, /AI 해석\n관측된 변화/);
  await assert.rejects(finishDailyReport(d, 'paper', key, response(['local'])), /근거/);
  await assert.rejects(
    finishDailyReport(d, 'live', key, async () => Response.json({}, { status: 429 })),
    /OpenAI/,
  );
});

test(
  'PostgreSQL · 보고서는 각 시각에 알려진 지수·판단·체결·현금흐름·평가만 사용',
  { skip: !process.env.TEST_EXTERNAL_DATABASE_URL },
  async () => {
    const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
    const c = await pool.connect();
    const namespace = 'report_test_' + randomUUID().replaceAll('-', '');
    try {
      await c.query('BEGIN');
      await c.query('CREATE SCHEMA ' + namespace);
      await c.query('SET LOCAL search_path TO ' + namespace);
      for (const name of [
        'schema.sql',
        'external-schema.sql',
        'market-schema.sql',
        'daily-report-schema.sql',
        'daily-report-schema.sql',
        'sbh-news-schema.sql',
      ])
        await c.query(await readFile(new URL('../src/' + name, import.meta.url), 'utf8'));
      await c.query(`INSERT INTO quotes(market,symbol,name,price,currency,quality,as_of,source_day,daily_change_pct)
      VALUES('KR','KOSPI','코스피',1000,'POINT','legacy','2026-12-01T06:31Z','2026-12-01',NULL),
      ('KR','KOSPI','코스피',1010,'POINT','legacy','2026-12-02T06:31Z','2026-12-02',NULL),
      ('KR','KOSDAQ','코스닥',700,'POINT','legacy','2026-12-02T06:28Z','2026-12-02',2),
      ('KR','KOSPI','코스피',99999,'POINT','late','2026-12-02T23:31Z','2026-12-02',1),
      ('US','COMP','나스닥',12345,'POINT','legacy','2026-12-02T22:05Z',NULL,NULL),
      ('US','SP500','S&P 500',6200,'POINT','old','2026-11-30T22:05Z','2026-11-30',NULL)`);
      await c.query(`INSERT INTO research(id,market,title,summary,as_of,received_at,model_allowed) VALUES
      ('fed','WORLD','검증용 발표','자료','2026-12-02T10:00Z','2026-12-02T10:02Z',true),
      ('private','WORLD','로컬 전용 제목','자료','2026-12-02T10:00Z','2026-12-02T10:02Z',false),
      ('late','WORLD','뒤늦게 받은 발표','자료','2026-12-02T11:00Z','2026-12-03T00:01Z',true)`);
      await c.query(`INSERT INTO research(id,market,title,summary,source_url,as_of,received_at,model_allowed) VALUES
        ('SBH-report','WORLD','미국 증시 개장','경제 보도','https://www.sbhnews.com/news/test','2026-12-02T11:00Z','2026-12-02T11:01Z',true),
        ('SBH-late','WORLD','미국 증시 정정','나중에 받은 판','https://www.sbhnews.com/news/test','2026-12-02T11:00Z','2026-12-03T00:01Z',true)`);
      const morning = await collectDailyReport(c, 'market_brief', date, am, 'paper');
      assert.ok(morning.facts.some(f => f.ref === 'SBH-report'));
      assert.ok(!morning.facts.some(f => f.ref === 'SBH-late'));
      assert.match(morning.lines.join('\n'), /CC BY 4\.0/);
      const m = await finishDailyReport(morning, 'paper', null);
      assert.match(m.body, /코스피 · 1,010pt · 2026-12-01 마감 후 관측 대비 \+1.00%/);
      assert.match(m.body, /코스닥 .*장중 관측/);
      assert.match(m.body, /나스닥 종합 .*원천 거래일 미확인/);
      assert.match(m.body, /S&P 500 .*이전 거래일 2026-11-30/);
      assert.match(m.body, /다우 산업평균 · 기준 시각까지 관측 없음/);
      assert.ok(m.sources.includes('fed'));
      assert.ok(m.sources.includes('private'));
      assert.doesNotMatch(m.body, /99,999|뒤늦게/);
      assert.doesNotMatch(JSON.stringify(morning.facts), /로컬 전용 제목|12345/);

      await c.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,created_at) VALUES
      ('d1','KR','TST','테스트종목','KRX','2026-12-03','buy',10,111,'검증된 후보 근거','2026-12-02T23:45Z'),
      ('d2','KR','LATE','늦은 후보','KRX','2026-12-03','buy',1,100,'늦은 사유','2026-12-03T09:01Z'),
      ('d3','US','NEXT','다음 미국 거래일','NASD','2026-12-03','buy',1,100,'다음 세션','2026-12-03T00:00Z')`);
      await c.query(`INSERT INTO worker_state(key,value,updated_at) VALUES
     ('plan-US-2026-12-02','{"shortlist":8,"picks":0}','2026-12-02T14:03Z')`);
      await c.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,filled,filled_amount,status,trading_date,created_at,updated_at)
      VALUES('o1','d1','KR','TST','KRX','buy',10,111,4,440,'partial','2026-12-03','2026-12-03T02:00Z','2026-12-03T03:15Z')`);
      await c.query(
        `UPDATE orders SET filled=10,filled_amount=1100,status='filled',updated_at='2026-12-03T09:01Z' WHERE id='o1'`,
      );
      await c.query(`INSERT INTO external_order_observations(id,market,trading_date,broker_id,symbol,side,quantity,filled,filled_amount,status,classification,first_seen,last_seen)
      VALUES('ext','US','2026-12-02','broker-ref','AMER','sell',3,2,570,'partial','unresolved','2026-12-03T02:00Z','2026-12-03T02:00Z')`);
      const t = await finishDailyReport(
        await collectDailyReport(c, 'trade_review', date, pm, 'paper'),
        'paper',
        null,
      );
      assert.match(t.body, /테스트종목 .*매수 10주 · 지정가 111원/);
      assert.match(t.body, /검증된 후보 근거/);
      assert.match(t.body, /검토 8종목 · 선정 0건/);
      assert.match(t.body, /매수 · 주문 1건 · 누적 체결 4주 · 체결대금 440원/);
      assert.match(t.body, /계좌 관측 · 앱 주문과의 연결 미확인 · AMER .*570 USD/);
      assert.match(t.body, /매도 · 주문 0건 · 누적 체결 0주 · 체결대금 0 USD/);
      assert.doesNotMatch(t.body, /늦은 후보|다음 미국 거래일|1,100원/);

      await c.query(`INSERT INTO valuations(as_of,nav,cash_krw,holdings,account_details) VALUES
      ('2026-12-02T07:00Z',1000,1000,'[]',NULL),
      ('2026-12-03T08:59Z',1200,100,'[{"market":"KR","name":"국내보유","symbol":"TST","quantity":10,"valueKrw":1100,"weightPct":91.67}]','{"cash":{"KRW":100,"USD":null}}'),
      ('2026-12-03T09:01Z',9999999,66666,'[]',NULL)`);
      const portfolio = async () =>
        finishDailyReport(await collectDailyReport(c, 'portfolio_review', date, pm, 'paper'), 'paper', null);
      assert.match((await portfolio()).body, /누적 수익률 미확인/);
      await c.query(
        `INSERT INTO returns_ledger(day,external_krw,reviewed_at) VALUES('2026-12-03',100,'2026-12-03T08:59Z')`,
      );
      await c.query(
        `UPDATE returns_ledger SET external_krw=200,reviewed_at='2026-12-03T09:10Z' WHERE day='2026-12-03'`,
      );
      const p = await portfolio();
      assert.match(p.body, /전체 순자산 1,200원/);
      assert.match(p.body, /달러 현금 미확인/);
      assert.match(p.body, /국내보유 .*계좌 비중 91.67%/);
      assert.match(p.body, /누적 수익률 \+10.00%/);
      assert.doesNotMatch(p.body, /9,999,999/);
      for (const body of [p.body, t.body]) {
        assert.match(body, /국내 최근 완료 거래일 · 2026-12-03/);
        assert.match(body, /미국 최근 완료 거래일 · 2026-12-02/);
      }
    } finally {
      await c.query('ROLLBACK');
      c.release();
      await pool.end();
    }
  },
);
