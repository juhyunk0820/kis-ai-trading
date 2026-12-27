import type {EvaluationCapture} from './strategy.ts';
import {bindScope,decisionKey,type Reader} from './ontology.ts';
import {delivery} from './ontology-proof.ts';
import {readScreen} from './ontology-screen.ts';
import {symbolPattern} from './semantic/refs.ts';

type PlanRow={marker:string;committed:boolean;event:EvaluationCapture|null;eventHash:string|null};
const plans=`WITH keys AS (
  SELECT key AS marker FROM worker_state WHERE key ~ '^plan-(KR|US)-[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  UNION SELECT marker FROM evaluation_runs)
  SELECT k.marker,w.key IS NOT NULL AS committed,e.event,
    encode(sha256(convert_to(e.event::text,'UTF8')),'hex') AS "eventHash"
  FROM keys k LEFT JOIN worker_state w ON w.key=k.marker LEFT JOIN evaluation_runs e USING(marker)`;

export function goodCapture(e:EvaluationCapture|null,marker:string):e is EvaluationCapture{
  if(!e || e.marker!==marker || marker!==`plan-${e.market}-${e.day}` || !e.call || !e.holdReasons ||
    !Array.isArray(e.inputs)||!e.inputs.length || !(Date.parse(e.marketCutoff??e.selectedAt)<=Date.parse(e.selectedAt)
    && Date.parse(e.selectedAt)<=Date.parse(e.decidedAt)))return false;
  const symbols=new Set<string>(),candidates=new Set<string>();
  for(const [index,i] of e.inputs.entries()){
    if(!i || i.ref!=='S'+(index+1)||typeof i.symbol!=='string'||!symbolPattern.test(i.symbol)||symbols.has(i.symbol)||
      !['buy','sell','hold','invalid','unselected'].includes(i.kind)||!Array.isArray(i.evidence))return false;
    const action=i.kind==='buy'||i.kind==='sell';
    if(action && i.side!==i.kind || i.candidateId && (!action||candidates.has(i.candidateId)))return false;
    symbols.add(i.symbol);
    if(i.candidateId)candidates.add(i.candidateId);
  }
  return (['buy','sell'] as const).every(side=>typeof e.holdReasons[side]==='string'&&
    (!e.holdReasons[side].trim()||!e.inputs.some(i=>i.kind===side)));
}
function entries(e:EvaluationCapture){
  const row=(input:string)=>({ref:'decision:'+e.marker+':'+input,input,evaluationId:e.market+'/'+e.day+'/'+input});
  return [
    ...e.inputs.map(i=>({...row(i.ref),symbol:i.symbol,name:i.name,rank:i.rank,kind:i.kind,side:i.side,
      proposed:i.quantity,allowed:i.effectiveQuantity,blocked:i.blocked??i.gate,candidateId:i.candidateId})),
    ...(['buy','sell'] as const).filter(s=>e.holdReasons[s].trim()).map(side=>({...row('market-'+side),
      symbol:null,name:'시장 전체',rank:null,kind:'market_hold',side,proposed:null,allowed:null,blocked:null,candidateId:null}))
  ];
}

// Index only accepted originals. A broken index never becomes a replacement original.
export async function indexPlans(c:Reader){
  await bindScope(c);
  await c.query(`UPDATE ontology_receipts h SET status='restricted',checked_at=clock_timestamp()
    WHERE h.status='verified' AND (
      NOT EXISTS (SELECT FROM evaluation_runs r JOIN ai_payloads p ON p.call_id::text=r.event#>>'{call,callId}'
        WHERE r.marker=h.marker AND p.request IS NOT NULL AND p.response IS NOT NULL)
      OR EXISTS (SELECT FROM ontology_request_items i WHERE i.marker=h.marker AND i.edition_id IS NOT NULL
        AND NOT EXISTS (SELECT FROM ontology_permitted_editions e WHERE e.id=i.edition_id)))`);
  await c.query(`DELETE FROM ontology_request_items i USING ontology_receipts r
    WHERE r.marker=i.marker AND r.status='restricted'`);
  const pending=await c.query<PlanRow>(`SELECT p.* FROM (${plans}) p LEFT JOIN ontology_receipts r USING(marker)
    WHERE committed AND event IS NOT NULL AND (r.marker IS NULL OR r.event_hash<>p."eventHash"
    OR (r.status<>'verified' AND r.checked_at<now()-interval '1 hour'))
    ORDER BY r.checked_at NULLS FIRST,p.marker DESC LIMIT 8`);
  for(const {marker,event:e,eventHash} of pending.rows){
    const valid=goodCapture(e,marker);
    const proof=valid?await delivery(c,e):null;
    await c.query('DELETE FROM ontology_receipts WHERE marker=$1',[marker]);
    await c.query('DELETE FROM ontology_decisions WHERE marker=$1',[marker]);
    await c.query(`INSERT INTO ontology_receipts(marker,input_hash,status,event_hash) VALUES($1,$2,$3,$4)`,
      [marker,e?.call?.inputHash??null,proof?.status??'invalid',eventHash]);
    if(!valid)continue;
    await c.query(`INSERT INTO ontology_decisions(marker,input_ref,symbol,kind,candidate_id)
      SELECT $1,input,symbol,kind,"candidateId" FROM jsonb_to_recordset($2) AS x(input text,symbol text,kind text,"candidateId" text)`,
      [marker,JSON.stringify(entries(e))]);
    if(proof?.status==='verified'){
      const rows=[
        ...proof.items.map((i,n)=>({...i,path:'inputs['+n+']'})),
        ...proof.docs.filter(d=>d.edition).map(d=>({path:d.path,edition:d.edition!.slice(8)}))
      ];
      await c.query(`INSERT INTO ontology_request_items(marker,path,input_ref,edition_id,close_value,power_shares,held_shares)
        SELECT $1,path,ref,edition,close,buyable,held FROM jsonb_to_recordset($2)
          AS x(path text,ref text,edition uuid,close numeric,buyable numeric,held numeric)`,[marker,JSON.stringify(rows)]);
    }
  }
  await c.query(`DELETE FROM ontology_request_items t USING ontology_editions e
    WHERE t.edition_id=e.id AND e.revoked_at IS NOT NULL`);
}

