import assert from 'node:assert/strict';
import test from 'node:test';
import {budgetPause} from '../src/chat-report.ts';
import {ModelRequestError} from '../src/model.ts';
import {BudgetError} from '../src/quality-budget.ts';
import {isPlanningWindow,marketClock} from '../src/market-calendar.ts';

test('budget holds use the next Seoul midnight and expose only a bounded reason',()=>{
  const event=new BudgetError('AI 비용 미확정으로 보류했습니다.');
  const stop=budgetPause(event,Date.parse('2026-12-31T14:59:59.999Z'))!;
  assert.equal(stop.nextAttempt,'2026-12-31T15:00:00.000Z');
  assert.match(stop.message,/비용 미확정.*2027-01-01 00:00 KST/);
  assert.equal(budgetPause(event,stop.until)?.nextAttempt,'2027-01-01T15:00:00.000Z');
  assert(!budgetPause(new BudgetError('sensitive'),stop.until)?.message.includes('sensitive'));
});
test('normal provider throttling and non-budget errors retain their retry policy',()=>{
  for(const error of [new ModelRequestError(429,'quota'),new BudgetError('conflict',409),new Error('BudgetError'),null])
    assert.equal(budgetPause(error),null);
});
test('the daily reset is not a delayed trading trigger in either planning window',()=>{
  const stop=budgetPause(new BudgetError('AI 일별 비용 한도 초과로 보류했습니다.'),Date.parse('2026-12-28T23:10:00+09:00'))!;
  const t=new Date(stop.until);
  for(const market of ['KR','US'] as const)assert.equal(isPlanningWindow(marketClock(market,t),t,true),false);
});
