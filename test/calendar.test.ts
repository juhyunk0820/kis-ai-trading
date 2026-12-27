import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isPlanningWindow, marketClock, readMarketCalendar } from '../src/market-calendar.ts';
import { skip, inDatabase } from './support/ontology.ts';
import type { ExecutionGateway } from '../src/execution.ts';
const phase = (market: 'KR' | 'US', time: string) => marketClock(market, new Date(time)).phase;

test('KR regular session is half-open and premarket analysis has a four-hour window', () => {
  assert.equal(phase('KR', '2026-12-02T19:59:59Z'), 'closed');
  assert.equal(phase('KR', '2026-12-02T20:00:00Z'), 'pre');
  assert.equal(phase('KR', '2026-12-02T23:59:59Z'), 'pre');
  assert.deepEqual(marketClock('KR', new Date('2026-12-03T00:00:00Z')), {
    date: '2026-12-03', phase: 'open', open: '2026-12-03T00:00:00.000Z', close: '2026-12-03T06:30:00.000Z',
  });
  assert.equal(phase('KR', '2026-12-03T06:29:59Z'), 'open');
  assert.equal(phase('KR', '2026-12-03T06:30:00Z'), 'post');
});

test('KR year opening and college entrance exam use the announced special hours', () => {
  assert.equal(phase('KR', '2026-01-02T00:00:00Z'), 'pre');
  assert.equal(phase('KR', '2026-01-02T01:00:00Z'), 'open');
  assert.equal(phase('KR', '2026-01-02T06:30:00Z'), 'post');
  assert.equal(phase('KR', '2026-11-19T00:00:00Z'), 'pre');
  assert.equal(phase('KR', '2026-11-19T07:29:59Z'), 'open');
  assert.equal(phase('KR', '2026-11-19T07:30:00Z'), 'post');
  for (const date of ['2026-06-03','2026-07-17','2026-12-25','2026-12-31','2027-02-09','2027-05-03','2027-12-31']) {
    assert.equal(phase('KR', date + 'T02:00:00Z'), 'closed', date);
  }
  for (const date of ['2027-11-18','2028-01-03']) {
    assert.deepEqual(marketClock('KR', new Date(date + 'T02:00:00Z')), {date, phase:'unknown', open:null, close:null});
  }
});

test('2027년 국내 첫 거래일은 09:30 장전 판단, 10:00 개장, 15:30 마감', () => {
  const at = (time:string) => new Date('2027-01-04T'+time+'+09:00');
  for (const [time,expected,planning] of [
    ['09:00:00','pre',false], ['09:29:59','pre',false], ['09:30:00','pre',true],
    ['09:59:59','pre',true], ['10:00:00','open',false], ['15:29:59','open',false], ['15:30:00','post',false],
  ] as const) {
    const now = at(time), session = marketClock('KR', now);
    assert.equal(session.phase,expected,time);
    assert.equal(isPlanningWindow(session,now,false),planning,time);
  }
  const unknown = new Date('2027-11-18T09:30:00+09:00');
  assert.equal(isPlanningWindow(marketClock('KR',unknown),unknown,true),false);
});

test('US uses New York dates and DST, including overnight Seoul dates', () => {
  assert.equal(phase('US', '2027-03-12T14:29:59Z'), 'pre');
  assert.equal(phase('US', '2027-03-12T14:30:00Z'), 'open');
  assert.equal(phase('US', '2027-03-15T13:30:00Z'), 'open');
  assert.equal(phase('US', '2027-11-08T13:30:00Z'), 'pre');
  assert.equal(marketClock('US', new Date('2026-12-04T02:00:00Z')).date, '2026-12-03');
  for (const date of ['2026-12-06','2026-11-26','2027-06-18','2027-07-05','2027-12-24']) {
    assert.equal(phase('US', date + 'T16:00:00Z'), 'closed', date);
  }
  for (const date of ['2026-11-27','2026-12-24','2027-11-26']) {
    assert.equal(phase('US', date + 'T17:59:59Z'), 'open');
    assert.equal(phase('US', date + 'T18:00:00Z'), 'post');
  }
  assert.equal(phase('US','2027-12-31T20:59:59Z'), 'open');
  assert.equal(phase('US','2028-01-03T16:00:00Z'), 'unknown');
});

test('장전·마감·미확정일에 모의 주문은 증권사 조회나 전송 전 보류한다', {skip}, () => inDatabase(async db => {
  const {sendIntent, fitsSession} = await import('../src/execution.ts');
  assert.equal(fitsSession('KR','2027-01-04',new Date('2027-01-04T10:00:00+09:00')),true);
  let calls = 0;
  const unavailable = () => { calls++; throw Error('달력 확인 전에 증권사 호출'); };
  const gateway = {buyableQuantity:unavailable,balances:unavailable,quote:unavailable,order:unavailable} as unknown as ExecutionGateway;
  for (const time of ['2027-01-04T09:59:59','2027-01-04T15:30:00','2027-11-18T10:00:00']) {
    for (const side of ['buy','sell'] as const) {
      const intent = {id:'calendar-'+side,market:'KR',symbol:'005930',exchange:'KOSPI',tradingDate:time.slice(0,10),
        side,quantity:1,price:70000} as const;
      assert.equal(await sendIntent(gateway,'paper',intent,()=>new Date(time+'+09:00')),'closed');
    }
  }
  assert.equal(calls,0);
  assert.equal((await db.query('SELECT 1 FROM orders')).rowCount,0);
}));

test('calendar updates reject overlapping exceptions, invalid dates and out-of-range changes', () => {
  const source = readFileSync(new URL('../src/sessions.json', import.meta.url), 'utf8');
  for (const invalidate of [
    (calendar: ReturnType<typeof readMarketCalendar>) => calendar.KR.closed.push('2026-02-31'),
    (calendar: ReturnType<typeof readMarketCalendar>) => calendar.KR.closed.push('2027-01-04'),
    (calendar: ReturnType<typeof readMarketCalendar>) => calendar.KR.closed.push('2029-01-02'),
    (calendar: ReturnType<typeof readMarketCalendar>) => calendar.US.special['2026-12-24'] = ['16:00','09:30'],
  ]) {
    const calendar = readMarketCalendar(source);
    invalidate(calendar);
    assert.throws(() => readMarketCalendar(JSON.stringify(calendar)));
  }
});
