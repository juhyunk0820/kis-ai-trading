import { transaction } from './db.ts';
import { mode } from './config.ts';
import type { PoolClient } from 'pg';
import { storeFiling } from './gurus.ts';
export const fixtureAt = '2026-12-03T01:24:00.000Z';
// 구루 화면 예시: invented investors (never real names) with real US CUSIPs, two quarters each.
async function seedGurus(c: Pick<PoolClient, 'query'>) {
  const names: Record<string, [string, string]> = { '037833100': ['APPLE INC', 'AAPL'], '594918104': ['MICROSOFT CORP', 'MSFT'], '67066G104': ['NVIDIA CORPORATION', 'NVDA'],
    '191216100': ['COCA COLA CO', 'KO'], '023135106': ['AMAZON COM INC', 'AMZN'], '02079K305': ['ALPHABET INC', 'GOOGL'] };
  for (const [cusip, [name, ticker]] of Object.entries(names))
    await c.query('INSERT INTO cusip_map(cusip,ticker,name) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [cusip, ticker, name]);
  const row = (cusip: string, shares: number, price: number, putCall: '' | 'put' | 'call' = '') => ({ cusip, putCall, issuer: names[cusip][0], title: 'COM', shares, value: shares * price });
  const seeds: [string, string, string, 'investor' | 'company' | 'fund', ReturnType<typeof row>[], ReturnType<typeof row>[]][] = [
    ['demo-0000001', '예시 가치투자자', 'Example Value Partners', 'investor',
      [row('037833100', 400000, 210), row('191216100', 900000, 62), row('023135106', 50000, 180)],
      [row('037833100', 300000, 230), row('191216100', 900000, 70), row('594918104', 40000, 510), row('037833100', 20000, 12, 'call')]],
    ['demo-0000002', '예시 성장투자자', 'Example Growth Capital', 'investor',
      [row('67066G104', 300000, 120), row('02079K305', 100000, 170)],
      [row('67066G104', 450000, 180), row('594918104', 80000, 510), row('037833100', 60000, 230)]],
    ['demo-0000003', '예시 연기금', 'Example Pension Fund', 'fund', [row('037833100', 2000000, 210)], [row('037833100', 2100000, 230), row('594918104', 900000, 510)]],
  ];
  for (const [cik, name, manager, grp, before, after] of seeds) {
    const { rows: [inv] } = await c.query<{ id: string }>(
      `INSERT INTO guru_investors(cik,name,manager,grp,intro,sec_name,checked_at) VALUES($1,$2,$3,$4,'합성 예시 자료 · 실제 투자자가 아닙니다',$3,$5) RETURNING id::text`,
      [cik, name, manager, grp, fixtureAt]);
    await storeFiling(c, inv.id, { accession: cik + '-26-1', period: '2026-06-30', filed: '2026-08-14', url: 'https://www.sec.gov/' }, before);
    await storeFiling(c, inv.id, { accession: cik + '-26-2', period: '2026-09-30', filed: '2026-11-14', url: 'https://www.sec.gov/' }, after);
  }
}

export async function seedFixture() {
  if (mode !== 'fixture') throw Error('샘플 데이터는 fixture 환경 전용입니다.');
  await transaction(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(4172502)');
    // Upgrade previously seeded fixture databases as well as fresh ones.
    const strategySeed = await c.query("INSERT INTO worker_state(key,value) VALUES('strategy-fixture-seeded','true') ON CONFLICT DO NOTHING RETURNING key");
    if (strategySeed.rowCount) {
      for (const [market,symbol,exchange,name,previous,close,volume] of [
        ['KR','005930','KOSPI','삼성전자',78000,78600,1800000],
        ['KR','000660','KOSPI','SK하이닉스',135000,131000,820000],
        ['KR','035420','KOSPI','NAVER',200000,215000,950000],
        ['US','AAPL','NASD','Apple',196,200,1200000],
        ['US','MSFT','NASD','Microsoft',420,400,680000],
        ['US','NVDA','NASD','NVIDIA',128,144,2600000],
      ]) {
        await c.query('INSERT INTO instruments(market,symbol,exchange,name,scanned_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
          [market,symbol,exchange,name,fixtureAt]);
        await c.query(`INSERT INTO daily_prices(market,symbol,day,close,volume)
          VALUES($1,$2,'2026-12-01',$3,$5),($1,$2,'2026-12-02',$4,$5) ON CONFLICT DO NOTHING`,[market,symbol,previous,close,volume]);
      }
    }
    if ((await c.query("INSERT INTO worker_state(key,value) VALUES('guru-fixture-seeded','true') ON CONFLICT DO NOTHING RETURNING key")).rowCount) await seedGurus(c);
    // 재무 체력 예시: invented annual figures, labelled as such in the source line.
    if ((await c.query("INSERT INTO worker_state(key,value) VALUES('financial-fixture-seeded','true') ON CONFLICT DO NOTHING RETURNING key")).rowCount) {
      const y = (year: number, revenue: number, operatingIncome: number, netIncome: number, assets: number, liabilities: number, currentAssets: number, currentLiabilities: number, capital: number | null, operatingCashFlow: number | null) =>
        ({ year, revenue, operatingIncome, netIncome, assets, liabilities, equity: assets - liabilities, currentAssets, currentLiabilities, capital, operatingCashFlow });
      for (const [market, symbol, unit, years] of [
        ['KR', '005930', 'KRW', [y(2025, 3.1e14, 3.4e13, 3.3e13, 5.2e14, 1.1e14, 2.2e14, 8.0e13, 9.0e11, null), y(2024, 2.9e14, 3.2e13, 3.4e13, 4.9e14, 1.0e14, 2.1e14, 7.6e13, 9.0e11, null)]],
        ['US', 'AAPL', 'USD', [y(2025, 4.0e11, 1.3e11, 1.1e11, 3.6e11, 2.9e11, 1.5e11, 1.6e11, null, 1.2e11), y(2024, 3.9e11, 1.2e11, 9.4e10, 3.6e11, 3.1e11, 1.5e11, 1.8e11, null, 1.2e11)]],
      ] as const)
        await c.query(`INSERT INTO financial_snapshots(market,symbol,data,fetched_at) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
          [market, symbol, JSON.stringify({ market, unit, source: '합성 예시 수치 · 실제 재무제표 아님', basis: '연결', years }), fixtureAt]);
    }
    // 공시 보드 예시: synthetic report names on fixture instruments; 'demo-' receipts have no DART link.
    if ((await c.query("INSERT INTO worker_state(key,value) VALUES('disclosure-fixture-seeded','true') ON CONFLICT DO NOTHING RETURNING key")).rowCount)
      for (const [n, symbol, corp, report, day, category, severity] of [
        [1, '005930', '삼성전자', '연결재무제표기준영업(잠정)실적(공정공시)', '2026-12-02', null, null],
        [2, '000660', 'SK하이닉스', '현금ㆍ현물배당결정', '2026-12-02', null, null],
        [3, '035420', 'NAVER', '주요사항보고서(전환사채권발행결정)', '2026-12-02', 'dilution', 'caution'],
        [4, '035420', 'NAVER', '임원ㆍ주요주주특정증권등소유상황보고서', '2026-12-02', null, null],
        [5, '005930', '삼성전자', '기업설명회(IR)개최(안내공시)', '2026-12-01', null, null],
      ] as const)
        await c.query(`INSERT INTO disclosures(receipt_no,market,symbol,corp_name,report_name,filer,received_date,category,severity)
          VALUES($1,'KR',$2,$3,$4,$3,$5,$6,$7) ON CONFLICT DO NOTHING`, ['demo-' + n, symbol, corp, report, day, category, severity]);
    const batchSeed = await c.query("INSERT INTO worker_state(key,value) VALUES('ax-batch-fixture','true') ON CONFLICT DO NOTHING RETURNING key");
    if (batchSeed.rowCount) {
      await c.query("INSERT INTO instruments(market,symbol,exchange,name,english_name) VALUES('US','AMD','NASD','AMD','Advanced Micro Devices') ON CONFLICT DO NOTHING");
      await c.query(`INSERT INTO quotes(market,symbol,name,price,currency,quality,as_of)
        VALUES ('US','NVDA','NVIDIA',144,'USD','최근 조회 예시','2026-12-03T15:58:00Z'),
               ('US','AMD','AMD',215,'USD','최근 조회 예시','2026-12-03T15:58:00Z') ON CONFLICT DO NOTHING`);
    }
    if ((await c.query("SELECT 1 FROM worker_state WHERE key='fixture-seeded'")).rowCount) return;
    const holdings = [
      {
        symbol: '005930',
        name: '삼성전자',
        market: 'KR',
        exchange: 'KRX',
        quantity: 200,
        valueKrw: 15720000,
        weightPct: 30,
      },
      {
        symbol: '000660',
        name: 'SK하이닉스',
        market: 'KR',
        exchange: 'KRX',
        quantity: 60,
        valueKrw: 7860000,
        weightPct: 15,
      },
      {
        symbol: 'AAPL',
        name: 'Apple',
        market: 'US',
        exchange: 'NASD',
        quantity: 40,
        valueKrw: 10480000,
        weightPct: 20,
      },
      {
        symbol: 'MSFT',
        name: 'Microsoft',
        market: 'US',
        exchange: 'NASD',
        quantity: 15,
        valueKrw: 7860000,
        weightPct: 15,
      },
    ];
    const values = [
      50000000, 50400000, 50100000, 50800000, 50700000, 51200000, 51000000, 51700000, 51500000, 52100000,
      51900000, 52400000,
    ];
    for (const [i, v] of values.entries()) {
      const stamp =
        i === values.length - 1 ? fixtureAt : new Date(Date.UTC(2026, 10, 3 + i * 2, 6, 30)).toISOString();
      await c.query('INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings,note) VALUES($1,$2,$3,$4,$5,$6)', [
        stamp,
        v,
        i === 11 ? 10480000 : null,
        i === 11 ? 1310 : null,
        JSON.stringify(i === 11 ? holdings : []),
        '합성 계좌 · 외부 입출금 없음',
      ]);
    }
    for (const [market, symbol, name, price, currency, quality, time] of [
      ['KR', '005930', '삼성전자', 78600, 'KRW', '체결 구독 예시', fixtureAt],
      ['KR', '000660', 'SK하이닉스', 131000, 'KRW', '체결 구독 예시', fixtureAt],
      ['US', 'AAPL', 'Apple', 200, 'USD', '최근 조회 예시', '2026-12-03T01:20:00Z'],
      ['US', 'MSFT', 'Microsoft', 400, 'USD', '최근 조회 예시', '2026-12-03T01:20:00Z'],
      ['KR', 'KOSPI', '코스피', 3218.4, 'POINT', '전일 종가 예시', '2026-12-02T06:30:00Z'],
      ['KR', 'KOSDAQ', '코스닥', 842.16, 'POINT', '전일 종가 예시', '2026-12-02T06:30:00Z'],
      ['US', 'COMP', '나스닥 종합', 20145.3, 'POINT', '정규장 종가 예시', '2026-12-02T21:00:00Z'],
      ['US', 'DJI', '다우', 45602.1, 'POINT', '정규장 종가 예시', '2026-12-02T21:00:00Z'],
      ['US', 'SPX', 'S&P 500', 6425.8, 'POINT', '정규장 종가 예시', '2026-12-02T21:00:00Z'],
    ]) {
      await c.query(
        'INSERT INTO quotes(market,symbol,name,price,currency,quality,as_of,source_time) VALUES($1,$2,$3,$4,$5,$6,$7,$7)',
        [market, symbol, name, price, currency, quality, time],
      );
    }
    await c.query(
      "INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,evidence,created_at,source) VALUES('D-024','KR','005930','삼성전자','KRX','2026-12-03','buy',10,78600,'장전 예시에서 거래량·가격 이력을 검토한 후보입니다. 실제 투자 판단이 아닙니다.', '[\"fixture-market\"]','2026-12-02T23:40Z','preopen')",
    );
    await c.query(
      "INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,filled,filled_amount,status,broker_id,trading_date,created_at,updated_at) VALUES('O-017','D-024','KR','005930','KRX','buy',10,78600,6,471600,'partial','SIM-017','2026-12-03','2026-12-03T00:00Z','2026-12-03T00:07Z')",
    );
    await c.query(
      "INSERT INTO journal(event_key,order_id,occurred_at,event,detail) VALUES('fixture-accepted','O-017','2026-12-03T00:00Z','접수','지정가 78,600원 · 10주'),('F-021','O-017','2026-12-03T00:07Z','부분체결','누적 6주 · 잔량 4주 · 비용 전 471,600원')",
    );
    await c.query(
      "INSERT INTO research(id,market,title,summary,as_of,model_allowed) VALUES('fixture-market','KR','장전 모의 데이터','가격과 거래량을 검토하는 재생 예시','2026-12-02T23:35Z',true)",
    );
    await c.query(
      "INSERT INTO reports(id,title,body,as_of,sources) VALUES('R-014','모의계좌 장중 평가 예시','전체 평가액 52,400,000원, 시작 대비 +4.80%. 삼성전자 10주 중 6주 체결, 나머지 4주는 미체결입니다.','2026-12-03T01:24Z','[\"D-024\",\"O-017\",\"F-021\"]')",
    );
    await c.query("INSERT INTO worker_state(key,value) VALUES('fixture-seeded','true')");
  });
}
