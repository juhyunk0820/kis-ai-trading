import {createHash} from 'node:crypto';
import {db,transaction} from './db.ts';
import type {Fact} from './graph-facts.ts';

type Saved={fresh:boolean;asOf:Date;status:'pending'|'done'|'failed';proofHash:string|null;ordered:string[];model:string|null};
type Receipt={callId:string;inputHash:string;model:string};
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const sha=/^[a-f0-9]{64}$/;
const key=(scope:string,id:string)=>{
  if(!sha.test(scope)||!/^[a-zA-Z0-9_-]{12,80}$/.test(id))throw Error('graph_key');
  return [scope,digest(id)];
};
let pruning=false;
function scheduleExpiry(){
  if(pruning)return;
  pruning=true;
  const timer=setInterval(()=>{
    if(db.ended||db.ending){clearInterval(timer);return;}
    void db.query('DELETE FROM ax_evidence_runs WHERE expires_at<=now()')
      .catch(()=>console.warn('근거 지문 정리 재시도 대기'));
  },15*60_000);
  timer.unref();
}

// An implicit "now" is fixed by the first reservation. The hash includes explicit
// clocks, request purpose and identity. A retry cannot pick a new snapshot.
export async function reserveGraph(scope:string,requestId:string,requestHash:string,asOf:Date):Promise<Saved>{
  const keys=key(scope,requestId);
  if(!sha.test(requestHash)||!Number.isFinite(+asOf)||+asOf>Date.now())throw Error('graph_key');
  scheduleExpiry();
  return transaction(async c=>{
    const created=await c.query(`INSERT INTO ax_evidence_runs(scope,request_key,request_hash,as_of)
      VALUES($1,$2,$3,$4) ON CONFLICT(scope,request_key) DO NOTHING`,[...keys,requestHash,asOf]);
    const row=(await c.query<Saved&{matches:boolean}>(`SELECT request_hash=$3 AS matches,as_of AS "asOf",
      CASE WHEN status='pending' AND created_at<=now()-interval '5 minutes' THEN 'failed' ELSE status END AS status,
      proof_hash AS "proofHash",ordered,model FROM ax_evidence_runs
      WHERE scope=$1 AND request_key=$2 AND expires_at>clock_timestamp() FOR UPDATE`,[...keys,requestHash])).rows[0];
    if(!row?.matches)throw Error('graph_conflict');
    const {matches,...saved}=row;
    return {...saved,fresh:created.rowCount===1};
  });
}

export async function finishGraph(scope:string,requestId:string,proofHash:string,ordered:string[],facts:Fact[],
  claims:{id:string;factIds:string[]}[],receipt?:Receipt):Promise<void>{
  const keys=key(scope,requestId);
  const validId=(id:string)=>/^F[1-9][0-9]?$/.test(id)&&Number(id.slice(1))<=facts.length;
  if(!sha.test(proofHash)||facts.length>24||claims.length>24||ordered.length!==facts.length||!ordered.every(validId)||
    new Set(ordered).size!==ordered.length||new Set(claims.map(x=>x.id)).size!==claims.length||
    claims.some(x=>!x.factIds.length||!x.factIds.every(validId))||
    (receipt&&!/^[1-9][0-9]{0,18}$/.test(receipt.callId)))throw Error('graph_proof');
  await transaction(async c=>{
    const run=(await c.query<{id:string;as_of:Date}>(`UPDATE ax_evidence_runs SET status='done',
      proof_hash=$3,ordered=$4,call_id=$5,input_hash=$6,model=$7
      WHERE scope=$1 AND request_key=$2 AND status='pending' AND expires_at>clock_timestamp()
        AND created_at>clock_timestamp()-interval '5 minutes' RETURNING id,as_of`,
      [...keys,proofHash,ordered,receipt?.callId,receipt?.inputHash,receipt?.model])).rows[0];
    if(!run)throw Error('graph_conflict');
    const metadata=facts.map((f,i)=>{
      if(!(Date.parse(f.knownAt)<=+run.as_of)||!['','주','KRW','USD','KRW/USD','point','%'].includes(f.unit))throw Error('graph_proof');
      return {fact_id:'F'+(i+1),path_hashes:f.path.map(p=>digest(scope+'|'+p)),field:f.field,
        revision:f.revision??null,unit:f.unit,known_at:f.knownAt,value_hash:digest(JSON.stringify([scope,f.value]))};
    });
    await c.query(`INSERT INTO ax_evidence_facts(run_id,fact_id,path_hashes,field,revision,unit,known_at,value_hash)
      SELECT $1,v.* FROM jsonb_to_recordset($2) v(fact_id text,path_hashes text[],field text,
        revision integer,unit text,known_at timestamptz,value_hash text)`,[run.id,JSON.stringify(metadata)]);
    const links=claims.flatMap(claim=>claim.factIds.map(fact_id=>({claim_id:claim.id,fact_id})));
    await c.query(`INSERT INTO ax_evidence_claims(run_id,claim_id,fact_id)
      SELECT $1,v.* FROM jsonb_to_recordset($2) v(claim_id text,fact_id text)`,[run.id,JSON.stringify(links)]);
  });
}

export async function failGraph(scope:string,requestId:string){
  await db.query(`UPDATE ax_evidence_runs SET status='failed'
    WHERE scope=$1 AND request_key=$2 AND status='pending'`,key(scope,requestId));
}
