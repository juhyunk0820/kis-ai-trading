import assert from 'node:assert/strict';
import test from 'node:test';
import { automationSession, presentMarketAutomation } from '../src/automation-status.ts';
import { isPlanningWindow, marketClock } from '../src/market-calendar.ts';

const now = new Date('2026-12-04T04:40:00Z');
const session = automationSession('KR', now);
const trades = {
  market:'KR' as const, candidates:0, accepted:0, openOrders:0, unresolved:0,
  rejected:0, notSent:0, buyShares:0, sellShares:0, external:0, unclassified:0, strategyVersion:null,
};

test('an enabled market with no completed decision is distinct from an explicit hold', () => {
  const none = presentMarketAutomation(trades,session,[],now);
  assert.equal(none.decision,'이 거래일의 AI 판단 완료 기록 없음');
  const held = presentMarketAutomation(trades,session,[{key:'plan-KR-2026-12-04',value:{picks:0,shortlist:40}}],now);
  assert.match(held.decision,/전부 보류/);
  assert.ok(held.details.includes('1차 검토 40종목 · GPT 최종 선정 0종목'));
  assert.equal(held.accepted,0);
  assert.equal(held.buyShares,0);
});

test('미국장 전부 보류 시 매수·매도 판단 근거를 구분하고 과거 피드백을 보류 사유로 바꾸지 않는다', () => {
  const us = automationSession('US', now);
  const view = (picks:number, holdReasons?: unknown) => presentMarketAutomation({...trades, market:'US'}, us, [{
    key:'plan-US-' + us.day, value:{picks,shortlist:40,feedbackUsed:'지난 성과',holdReasons}
  }],now).details.join(' ');
  const reasons = {buy:'근거 부족',sell:'보유 종목 없음'};
  assert.match(view(0, reasons), /매수 보류 · 근거 부족.*매도 보류 · 보유 종목 없음/);
  assert.doesNotMatch(view(0),/지난 성과|매수 보류|매도 보류/);
  assert.doesNotMatch(view(1, reasons), /근거 부족/);
});

test('only confirmed app receipts and recorded app fills count toward automatic activity', () => {
  const view = presentMarketAutomation({...trades,candidates:3,accepted:1,openOrders:1,unresolved:1,buyShares:5,external:2,unclassified:1},session,[],now);
  assert.equal(view.accepted,1);
  assert.equal(view.buyShares,5);
  assert.equal(view.sellShares,0);
  assert.match(view.details.join(' '),/전송 결과 확인 중 1건/);
  assert.match(view.details.join(' '),/외부 주문 2건/);
  assert.match(view.details.join(' '),/출처 확인 중 1건/);
});

test('last market errors are dated and scoped, fresh executions supersede old diagnostics', () => {
  const stale = {key:'trading-KR',value:{day:'2026-12-03',ok:false,message:'old'},updatedAt:now};
  assert.deepEqual(presentMarketAutomation(trades,session,[stale],now).details,[]);
  const current = {...stale,value:{...stale.value,day:session.day}};
  assert.match(presentMarketAutomation(trades,session,[current],now).details[0],/이전 점검 기록/);
  const execution = {key:'execution-KR',value:{day:session.day,ok:true,holds:{power:2}}};
  const decision = {key:'decision-KR',value:{day:session.day,ok:false,message:'잔고 수집 대기'}};
  const view = presentMarketAutomation(trades,session,[current,execution,decision],now);
  assert.equal(view.decision,'잔고 수집 대기');
  assert.deepEqual(view.details,['매매 가능 수량 확인 2건']);
});

test('next premarket times use both exchange calendars, including weekends and US summer time', () => {
  assert.equal(session.phase,'정규장');
  assert.equal(session.nextOpen,'2026-12-07T00:00:00.000Z');
  const us = automationSession('US',now);
  assert.equal(us.day,'2026-12-04');
  assert.equal(us.phase,'개장 전');
  assert.equal(us.nextOpen,'2026-12-04T14:30:00.000Z');
  const summer = automationSession('US',new Date('2026-06-10T02:00Z'));
  assert.equal(summer.nextOpen,'2026-06-10T13:30:00.000Z');
  assert.match(presentMarketAutomation({...trades,market:'US'},us,[],now).schedule,/23:00 KST.*23:30 KST/);
});

test('missed paper planning can recover briefly after the exchange opens', () => {
  for (const [time,paper,live] of [
    ['2026-12-07T08:29:59+09:00',false,false],
    ['2026-12-07T08:30:00+09:00',true,true],
    ['2026-12-07T09:25:07+09:00',true,false],
    ['2026-12-07T09:30:00+09:00',false,false],
    ['2026-12-06T09:25:07+09:00',false,false],
  ] as const) {
    const t = new Date(time);
    assert.equal(isPlanningWindow(marketClock('KR',t),t,true),paper);
    assert.equal(isPlanningWindow(marketClock('KR',t),t,false),live);
  }
});

test('운용 데스크는 거래소별로 다음 미확정일과 현재 중지 사유를 구별한다', () => {
  const view = (time:string) => {
    const at = new Date(time);
    return presentMarketAutomation(trades,automationSession('KR',at),[],at);
  };
  assert.match(view('2026-12-30T15:30:00+09:00').schedule,/09:30 KST.*10:00 KST/);
  const today = view('2027-11-17T11:00:00+09:00');
  assert.equal(today.phase,'정규장');
  assert.match(today.schedule,/다음.*2027-11-18.*미확정/);
  const blocked = view('2027-11-18T09:30:00+09:00');
  assert.equal(blocked.phase,'거래 일정 미확인');
  assert.match(blocked.schedule,/2027-11-18.*미확정.*신규 주문.*중지.*대사/);
  assert.equal(automationSession('KR',new Date('2027-11-18T09:30:00+09:00')).nextOpen,null);
  assert.ok(automationSession('US',new Date('2027-11-18T09:30:00+09:00')).nextOpen);
});

test('AI 재량 게이트가 닫히면 이유와 보류 건수를 보여 준다', () => {
  const reason = 'AI 재량 매수 정지 · 최근 90일 매수 30건 · 5거래일 평균 -2.5% · 오른 비율 30%';
  const view = presentMarketAutomation({...trades,candidates:2},session,[
    {key:'plan-KR-2026-12-04',value:{picks:2,shortlist:40,aiGate:{status:'stopped',reason}}},
    {key:'execution-KR',value:{day:'2026-12-04',ok:true,holds:{aigate:2}}},
  ],now);
  assert.ok(view.details.includes(reason));
  assert.match(view.details.join(' '),/AI 재량 매수 정지로 보류 2건/);
  const open = presentMarketAutomation(trades,session,[{key:'plan-KR-2026-12-04',value:{picks:1,shortlist:40,aiGate:{status:'ok',reason:'AI 재량 매수 정상'}}}],now);
  assert.ok(!open.details.join(' ').includes('AI 재량'));
});
