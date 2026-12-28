import {marketClock} from './market-calendar.ts';
import {bindScope,ontologyEnabled,validDay,type Reader} from './ontology.ts';
import {sourceCheck,type Verified} from './comparison-source.ts';
import {performance} from './comparison-performance.ts';
import {missingReason} from './comparison-reasons.ts';
import {replayHash} from './model.ts';
import type {Market,CalendarDay} from './evaluation-types.ts';

type Kind='auto'|'manual';
type Member={day:string;marker:string;split:'review'|'holdout'|'pending';sourceDigest:string|null;count:number;reason:string|null};
type Manifest={market:Market;kind:Kind;from:string;to:string;version:1;members:Member[];calendar:CalendarDay[]};
type Row={id:string;digest:string;manifest:Manifest;frozen_at:Date};
const note='시장 현지 날짜 기준 · 고정 당시 누락일도 포함합니다. 검토와 검증은 시간순으로 분리합니다. 확인 회차는 고정 시점 기준이며 현재 이용 가능 여부는 상세에서 다시 검사합니다.';
const shift=(day:string,n:number)=>new Date(Date.parse(day)+86400000*n).toISOString().slice(0,10);
export function calendarDay(market:Market,day:string):CalendarDay{
  const {open,close,phase}=marketClock(market,new Date(day+'T12:00Z'));
  return {day,open,close,unknown:phase==='unknown'};
}
function check(row:Row){
  if(row.digest!==replayHash(row.manifest))throw Error('비교 집단 판본 불일치');
  return row.manifest;
}
function item(row:Row){
  const {market,kind,from,to,members}=check(row);
  return {id:row.id,market,kind,from,to,expected:members.length,verified:members.filter(m=>m.sourceDigest).length,
    frozenAt:row.frozen_at.toISOString(),digest:row.digest};
}
export async function fixedSplits(c:Reader,scope:string){
  const map=new Map<string,Pick<Member,'split'|'sourceDigest'>&{digest:string}>();
  const all=await c.query<Row>("SELECT * FROM comparison_cohorts WHERE scope=$1 AND kind='auto'",[scope]);
  for(const row of all.rows)for(const {marker,split,sourceDigest} of check(row).members){
    if(map.has(marker))throw Error('자동 비교 기간 중복');
    map.set(marker,{split,sourceDigest,digest:row.digest});
  }
  return map;
}

async function freeze(c:Reader,scope:string,market:Market,kind:Kind,from:string,to:string,now:Date){
  const keys=[scope,market,kind,from,to];
  const existing=async()=> (await c.query<Row>(`SELECT * FROM comparison_cohorts WHERE scope=$1 AND market=$2
    AND kind=$3 AND first_day=$4 AND last_day=$5`,keys)).rows[0];
  const prior=await existing();
  if(prior)return prior;
  const calendar:CalendarDay[]=[],days:string[]=[];
  // Preserve the previous close and the long horizon including intervening holidays.
  for(let day=shift(from,-15);day<=shift(to,45);day=shift(day,1)){
    const d=calendarDay(market,day);
    calendar.push(d);
    if(day<from||day>to)continue;
    if(d.unknown||(d.close&&Date.parse(d.close)>+now))return null;
    if(d.close)days.push(day);
  }
  if(!days.length||(kind==='auto'&&days.length!==20))return null;
  const members:Member[]=[];
  for(const [i,day] of days.entries()){
    const marker='plan-'+market+'-'+day;
    const original=await sourceCheck(c,scope,marker,now,true);
    members.push({day,marker,split:days.length<3?'pending':i<Math.floor(days.length*2/3)?'review':'holdout',
      sourceDigest:original.ok?original.digest:null,count:original.ok?original.source.items.length:0,
      reason:original.ok?null:original.reason==='판단 원본 누락'?(await missingReason(c,market,day,now))??original.reason:original.reason});
  }
  const manifest:Manifest={version:1,market,kind,from,to,members,calendar};
  const stored=await c.query<Row>(`INSERT INTO comparison_cohorts(scope,market,kind,first_day,last_day,frozen_at,digest,manifest)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING *`,[...keys,now,replayHash(manifest),manifest]);
  return stored.rows[0]??await existing();
}

// Independent of review publication, price ingestion and order execution. Catch up one block per market per tick.
export async function autoCohorts(c:Reader,scope:string,now:Date){
  if(!ontologyEnabled())return;
  for(const market of ['KR','US'] as const){
    const {start}= (await c.query(`SELECT COALESCE(
      (SELECT (max(last_day)+1)::text FROM comparison_cohorts WHERE scope=$1 AND market=$2 AND kind='auto'),
      (SELECT min(day) FROM (SELECT trading_date::text AS day FROM evaluation_runs WHERE market=$2
       UNION ALL SELECT trading_day::text FROM ontology_screens WHERE market=$2
       UNION ALL SELECT right(key,10) FROM worker_state WHERE key ~ ('^plan-'||$2||'-[0-9]{4}-[0-9]{2}-[0-9]{2}$')) d)
      ) AS start`,[scope,market])).rows[0];
    if(!start||!validDay(start))continue;
    const days:string[]=[];
    for(let day=start;day<=marketClock(market,now).date&&days.length<20;day=shift(day,1)){
      const d=calendarDay(market,day);
      if(d.unknown||d.close&&Date.parse(d.close)>+now)break;
      if(d.close)days.push(day);
    }
    if(days.length===20)await freeze(c,scope,market,'auto',days[0],days[19],now);
    else if(days.length){
      const waiting=await c.query(`SELECT marker FROM evaluation_runs e WHERE market=$2 AND trading_date=ANY($3::date[])
        AND NOT EXISTS(SELECT 1 FROM comparison_sources s WHERE s.scope=$1 AND s.marker=e.marker)`,[scope,market,days]);
      for(const {marker} of waiting.rows)await sourceCheck(c,scope,marker,now,true);
    }
  }
  const waiting=await c.query<Row>(`SELECT h.* FROM comparison_cohorts h LEFT JOIN comparison_refresh r ON r.cohort=h.id
    WHERE h.scope=$1 AND (r.checked_at IS NULL OR r.checked_at<=$2::timestamptz-interval '15 minutes')
    ORDER BY r.checked_at NULLS FIRST,h.frozen_at LIMIT 2`,[scope,now]);
  for(const row of waiting.rows)await detail(c,scope,row,now,true);
}

