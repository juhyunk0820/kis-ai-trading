import {transaction} from './db.ts';
import {bindScope,ontologyEnabled,ScopeError,type Reader} from './ontology.ts';
import {graphTarget,checkClock,type Stop} from './graph-target.ts';
import {gatherFacts} from './graph-facts.ts';
import {comparisonFacts} from './graph-comparison.ts';
import {fingerprint} from './quality-cases.ts';
import {modelRows,evidenceFrame,validateClaims} from './graph-claims.ts';
import {reserveGraph,finishGraph,failGraph} from './graph-store.ts';
import {graphModel,graphEmbedding} from './graph-model.ts';

const denied={status:'denied',reason:'현재 오너 권한으로 확인할 수 없습니다.'} as const;
const unavailable={status:'unavailable',reason:'근거 조회를 완료하지 못했습니다. 종목과 기준 시각을 확인하고 다시 조회하세요.'} as const;
export const graphFlags=()=>({
  read:ontologyEnabled()&&process.env.OWNER_GRAPH_READ!=='0',
  preview:ontologyEnabled()&&process.env.OWNER_GRAPH_PREVIEW!=='0'
});
async function snapshot<T>(fn:(c:Reader,scope:string)=>Promise<T>){
  return transaction(async c=>{
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await c.query("SET LOCAL statement_timeout='1500ms'; SET LOCAL lock_timeout='250ms'");
    const start=performance.now();
    const result=await fn(c,await bindScope(c));
    if(performance.now()-start>1500)throw Error('timeout');
    return result;
  });
}
type Payload=Record<string,unknown>;
type Session={token:string;owner:()=>boolean};
const keyPattern=/^[a-zA-Z0-9_-]{12,80}$/;
// A click on a reference rechecks the original query without a second embedding request.
const vectors=new Map<string,number[]>();
async function openEditions(c:Reader,facts:ReturnType<typeof evidenceFrame>){
  const ids=[...new Set(facts.flatMap(f=>f.path.filter(p=>p.startsWith('edition:'))))];
  if(!ids.length)return facts;
  const {rows}=await c.query<{id:string;locator:string|null;excerpt:string|null}>(`SELECT 'edition:'||id AS id,
    CASE WHEN kind='news' THEN locator END locator,CASE WHEN kind='news' THEN left(body,480) END excerpt
    FROM ontology_permitted_editions WHERE id=ANY($1::uuid[])`,[ids.map(p=>p.slice(8))]);
  if(rows.length!==ids.length)throw new ScopeError();
  return facts.map(f=>{
    const row=rows.find(v=>f.path.includes(v.id));
    if(!row)return f;
    let url:string|undefined;
    try{
      const parsed=new URL(row.locator??'');
      if(parsed.protocol==='https:'&&!parsed.port&&!parsed.username&&!parsed.password&&
        ['www.sbhnews.com','sbhnews.com'].includes(parsed.hostname))url=parsed.href;
    }catch{/* A disclosure locator need not be a URL. */}
    return {...f,url,excerpt:row.excerpt??undefined};
  });
}
const fields=new Set(['question','market','day','asOf','decision','symbol','kind','requestId','useModel','semantic','recheck',
  'comparisonId','comparisonDigest']);
