import test from 'node:test';
import assert from 'node:assert/strict';
import {assetAllocation} from '../src/asset-allocation.ts';

const kr = {market:'KR' as const, symbol:'005930', name:'삼성전자', quantity:2, marketValue:300};
const us = {market:'US' as const, symbol:'AAPL', name:'Apple', quantity:3, marketValue:6};

test('allocation uses each deposit once and converts holdings at the same snapshot rate',()=>{
  const input = {holdings:[kr,us], fx:'100', cash_krw:'1100', account_details:{cash:{KRW:100,USD:10}}};
  const a=assetAllocation(input);
  assert.equal(a.scope,'combined');
  const [g]=a.groups;
  assert.equal(g.currency,'KRW');
  assert.equal(g.total,2000);
  assert.deepEqual(g.items.map(i=>[i.id,i.quantity,i.amount,i.weightPct]),[
    ['cash:KRW',null,100,5],['cash:USD',null,1000,50],['KR:005930',2,300,15],['US:AAPL',3,600,30],
  ]);
});
test('an unreported USD balance allows a domestic donut and leaves the USD portfolio indeterminate',()=>{
  const a=assetAllocation({holdings:[kr], cash_krw:null, fx:null, account_details:{cash:{KRW:100,USD:null}}});
  assert.equal(a.scope,'byCurrency');
  assert.match(a.notice!,/달러 예수금 미확인/);
  assert.equal(a.groups[0].total,400);assert.deepEqual(a.groups[0].items.map(i=>i.weightPct),[25,75]);
  assert.equal(a.groups[1].total,null);assert.equal(a.groups[1].items[0].amount,null);
});
test('without FX the domestic and overseas rings each use their own currency and denominator',()=>{
  const a=assetAllocation({holdings:[kr,{...us,valueKrw:0}],account_details:{cash:{KRW:0,USD:4}},fx:0});
  assert.equal(a.scope,'byCurrency');
  assert.deepEqual(a.groups.map(g=>[g.currency,g.total,g.items.map(i=>i.weightPct)]),[
    ['KRW',300,[0,100]],['USD',10,[40,60]],
  ]);
});
test('overseas settlement holdings pending reconciliation never produce an all-cash USD chart',()=>{
  const a=assetAllocation({holdings:[kr],account_details:{cash:{KRW:5,USD:1},overseasSecuritiesKrw:1},fx:100});
  assert.equal(a.scope,'byCurrency');
  assert.match(a.notice!,/보유 종목 대사 대기/);
  assert.equal(a.groups[0].total,305);
  assert.equal(a.groups[1].total,null);
  assert.equal(a.groups[1].items[0].amount,1);
});
test('older snapshots use the recorded combined cash equivalent and original KRW position values',()=>{
  const a=assetAllocation({holdings:[{...us,marketValue:null,valueKrw:750}],cash_krw:'250.0',fx:null});
  assert.equal(a.groups[0].total,1000);assert.deepEqual(a.groups[0].items.map(i=>i.weightPct),[25,75]);
  const incomplete=assetAllocation({holdings:[{...us,marketValue:null}],cash_krw:'250.0'});
  assert.equal(incomplete.groups[0].total,null);assert.equal(incomplete.groups[0].items[0].amount,250);
});
test('missing and negative components keep quantities visible without normalizing a partial portfolio to 100%',()=>{
  for(const marketValue of [null,-10,NaN]) {
    const a=assetAllocation({holdings:[{...kr,marketValue}],account_details:{cash:{KRW:100,USD:0}}});
    const domestic=a.groups[0];
    assert.equal(domestic.total,null);assert.ok(domestic.items.every(i=>i.weightPct===null));
    assert.equal(domestic.items[1].quantity,2);
    assert.equal(domestic.items[1].amount,marketValue===-10?-10:null);
  }
  assert.deepEqual(assetAllocation().groups,[]);
  const empty=assetAllocation({holdings:[],account_details:{cash:{KRW:0,USD:0}}});
  assert.equal(empty.groups[0].total,0);assert.ok(empty.groups[0].items.every(i=>i.weightPct===null));
});
