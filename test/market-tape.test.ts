import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { formatFeedStatus, isClosingSnapshot, marketTape, tapeSymbols } from '../src/market-tape.ts';
import { indexPollInterval } from '../src/feed.ts';

test('시세 수집 요약은 연결·수신·조회·실패를 구별하고 오래된 연결 표시는 내린다', () => {
  const now = new Date('2026-12-28T14:35:00Z');
  const value = {activeMarkets:['US'],phase:'connected',requested:5,receiving:0,polling:3,denied:1,overflow:2};
  const row = {updatedAt:now,value};
  assert.equal(formatFeedStatus(row,now), '미국 · 구독 연결됨 · 최근 30초 구독 수신 0/5 · 조회 대상 3 · 구독 거부 1 · 한도 초과 2');
  const gap = {...value,phase:'disconnected',lastTickAt:'2026-12-28T14:34:59Z'};
  assert.match(formatFeedStatus({...row,value:gap},now)!, /연결 끊김.*23:34:59 KST/);
  assert.equal(formatFeedStatus(row,new Date(+now+90_001)), '시세 수집 상태 갱신 대기');
  assert.equal(formatFeedStatus({...row,value:{phase:'closed'}},now), '장외 · 정규장 시세 구독 대기');
  assert.equal(formatFeedStatus(undefined,now),null);
});

test('장외 지수 조회 대기는 한국·미국 정규장 개장 시각을 넘기지 않는다', () => {
  for (const [market, open] of [
    ['KR', '2026-12-04T00:00Z'], ['US', '2026-12-28T14:30Z'], ['US', '2026-07-08T13:30Z'],
  ] as const) {
    assert.equal(indexPollInterval(market, new Date(Date.parse(open) - 3_600_000)), 900_000);
    assert.equal(indexPollInterval(market, new Date(Date.parse(open) - 7_000)), 7_000);
    assert.equal(indexPollInterval(market, new Date(open)), 15_000);
  }
});

test('시세 띠는 모의 조회, 전날 지수와 미래 시각을 실시간으로 표시하지 않는다', async () => {
  const now = new Date('2026-12-04T15:00Z');
  const recent = new Date(+now - 1000);
  const index = { market:'US', kind:'index', symbol:'NASDAQ', label:'NASDAQ', quality:'지수 조회',
    received_at:recent, price:5000, source_day:'2026-12-03', daily_change:-2,
    ix_change:-2, ix_price:5000, ix_at:recent, ix_day:'2026-12-03' };
  const stock = { market:'US', kind:'stock', symbol:'AAPL', name:'Apple', quality:'체결 구독',
    received_at:recent, source_time:new Date(+now-2000), price:100, prev_close:100, prev_day:'2026-12-03', last_day:null };
  const rows = [
    index,
    { ...index, symbol:'DOW', price:5100, source_day:null, daily_change:null },
    { ...index, symbol:'SP500', source_day:'2026-12-04', daily_change:null },
    stock,
    { ...stock, symbol:'MSFT', quality:'모의 조회 · 지연 가능', source_time:null },
    { ...stock, symbol:'AMD', source_time:new Date(+now + 1) },
    { ...stock, symbol:'NVDA', source_time:new Date(+now - 300_000) },
    { ...stock, symbol:'ABCD', source_time:null },
    { ...stock, symbol:'EXPIRED', source_time:new Date(+now-301_000), received_at:new Date(+now-300_000) },
  ];
  const client = { query:async () => ({rows}) } as unknown as Parameters<typeof marketTape>[0];
  const tape = await marketTape(client, [], now);
  assert.deepEqual(tape.items.filter(i => i.live).map(i => i.symbol), ['AAPL']);
  assert.deepEqual(tape.items.slice(0,3).map(i => i.changePct), [-2,null,null]);
  assert.deepEqual(tape.items.map(i => i.statusLabel), [
    '이전 시세','조회 · 지연 가능','조회 · 지연 가능','장중 구독','모의 조회 · 지연 가능',
    '시각 확인 필요','원본 지연','구독 · 시각 미확인','수신 지연',
  ]);
  assert.equal(tape.items[3].sourceTime,stock.source_time.toISOString());
  assert.equal(tape.items[3].sourceDay,'2026-12-04');
  assert.equal(tape.items[3].receivedAt,recent.toISOString());
  assert.equal(tape.items[4].sourceDay,null);
  assert.equal(tape.items[4].sourceTime,null);
  assert.equal(tape.closes.US.day, '2026-12-03');
  assert.equal(tape.closes.US.rows[0].changePct, -2);
  const afterClose = await marketTape(client, [], new Date('2026-12-04T21:00:01Z'));
  assert.ok(afterClose.items.every(i => !i.live));
  assert.equal(afterClose.items[0].statusLabel, '지난 시세');
  assert.equal(afterClose.items[3].statusLabel, '장외 · 구독');
});

test('시세 띠 기본 종목은 lab 시장 시세와 같은 지수 5개와 종목 4개', () => {
  assert.deepEqual(tapeSymbols.map((t) => t.symbol), ['KOSPI', 'KOSDAQ', 'NASDAQ', 'DOW', 'SP500', '005930', '000660', 'AAPL', 'MSFT']);
});
test('지수 조회값은 그날 정규장이 끝난 뒤 받은 것만 종가로 본다', () => {
  assert.equal(isClosingSnapshot('KR', '2026-12-03', new Date('2026-12-03T07:00Z')), true);
  assert.equal(isClosingSnapshot('KR', '2026-12-03', new Date('2026-12-03T05:00Z')), false);
  assert.equal(isClosingSnapshot('KR', '2026-12-03', new Date('2026-12-04T00:10Z')), true);
  assert.equal(isClosingSnapshot('US', '2026-12-03', new Date('2026-12-03T20:30Z')), false);
  assert.equal(isClosingSnapshot('US', '2026-12-03', new Date('2026-12-03T21:30Z')), true);
  assert.equal(isClosingSnapshot('US', null, new Date('2026-12-03T21:30Z')), false);
});
test('시세 띠는 지수 변동률, 전일 종가 대비 종목 등락, 보유 종목과 최신 확정 종가를 만든다',
  { skip: !process.env.TEST_EXTERNAL_DATABASE_URL }, async () => {
    const pool = new pg.Pool({ connectionString: process.env.TEST_EXTERNAL_DATABASE_URL });
    const schema = 'test_tape_' + randomUUID().replaceAll('-', '');
    try {
      await pool.query('CREATE SCHEMA ' + schema);
      const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./support/market-tape.mjs', import.meta.url)), schema], {
        encoding: 'utf8', timeout: 30_000,
        env: { ...process.env, APP_MODE: 'paper', DATABASE_URL: process.env.TEST_EXTERNAL_DATABASE_URL, PGOPTIONS: '-c search_path=' + schema },
      });
      assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
    } finally {
      await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await pool.end();
    }
  });