// A duplicate request is never a second paid call. A read is rebuilt under current rights,
// with the original clock, so a previously valid answer cannot outlive a withdrawal.
export async function readGraph(d:Payload,preview:boolean,session:Session){
  const permitted=()=>!!session.token&&session.owner()&&(preview?graphFlags().preview:graphFlags().read);
  if(!permitted())return denied;
  const id=d.requestId;
  const comparison='comparisonId' in d||'comparisonDigest' in d;
  if(comparison&&(preview||typeof d.comparisonId!=='string'||typeof d.comparisonDigest!=='string'||
      !/^[a-f0-9]{64}$/.test(d.comparisonDigest)||!d.asOf||d.useModel!==false||d.semantic!==false))return denied;
  if(typeof id!=='string'||!keyPattern.test(id)||Object.keys(d).some(k=>!fields.has(k))||
     ['useModel','semantic','recheck'].some(k=>k in d&&typeof d[k]!=='boolean')||
     ['market','symbol','day','decision','question','asOf','kind'].some(k=>k in d&&typeof d[k]!=='string')||
     (!preview&&d.kind!==undefined))return {status:'clarify',reason:'조회 형식을 확인하세요.'};
  const now=new Date(),at=checkClock(d.asOf,now);
  if(!at)return {status:'clarify',reason:'기준 시각을 확인하세요.'};
  let scope='',fresh=false;
  try{
    const account=await snapshot(async (_,a)=>a);
    scope=fingerprint([account,session.token]);
    const hash=fingerprint([preview,Object.entries(d).filter(([k])=>k!=='recheck').sort(([a],[b])=>a.localeCompare(b))]);
    const r=await reserveGraph(scope,id,hash,at);
    fresh=r.fresh;
    if(!fresh&&r.status!=='done')return unavailable;
    if(fresh&&d.recheck===true){await failGraph(scope,id);return denied;}
    const input={...d,asOf:r.asOf.toISOString()};
    const getTarget=(c:Reader)=>graphTarget(c,input,preview,now);
    const vectorKey=fingerprint([scope,id,hash]);
    let vector:number[]|undefined=fresh?undefined:vectors.get(vectorKey);
    if(d.semantic===true&&fresh){
      const target=await snapshot(c=>getTarget(c));
      if(!('status' in target)&&!target.symbols.length&&!target.anchor&&target.question&&permitted()){
        vector=await graphEmbedding(target.question,async()=>permitted()&&await snapshot(async(_,a)=>a===account)).catch(()=>undefined);
        if(vector){
          if(vectors.size>=64)vectors.delete(vectors.keys().next().value!);
          vectors.set(vectorKey,vector);
          setTimeout(()=>vectors.delete(vectorKey),10*60_000).unref();
        }
      }
    }
    const load=()=>snapshot(async(c,a)=>{
      if(!permitted()||a!==account)return denied;
      const target=await getTarget(c);
      if('status' in target)return target;
      const extra=comparison?await comparisonFacts(c,target,String(d.comparisonId),String(d.comparisonDigest)):undefined;
      const facts=evidenceFrame(await gatherFacts(c,target,vector,extra),target.at);
      return {facts,target,proof:fingerprint(facts)};
    });
    const data=await load();
    if('status' in data||!data.facts.length){
      if(fresh)await failGraph(scope,id);
      return !fresh?denied:'status' in data?data:{status:'insufficient',reason:'해당 대상과 시각의 원천 기록이 부족합니다. 거래일과 종목을 지정해 주세요.'} satisfies Stop;
    }
    const {target,facts,proof}=data;
    if(!fresh&&r.proofHash!==proof)return denied;
    const guard=async()=>{const check=await load();return 'proof' in check&&proof===check.proof&&permitted();};
    const rows=modelRows(facts);
    const question=target.question||target.purpose;
    const receipt=fresh&&d.useModel===true?await graphModel(preview?'portfolio_report':'ax_read',question,rows,guard):undefined;
    if(receipt&&receipt.inputHash!==fingerprint({question,rows}))throw Error('mismatch');
    const ordered=fresh?receipt?.ordered??facts.map(f=>f.id):r.ordered;
    const claims=validateClaims(facts,ordered,proof);
    if(!await guard())throw new ScopeError();
    if(fresh)await finishGraph(scope,id,proof,ordered,facts,claims,receipt);
    const visible=d.recheck===true?await snapshot(async(c,a)=>{
      if(a!==account)throw new ScopeError();
      return openEditions(c,facts);
    }):facts;
    if(!permitted())return denied;
    return {status:'ready',market:target.market,day:target.day,asOf:target.at.toISOString(),preview,
      model:receipt?.model??r.model,claims,facts:visible,proof,
      search:target.symbols.length||target.anchor?'대상 직접 조회':vector?'키워드 + 벡터':'키워드·관계 조회',
      warning:d.semantic&&!vector&&!target.symbols.length&&!target.anchor?'벡터 미사용 · 키워드와 관계만 확인했습니다.':undefined};
  }catch(err){
    if(fresh)await failGraph(scope,id).catch(()=>{});
    if(err instanceof ScopeError)return denied;
    const code=err instanceof Error?err.message:'';
    if(code==='graph_conflict')return {status:'conflict',reason:'같은 요청의 대상 또는 조건이 다릅니다.'};
    if(code==='narrow')return {status:'clarify',reason:'근거가 표시 한도를 초과했습니다. 종목이나 주문 한 건으로 좁혀 주세요.'};
    if(d.useModel===true)return {status:'unavailable',reason:'GPT 검증 실패 · 모델 단가와 비용 한도를 확인하거나 GPT 정리를 끄고 다시 조회하세요.'};
    return unavailable;
  }
}
