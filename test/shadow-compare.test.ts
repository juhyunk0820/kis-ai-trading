import assert from 'node:assert/strict';
import test from 'node:test';
import {compareShadow,type ShadowInput} from '../src/shadow-compare.ts';

const basis={market:'US' as const,day:'2026-12-28',requestedAt:'2026-12-28T14:00:00Z',budgetUsd:100};
const item=(patch:Partial<ShadowInput>={}):ShadowInput=>({
  ref:'S1',symbol:'AAA',close:20,held:0,buyable:7,estimatedCashShares:0,
  buyingPowerCheckedAt:'2026-12-28T13:59:00Z',buyAllowed:true,gate:null,
  original:{kind:'buy',quantity:3,price:20,blocked:null},
  evidence:[{ref:'daily:US:AAA:2026-12-24',relation:'daily'},{ref:'article:1',relation:'provided'}],...patch,
});
const other=item({ref:'S2',symbol:'BBB',evidence:[{ref:'edition:b',relation:'direct'}]});
const one=(patch:Partial<ShadowInput>={})=>compareShadow({...basis,items:[item(patch)]})[0];
const buy=(ref='S1',quantity=3,price=20)=>({ref,kind:'buy' as const,quantity,price});
const sell={kind:'sell',quantity:2,price:20,blocked:null};
const idle=(kind:'hold'|'unselected')=>({kind,quantity:null,price:null,blocked:null});

test('USD-only estimate of zero never overrides recent KIS quantity and FX-inclusive budget',()=>{
  const x=one();
  assert.equal(x.after,'buy');
  assert.equal(x.qtyAfter,3);
  assert.equal(x.changed,false);
  assert.match(x.reason,/결정론적 모사 · 추가 근거 없음 · 기존 판단 유지/);
  assert.match(x.reason,/KIS 확인 수량.*최신 매수 가능 수량 재확인/);
  assert.equal(one({buyable:0,estimatedCashShares:99}).newBlock,'quantity');
  assert.equal(one({buyable:null,estimatedCashShares:99}).newBlock,'unknown');
});

test('replay checks each quote timestamp against the historical request, including the ten-minute boundary',()=>{
  for(const t of [null,'oops','2026-12-28T13:50:00Z','2026-12-28T14:00:00.001Z','2026-12-28T13:59:00']){
    assert.equal(one({buyingPowerCheckedAt:t}).newBlock,'stale');
  }
  assert.equal(one({buyingPowerCheckedAt:'2026-12-28T13:50:00.001Z'}).after,'buy');
  assert.equal(one({buyingPowerCheckedAt:'2026-12-28T23:00:00+09:00'}).after,'buy');
});

test('a basket shares one budget, honors proposal priority and never mutates the snapshot',()=>{
  const input={...basis,items:[item(),other]};
  const copy=structuredClone(input);
  const a=compareShadow(input);
  assert.deepEqual(a.map(x=>[x.after,x.newBlock]),[['buy',null],['hold','budget']]);
  const b=compareShadow(input,[buy('S2'),buy()]);
  assert.deepEqual(b.map(x=>[x.ref,x.after]),[['S1','hold'],['S2','buy']]);
  assert.equal(b[0].changed,true);
  assert.deepEqual(input,copy);
  assert.deepEqual(compareShadow(input),a);
  assert.deepEqual(compareShadow(input,[buy(),buy('S2',2)]).map(x=>x.after),['buy','buy']);
});

test('no partial grants or credit for rejected proposals, sub-dollar stocks use 1/10000 USD',()=>{
  const input={...basis,budgetUsd:0.0003,items:[item(),other]};
  assert.deepEqual(compareShadow(input,[buy('S1',4,0.0001),buy('S2',3,0.0001)]).map(x=>x.after),['hold','buy']);
  assert.deepEqual(compareShadow(input,[buy('S1',2,0.0001),buy('S2',1,0.0001)]).map(x=>x.after),['buy','buy']);
  for(const budgetUsd of [null,0,NaN,Infinity,-5,59.99999]){
    assert.equal(compareShadow({...basis,budgetUsd,items:[item()]})[0].after,'hold');
  }
});

