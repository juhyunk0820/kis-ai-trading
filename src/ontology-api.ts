import {transaction} from './db.ts';
import {bindScope,decisionKey,ontologyEnabled,ontologyKinds,privateRef,validDay,ScopeError,type Reader} from './ontology.ts';
import {readPlan,planHealth,readDecision} from './ontology-plan.ts';
import {decisionLineage} from './ontology-lineage.ts';
import {lookupListing} from './ontology-identity.ts';
import {readEdition} from './ontology-editions.ts';
import {symbolPattern} from './semantic/refs.ts';
import {mode} from './config.ts';

export const ontologyRoutes=new Set(['decisions','decision','edition','ontology-health','listing']);
class BadQuery extends Error{}
function dayAt(market:string){
  return new Intl.DateTimeFormat('sv-SE',{timeZone:market==='US'?'America/New_York':'Asia/Seoul'}).format(new Date());
}

async function list(c:Reader,market:'KR'|'US',q:URLSearchParams,symbol:string|null){
  const days=(await c.query(`SELECT day FROM (
    SELECT trading_day::text AS day FROM ontology_screens WHERE market=$1
    UNION SELECT trading_date::text FROM evaluation_runs WHERE market=$1
    UNION SELECT right(key,10) FROM worker_state WHERE key LIKE 'plan-'||$1||'-%'
    ) d ORDER BY day DESC LIMIT 90`,[market])).rows.map(r=>r.day as string).filter(validDay);
  const day=q.get('day')??days[0]??dayAt(market);
  const offset=Number(q.get('offset')??0);
  if(!validDay(day)||!Number.isSafeInteger(offset)||offset<0||offset>100000)throw new BadQuery();
  const plan=await readPlan(c,market,day);
  const stage=q.get('stage');
  const entries=plan.entries.filter(x=>(!symbol||x.symbol===symbol)&&(!stage||stage===x.kind));
  const rows=plan.screen?.items.filter(x=>(!symbol||x.symbol===symbol)&&(!stage||stage===x.reason))??[];
  return {...plan,days,mode,entries,screen:plan.screen?
    {...plan.screen,items:rows.slice(offset,offset+50),total:rows.length,offset}:null};
}

async function query(c:Reader,name:string,q:URLSearchParams){
  const market=q.get('market'),symbol=q.get('symbol')?.toUpperCase()??null;
  const ref=q.get('ref')??'';
  if(symbol!==null&&!symbolPattern.test(symbol))throw new BadQuery();
  if(name==='decisions'||name==='listing'){
    if(market!=='KR'&&market!=='US')throw new BadQuery();
    if(name==='decisions')return list(c,market,q,symbol);
    if(!symbol)throw new BadQuery();
    const listing=await lookupListing(c,market,symbol,new Date());
    if(!listing)return null;
    const editions=(await c.query(`SELECT DISTINCT 'edition:'||e.id AS ref,e.kind,e.revision,
      e.title,e.known_at AS "knownAt" FROM ontology_mentions m JOIN ontology_permitted_editions e ON e.id=m.edition_id
      WHERE m.listing_id=$1 AND e.known_at<=now() AND m.known_from<=now()
      AND e.kind IN ('news','financial','disclosure') AND NOT EXISTS(
        SELECT 1 FROM ontology_editions s WHERE s.document_key=e.document_key AND s.known_at<=now()
        AND (s.known_at,s.revision)>(e.known_at,e.revision))
      ORDER BY "knownAt" DESC,ref LIMIT 8`,[listing.id])).rows;
    return {listing,editions};
  }
  if(name==='decision'){
    if(!decisionKey(ref))throw new BadQuery();
    const time=q.get('outcomeAsOf');
    const asOf=time?new Date(time):new Date();
    if(!Number.isFinite(+asOf)||+asOf>Date.now()||(time&&!/(Z|[+-]\d\d:\d\d)$/.test(time)))throw new BadQuery();
    const d=await decisionLineage(c,ref,asOf);
    if(!d)return null;
    const listing=d.symbol?await lookupListing(c,d.market,d.symbol,new Date(d.marketCutoff)):null;
    return {...d,listing};
  }
  if(name==='edition'){
    const id=privateRef(ref);
    if(id?.kind!=='edition')throw new BadQuery();
    const via=q.get('decision');
    if(via!==null){
      const d=await readDecision(c,via);
      if(!d?.documents.some(x=>x.edition===ref))return null;
      return readEdition(c,id.id,new Date(d.marketCutoff));
    }
    const value=await readEdition(c,id.id,new Date());
    return value&&['news','financial','disclosure'].includes(value.kind)?value:null;
  }
  if(name==='ontology-health'){
    const markets=await planHealth(c);
    const stats=(await c.query(`SELECT
      (SELECT count(*)::int FROM ontology_codes WHERE known_to IS NULL) AS listings,
      (SELECT count(*)::int FROM ontology_issuers) AS issuers,
      (SELECT count(*)::int FROM ontology_editions WHERE revoked_at IS NULL) AS editions,
      (SELECT count(*)::int FROM ontology_decisions WHERE candidate_id IS NOT NULL) AS "candidateCount",
      (SELECT count(*)::int FROM ontology_decisions d JOIN evaluation_runs e USING(marker)
       LEFT JOIN candidates c ON c.id=d.candidate_id AND c.market=e.market AND c.trading_date=e.trading_date
         AND c.symbol=d.symbol AND c.side=d.kind AND c.origin='strategy' AND c.source='preopen'
         AND c.exchange=(e.event->'inputs'->(substring(d.input_ref,'^S([0-9]{1,7})$')::int-1)->>'exchange')
       WHERE d.candidate_id IS NOT NULL AND c.id IS NULL) AS "missingCandidates",
      (SELECT updated_at FROM worker_state WHERE key='ontology') AS "lastSync"`)).rows[0];
    return {markets,stats,mode,kinds:ontologyKinds};
  }
  throw new BadQuery();
}

export async function ontologyApi(name:string,q:URLSearchParams,owner:boolean,method:string){
  if(!owner)return {status:403,body:{error:'오너 로그인이 필요합니다.'}};
  if(method!=='GET')return {status:405,body:{error:'조회 전용입니다.'}};
  if(!ontologyEnabled())return {status:404,body:{error:'이 환경에서는 판단 추적을 사용하지 않습니다.'}};
  try{
    const body=await transaction(async c=>{
      await c.query("SET TRANSACTION READ ONLY; SET LOCAL statement_timeout='5s'");
      await bindScope(c);
      return query(c,name,q);
    });
    return body?{status:200,body}:{status:404,body:{error:'해당 시점에 확인할 수 있는 자료가 없습니다.'}};
  }catch(e){
    if(e instanceof BadQuery)return {status:400,body:{error:'시장·거래일과 참조를 확인하세요.'}};
    return {status:503,body:{error:e instanceof ScopeError?e.message:'판단 근거를 연결하고 있습니다. 잠시 후 다시 확인하세요.'}};
  }
}