type Result=Awaited<ReturnType<typeof performance>>;
async function detail(c:Reader,scope:string,row:Row,now:Date,save=false,revision:string|null=null){
  const cohort=item(row),sessions=[],verified:Verified[]=[];
  for(const {day,marker,count,split,reason,sourceDigest} of row.manifest.members){
    const original=sourceDigest?await sourceCheck(c,scope,marker,now):null;
    const valid=original?.ok&&original.digest===sourceDigest?original:null;
    if(valid)verified.push(valid);
    sessions.push({day,marker,count,split,eligible:!!valid,archived:valid?.archived??false,
      reason:valid?null:reason??(original&&!original.ok?original.reason:'원본 판본 불일치')});
  }
  // Only extend dates *after* the sample that had no published schedule when fixed.
  const calendar=row.manifest.calendar.map(d=>d.unknown&&d.day>cohort.to?calendarDay(cohort.market,d.day):d);
  const authorized=replayHash(verified.map(v=>v.digest));
  let result:Result;
  if(revision){
    const past=(await c.query(`SELECT * FROM comparison_results WHERE cohort=$1 AND digest=$2 AND as_of<=$3`,
      [row.id,revision,now])).rows[0];
    if(!past||past.snapshot.authorized!==authorized||past.snapshot.digest!==revision||
       past.seal!==replayHash([row.digest,past.snapshot])||past.snapshot.asOf!==past.as_of.toISOString())return null;
    const {authorized:_,...saved}=past.snapshot;
    result=saved;
  }else{
    result=await performance(c,verified,calendar,now,row.digest,row.manifest.members);
    if(save){
      const snapshot={...result,authorized};
      await c.query(`INSERT INTO comparison_results(cohort,digest,as_of,snapshot,seal)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[row.id,result.digest,now,snapshot,replayHash([row.digest,snapshot])]);
      await c.query(`INSERT INTO comparison_refresh(cohort,checked_at) VALUES($1,$2)
        ON CONFLICT(cohort) DO UPDATE SET checked_at=greatest(comparison_refresh.checked_at,excluded.checked_at)`,[row.id,now]);
    }
  }
  const revisions=(await c.query(`SELECT digest,as_of AS "asOf" FROM comparison_results
      WHERE cohort=$1 AND as_of<=$2 AND snapshot->>'authorized'=$3 ORDER BY as_of DESC,digest`,[row.id,now,authorized])).rows;
  return {cohort,sessions,note,performance:result,revisions};
}

const error=(status:number,error:string)=>({status,body:{error}});
export async function cohortApi(c:Reader,method:string,id:string|null,input:unknown,now=new Date(),revision:string|null=null){
  if(!ontologyEnabled())return error(403,'모의 환경 전용입니다.');
  if(revision!==null&&(!id||method!=='GET'||!/^[a-f0-9]{64}$/.test(revision)))return error(422,'성과판을 확인하세요.');
  const scope=await bindScope(c);
  if(method==='GET'){
    if(id!==null&&!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))return error(422,'비교 식별자를 확인하세요.');
    const rows=(await c.query<Row>(`SELECT * FROM comparison_cohorts WHERE scope=$1 AND ($2::uuid IS NULL OR id=$2)
      ORDER BY last_day DESC,frozen_at DESC`,[scope,id])).rows;
    if(!id)return {status:200,body:{items:rows.map(item),note}};
    if(!rows.length)return error(404,'비교 집단이 없습니다.');
    const body=await detail(c,scope,rows[0],now,false,revision);
    return body?{status:200,body}:error(409,'해당 성과판의 원본이나 이용 권한을 확인할 수 없습니다.');
  }
  if(method!=='POST')return error(405,'조회 또는 기간 지정만 가능합니다.');
  const {market,from,to}=(input??{}) as Record<string,unknown>;
  if(!input||Object.keys(input).length!==3||(market!=='KR'&&market!=='US')||
     typeof from!=='string'||typeof to!=='string'||!validDay(from)||!validDay(to)||from>to||
     Date.parse(to)-Date.parse(from)>730*86400000||to>marketClock(market,now).date)
    return error(422,'시장과 종료된 현지 날짜 범위를 확인하세요. 최대 731일입니다.');
  const row=await freeze(c,scope,market,'manual',from,to,now);
  return row?{status:200,body:(await detail(c,scope,row,now,true))!}:error(422,'거래일이 없거나 장 종료 또는 달력을 확인할 수 없습니다.');
}