test('missing or unrecognized evidence prevents either side from trading',()=>{
  for(const original of [item().original,sell]){
    for(const evidence of [[],[{ref:'',relation:'daily'}],[{ref:'x',relation:'future'}]]){
      const x=one({original,evidence,held:4});
      assert.equal(x.after,'hold');
      assert.equal(x.qtyAfter,null);
      assert.match(x.reason,/근거/);
    }
    const valid=one({original,evidence:[{ref:'x',relation:'mention'}],held:4});
    assert.equal(valid.after,original.kind);
    assert.match(valid.reason,/추가 근거 대조/);
  }
});

test('additional risk disclosures only veto new buys, preserving both original proposals',()=>{
  const evidence=[...item().evidence,{ref:'x',relation:'counter'}];
  const x=one({evidence});
  assert.deepEqual([x.rawBefore,x.rawAfter,x.requestedBefore,x.requestedAfter],['buy','buy',3,3]);
  assert.deepEqual([x.before,x.after,x.qtyBefore,x.qtyAfter,x.oldBlock,x.newBlock,x.changed],
    ['buy','hold',3,null,null,'counter',true]);
  const y=one({evidence,original:sell,held:2});
  assert.deepEqual([y.before,y.after,y.qtyBefore,y.qtyAfter,y.newBlock,y.changed],['sell','sell',2,2,null,false]);
});

test('screening order differs from the strict original priority, which is shared unless explicitly simulated',()=>{
  const input={...basis,items:[item(),other,item({ref:'S3',symbol:'CCC',original:idle('hold')})],priority:['S2','S1']};
  const result=compareShadow(input);
  assert.deepEqual(result.map(r=>[r.ref,r.before,r.after,r.oldBlock,r.newBlock,r.changed]),[
    ['S1','hold','hold','budget','budget',false],['S2','buy','buy',null,null,false],['S3','hold','hold',null,null,false],
  ]);
  const alternative=compareShadow(input,[buy(),buy('S2'),{ref:'S3',kind:'hold',price:null,quantity:null}]);
  assert.deepEqual(alternative.map(r=>[r.before,r.after,r.changed]),
    [['hold','buy',true],['buy','hold',true],['hold','hold',false]]);
  for(const priority of [['S1'],['S1','S1'],['S1','S3'],['S2','unknown'],['S1','S2','S3']]){
    assert.throws(()=>compareShadow({...input,priority}),/우선순위/);
  }
});

test('blocked historical buys never masquerade as a change when limits are identical',()=>{
  for(const blocked of ['risk','quantity','budget','unknown']){
    const x=one({original:{...item().original,blocked}});
    assert.deepEqual([x.before,x.after,x.qtyBefore,x.qtyAfter,x.oldBlock,x.newBlock,x.changed],
      ['hold','hold',null,null,blocked,blocked,false]);
    assert.deepEqual([x.rawBefore,x.rawAfter,x.requestedBefore,x.requestedAfter],['buy','buy',3,3]);
  }
  for(const x of [one({buyable:1}),one({buyable:null}),one({gate:'stopped'}),one({buyingPowerCheckedAt:null})]){
    assert.equal(x.changed,false);
    assert.equal(x.oldBlock,x.newBlock);
  }
});

test('selling requires available holdings but does not depend on US buying power or buy-only vetoes',()=>{
  const sale=item({original:sell,held:2,buyAllowed:false,gate:'stopped',buyable:null,buyingPowerCheckedAt:null});
  const [a,b]=compareShadow({...basis,budgetUsd:50,items:[sale,other]});
  assert.equal(a.after,'sell');
  assert.match(a.reason,/최신 매도 가능 수량 재확인/);
  assert.equal(b.newBlock,'budget');
  assert.equal(one({...sale,held:1}).newBlock,'holding');
  assert.equal(one({...sale,held:null}).newBlock,'held');
  assert.equal(one({held:null}).newBlock,'held');
});