export async function readPlan(c:Reader,market:'KR'|'US',day:string){
  await bindScope(c);
  const marker='plan-'+market+'-'+day;
  const record=(await c.query<PlanRow>(plans+' WHERE k.marker=$1',[marker])).rows[0];
  const screen=await readScreen(c,market,day);
  const e=record?.event??null;
  const capture=!record?'absent':!record.committed?'orphan':!e?'missing':goodCapture(e,marker)?'present':'invalid';
  const verified=capture==='present'&&e?e:null;
  return {marker,market,day,capture,screen,marketCutoff:verified?.marketCutoff??verified?.selectedAt??null,
    decidedAt:verified?.decidedAt??null,entries:verified?entries(verified):[]};
}

// A missing/expired request does not lift a later withdrawal. A market-level reason
// and any single pick may quote any of the articles supplied in the same call.
async function withdrawnEvidence(c:Reader,e:EvaluationCapture){
  const ids=[...new Set(e.inputs.flatMap(i=>i.evidence).filter(id=>typeof id==='string'&&!id.startsWith('daily:')))];
  if(!ids.length)return false;
  return !!(await c.query(`SELECT 1 FROM unnest($1::text[]) ids(id)
    LEFT JOIN research r ON r.id=ids.id
    WHERE NOT r.model_allowed OR (ids.id LIKE 'SBH-%' AND (
      r.id IS NULL OR EXISTS(SELECT FROM research withdrawn WHERE withdrawn.id LIKE 'SBH-%'
        AND withdrawn.source_url=r.source_url AND NOT withdrawn.model_allowed)))
    LIMIT 1`,[ids])).rowCount;
}
export async function readDecision(c:Reader,raw:string){
  const k=decisionKey(raw);
  if(!k)return null;
  await bindScope(c);
  const rec=(await c.query<PlanRow>(plans+' WHERE k.marker=$1',[k.marker])).rows[0];
  if(!rec?.committed||!goodCapture(rec.event,k.marker))return null;
  const e=rec.event,row=entries(e).find(i=>i.input===k.input);
  if(!row)return null;
  const item=e.inputs.find(i=>i.ref===k.input);
  const proof=await delivery(c,e);
  if(proof.status==='missing'&&await withdrawnEvidence(c,e))proof.status='restricted';
  const cutoff=e.marketCutoff??e.selectedAt;
  const price=item?(await c.query(`SELECT revision,observed_at AS "observedAt",close::float8 AS close
      FROM price_revisions WHERE market=$1 AND symbol=$2 AND kind='stock' AND day=$3 AND observed_at<=$4 AND session_close<=$4
      ORDER BY revision DESC LIMIT 1`,[e.market,item.symbol,item.closeDay,cutoff])).rows[0]:null;
  return {...row,market:e.market,day:e.day,exchange:item?.exchange??null,
    strategy:e.strategyVersion,model:e.call.resolvedModel??e.call.model, prompt:e.call.promptVersion,
    marketCutoff:cutoff,cutoffExact:!!e.marketCutoff,requestedAt:e.call.requestedAt,decidedAt:e.decidedAt,
    reason:proof.status==='restricted'||proof.status==='mismatch'?null:item?item.reason:e.holdReasons[row.side!],price:item?.price??null,
    close:item?.close??null,closeDay:item?.closeDay??null,priceRevision:price&&price.close===item?.close?price:null,
    power:item?{shares:item.buyable,at:item.buyingPowerCheckedAt,estimate:item.estimatedCashShares,
      afterExchangeShares:item.afterExchangeQuantity??null,basket:e.basket??null}:null,
    eligible:item?.evidence.length??null,delivery:proof.status,citation:'unsupported' as const,
    sent:proof.items.find(i=>i.ref===k.input)??null,
    documents:proof.docs.filter(d=>!d.symbols.length||(item&&d.symbols.includes(item.symbol)))};
}

export async function planHealth(c:Reader){
  await bindScope(c);
  const {rows}=await c.query(`SELECT substring(p.marker,6,2) AS market,
    count(*) FILTER(WHERE committed)::int AS total,
    count(*) FILTER(WHERE committed AND r.status IS NOT NULL AND r.status<>'invalid' AND r.event_hash=p."eventHash")::int AS indexed,
    count(*) FILTER(WHERE committed AND r.status='verified' AND r.event_hash=p."eventHash"
      AND EXISTS(SELECT FROM ai_payloads a WHERE a.call_id::text=p.event#>>'{call,callId}'
        AND a.request IS NOT NULL AND a.response IS NOT NULL)
      AND NOT EXISTS(SELECT FROM ontology_request_items i WHERE i.marker=p.marker AND i.edition_id IS NOT NULL
        AND NOT EXISTS (SELECT FROM ontology_permitted_editions e WHERE e.id=i.edition_id)))::int AS verified,
    count(*) FILTER(WHERE committed AND event IS NULL)::int AS missing,
    count(*) FILTER(WHERE NOT committed)::int AS orphans,
    max(r.checked_at) AS "lastCheck"
    FROM (${plans}) p LEFT JOIN ontology_receipts r USING(marker) GROUP BY 1 ORDER BY 1`);
  return rows;
}
