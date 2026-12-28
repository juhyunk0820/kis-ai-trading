import {transaction} from './db.ts';
import {replayHash} from './model.ts';
import {ontologyEnabled,bindScope,privateRef,type Reader} from './ontology.ts';
import {fixedSplits} from './comparison-cohorts.ts';
import {sourceCheck} from './comparison-source.ts';
import {inspectReplay,recordings} from './quality-replay.ts';
import {delivery} from './ontology-proof.ts';
import {graphDocs} from './graph-docs.ts';
import {readChecks} from './ontology-checks.ts';
import {shadowOutcomes} from './shadow-evaluation.ts';
import {compareShadow,type ShadowInput} from './shadow-compare.ts';
import {GrantError} from './quality-grants.ts';

const policy='shadow-2';
const note='장 마감 후 원제안을 같은 조건에서 재검사합니다. 추가 위험 공시는 신규 매수만 제한합니다. 별도 Luna 합성 시험은 이 집계에 포함되지 않습니다. 주문·전략 변경은 실행하지 않습니다.';
// The recent list only limits navigation. A replay keeps its first automatic split.
async function list(c:Reader,now:Date,requested:string|null){
  if(!ontologyEnabled())throw new GrantError(403,'모의 환경에서만 제공됩니다.');
  const scope=await bindScope(c);
  const records=await recordings(requested,c);
  const fixed=await fixedSplits(c,scope);
  const items=[];
  for(const r of records){
    const inspected=inspectReplay(r,now);
    const {market,day,marker,revision}=inspected;
    const member=fixed.get(marker);
    let error=inspected.available?'':inspected.reason;
    if(member?.sourceDigest===null)error='집단 고정 당시 원본 미확인';
    else if(member){
      const check=await sourceCheck(c,scope,marker,now);
      if(!check.ok)error=check.reason;
      else if(check.digest!==member.sourceDigest)error='고정 집단의 원본 판본 불일치';
    }
    if(!error&&(!r.event?.marketCutoff||(await delivery(c,r.event)).status!=='verified'))
      error='전달 판본 또는 당시 기준 시각 미확인';
    items.push({marker,market,day,revision,available:!error,reason:error||'원본 대조 완료',
      split:member?.split??'pending'});
  }
  return {scope,records,items,fixed};
}