test('disclosure and AI buy gates persist, reduced quantities are checked once before debiting',()=>{
  assert.equal(one({buyAllowed:false}).newBlock,'risk');
  assert.equal(one({gate:'stopped'}).newBlock,'stopped');
  const x=one({gate:'reduced',buyable:1});
  assert.equal(x.requestedBefore,3);
  assert.equal(x.requestedAfter,3);
  assert.equal(x.qtyBefore,1);
  assert.equal(x.qtyAfter,1);
  assert.equal(x.changed,false);
  assert.match(x.reason,/수량 축소/);
  assert.equal(one({gate:'reduced',original:{...item().original,quantity:1}}).qtyAfter,1);
  const blocked=item({original:{...item().original,blocked:'risk'}});
  const [y]=compareShadow({...basis,items:[blocked]},[buy('S1',1)]);
  assert.deepEqual([y.oldBlock,y.newBlock,y.after],['risk','risk','hold']);
});

test('one-sided proposals preserve explicit hold and unselected, never invent a trade',()=>{
  const items=[item(),{...other,original:idle('hold')},item({ref:'S3',symbol:'CCC',original:idle('unselected')})];
  assert.deepEqual(compareShadow({...basis,items}).map(x=>[x.after,x.changed]),
    [['buy',false],['hold',false],['unselected',false]]);
  const shadow=compareShadow({...basis,items},[
    {ref:'S1',kind:'hold',quantity:null,price:null},buy('S2',2),{ref:'S3',kind:'unselected',quantity:null,price:null},
  ]);
  assert.deepEqual(shadow.map(x=>[x.after,x.changed]),[['hold',true],['buy',true],['unselected',false]]);
  assert.deepEqual(shadow.map(x=>[x.rawBefore,x.rawAfter,x.requestedBefore,x.requestedAfter]),
    [['buy','hold',3,null],['hold','buy',null,2],['unselected','unselected',null,null]]);
  assert.match(shadow[1].reason,/합성 제안 모사/);
});

test('external symbols, fingerprints, duplicate references and missing replies cannot change scope',()=>{
  const input={...basis,items:[item(),other]};
  for(const p of [buy('S3'),buy('S2'),{...buy(),symbol:'HACK'},{...buy(),inputHash:'other'}])
    assert.throws(()=>compareShadow(input,[p,buy('S2')]),/불일치/);
  assert.throws(()=>compareShadow(input,[buy()]),/불일치/);
  assert.throws(()=>compareShadow({...input,items:[item(),{...other,ref:'S1'}]}),/중복/);
  assert.throws(()=>compareShadow({...input,items:[item(),{...other,symbol:'AAA'}]}),/중복/);
  assert.throws(()=>compareShadow({...input,day:'2026-02-31'}),/불일치/);
  assert.throws(()=>compareShadow({...input,requestedAt:'unknown'}),/불일치/);
});

test('invalid sizes, missing price and out-of-grid prices cannot pass, price-only changes count',()=>{
  const input={...basis,items:[item()]};
  for(const quantity of [-1,0,1.5,NaN,Infinity,2147483648]){
    assert.equal(compareShadow(input,[buy('S1',quantity)])[0].newBlock,'invalid');
  }
  for(const price of [0,NaN,null,Infinity,1.001,0.00001]){
    assert.equal(compareShadow(input,[{...buy(),price}])[0].newBlock,'invalid');
  }
  assert.equal(compareShadow(input,[buy('S1',3,19.99)])[0].changed,true);
});

test('KR uses its recorded cash estimate and tick size, never a US budget',()=>{
  const original={kind:'buy',price:60000,quantity:1,blocked:null};
  const stock=item({symbol:'005930',close:60000,estimatedCashShares:1,buyable:null,buyingPowerCheckedAt:null,original});
  const input={...basis,market:'KR' as const,budgetUsd:null,items:[stock]};
  assert.equal(compareShadow(input)[0].after,'buy');
  assert.equal(compareShadow(input,[buy('S1',2,60000)])[0].newBlock,'quantity');
  assert.equal(compareShadow(input,[buy('S1',1,60001)])[0].newBlock,'invalid');
  assert.equal(compareShadow({...input,items:[{...stock,estimatedCashShares:null}]})[0].newBlock,'unknown');
});