async function pair(c:Reader,requested:string,expectedRevision:string,now:Date){
  const {items:[row],records:[recording],scope,fixed}=await list(c,now,requested);
  if(!row?.available||row.revision!==expectedRevision||!recording?.request||!recording.event)
    throw new GrantError(409,'확인 가능한 장전 원본과 동일한 자료 판을 다시 선택하세요.');
  const e=recording.event,input=recording.request.input;
  const cutoff=new Date(e.marketCutoff!);
  const proof=await delivery(c,e);
  if(proof.status!=='verified')throw new GrantError(409,'원본 전달 내역을 확인할 수 없습니다.');
  const {day,market,marker,split,revision}=row;
  const sample=fixed.get(marker)?.digest??replayHash(['pending',marker,revision]);
  const extraBySymbol=new Map<string,ShadowInput['evidence']>();
  // No later ledger or price result enters the shadow input.
  const symbols=e.inputs.map(i=>i.symbol);
  for(let k=0;k<symbols.length;k+=5){
    const docs=await graphDocs(c,{market,day,at:cutoff,symbols:symbols.slice(k,k+5),
      question:'당시 원천',purpose:'graph_read',anchor:null},cutoff);
    const blocks=docs.filter(d=>d.source.startsWith('disclosure:')).map(d=>d.source.slice(11));
    const counter=new Set(blocks.length?(await c.query(`SELECT 'disclosure:'||receipt_no AS ref FROM disclosures
      WHERE receipt_no=ANY($1::text[]) AND severity='block' AND fetched_at<=$2`,[blocks,cutoff])).rows.map(d=>d.ref):[]);
    for(const d of docs){
      if(!d.symbol||proof.docs.some(p=>p.source===d.source))continue;
      const ev=extraBySymbol.get(d.symbol)??[];
      ev.push({ref:d.edition,relation:counter.has(d.source)?'counter':d.relation});
      extraBySymbol.set(d.symbol,ev);
    }
  }
  const itemsForPair:ShadowInput[]=e.inputs.map((i,k)=>({
    ref:i.ref,symbol:i.symbol,held:i.held,buyable:i.buyable,estimatedCashShares:i.estimatedCashShares,
    buyingPowerCheckedAt:i.buyingPowerCheckedAt,close:i.close,
    buyAllowed:input.inputs[k].buyAllowed!==false,gate:input.aiGate?.status==='stopped'?'stopped':i.gate,
    original:{kind:i.kind,quantity:i.quantity,price:i.price,blocked:i.blocked},
    evidence:[...i.evidence.map(ref=>({ref,relation:ref.startsWith('daily:')?'daily':'provided'})),...extraBySymbol.get(i.symbol)??[]]
  }));
  const inspected=inspectReplay(recording,now);
  if(!('priority' in inspected))throw new GrantError(409,'원제안 순서가 확인되지 않습니다.');
  const {priority}=inspected;
  const base={market,day,requestedAt:e.call.requestedAt,budgetUsd:e.basket?.budgetUsd??null,items:itemsForPair,priority};
  const baseDigest=replayHash([e.call.inputHash,e.strategyHash,e.strategyVersion]);
  const augmentedDigest=replayHash([baseDigest,base]);
  const result=compareShadow(base);
  const outcome=await shadowOutcomes(c,market,day,e.inputs,now);
  const rows=[];
  for(const [k,decision] of result.entries()){
    const candidate=e.inputs[k].candidateId;
    const check=candidate?(await readChecks(c,candidate,now))[0]:null;
    rows.push({...decision,extra:extraBySymbol.get(decision.symbol)?.length??0,
      evidence:itemsForPair[k].evidence.map(({ref,relation})=>({digest:replayHash(ref),relation})),levels:outcome[k].levels,
      check:check?'당시 실제 검사 · '+check.status+(check.available==null?'':' · 가능 '+check.available+'주'):null});
  }
  const proposals=(s:string)=>s==='buy'||s==='sell';
  const counts={before:rows.filter(r=>proposals(r.before)).length,after:rows.filter(r=>proposals(r.after)).length,
    changed:rows.filter(r=>r.changed).length};
  const summary={market,day,split,simulated:true,orders:0,calls:0,costUsd:0,counts,rows,
    marketHolds:{buy:!!e.holdReasons.buy,sell:!!e.holdReasons.sell},note};
  return {scope,marker,revision,split,sample,baseDigest,augmentedDigest,outcomesDigest:replayHash(summary),summary};
}

export async function shadowApi(method:string,body:Record<string,unknown>){
  const now=new Date(),started=performance.now();
  const run=method==='POST';
  if(!run&&method!=='GET')throw new GrantError(405,'조회 또는 비교 요청만 가능합니다.');
  const marker=typeof body.marker==='string'?body.marker:null;
  if((run||'marker' in body)&&(!marker||!privateRef('plan:'+marker)))
    throw new GrantError(422,'장전 회차를 확인하세요.');
  if(!run&&Object.keys(body).some(key=>key!=='marker'))throw new GrantError(422,'조회할 회차만 입력하세요.');
  const selected=run&&marker&&typeof body.revision==='string'?{marker,revision:body.revision}:null;
  if(run&&(!selected||Object.keys(body).length!==2))throw new GrantError(422,'회차와 원본 지문만 입력하세요.');
  return transaction(async c=>{
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ'+(run?'':' READ ONLY'));
    await c.query("SET LOCAL statement_timeout='5s'");
    if(!selected)return {items:(await list(c,now,marker)).items,note};
    const p=await pair(c,selected.marker,selected.revision,now);
    const keys=[p.scope,p.marker,p.revision,policy,p.split,p.baseDigest,p.augmentedDigest,p.outcomesDigest,p.sample];
    const {rows:[saved]}=await c.query(`INSERT INTO shadow_pairs(scope,marker,revision,policy,split,base_digest,
      augmented_digest,outcomes_digest,sample_digest,summary) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT(scope,marker,revision,policy,base_digest,augmented_digest,outcomes_digest,sample_digest)
      DO UPDATE SET marker=excluded.marker RETURNING id`,[...keys,p.summary]);
    return {...p.summary,id:saved.id,elapsedMs:Math.round(performance.now()-started),version:policy};
  });
}
