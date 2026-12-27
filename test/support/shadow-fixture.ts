import {mode} from '../../src/config.ts';
import {marketClock,lastClosedSession} from '../../src/market-calendar.ts';
import {replayHash} from '../../src/model.ts';
import {syncIdentities} from '../../src/ontology-identity.ts';
import {syncEditions} from '../../src/ontology-editions.ts';
import type {Reader} from '../../src/ontology.ts';
import type {EvaluationCapture} from '../../src/strategy.ts';

// Synthetic historical recordings only. Do not create a candidate, order or executable task.
export async function seedShadow(c:Reader,market:'KR'|'US',day:string):Promise<{marker:string}>{
  if(mode!=='fixture'||!process.env.TEST_EXTERNAL_DATABASE_URL)throw Error('isolated fixture database required');
  const session=marketClock(market,new Date(day+'T12:00:00Z'));
  if(!session.open||!session.close||session.date!==day||Date.parse(session.close)>Date.now())throw Error('closed trading session required');
  const previous=lastClosedSession(market,new Date(session.open));
  if(!previous)throw Error('previous trading session required');
  const open=Date.parse(session.open);
  const before=(minutes:number)=>new Date(open-minutes*60000).toISOString();
  const marker='plan-'+market+'-'+day, us=market==='US';
  const symbol=us?'NVDA':'005930',company=us?'엔비디아':'삼성전자',exchange=us?'NASD':'KOSPI';
  const close=us?100:50000;
  const model='fixture-shadow',traceId='tr_'+replayHash(marker).slice(0,32);
  const stock={ref:'S1',symbol,company,exchange,close,closeDay:previous.date,previousClose:close,
    changePct:0,volume:1000000,held:0,estimatedCashShares:us?0:8,buyAllowed:true,
    ...(us?{brokerBuyableShares:8,afterExchangeShares:8,buyingPowerCheckedAt:before(18)}:{})};
  const basket=us?{cashKrw:1120000,cashUsd:0,budgetUsd:800,exchangeRate:1400,checkedAt:before(18)}:null;
  const article={id:'SBH-'+marker,title:company+' '+symbol+' 합성 수주 증가',summary:'합성 출하 실적 개선',
    url:'https://example.org/'+marker,date:before(45),symbols:[symbol]};
  const input={market,day,news:[],articles:[article],inputs:[stock],
    ...(basket?{buyingPower:{...basket,cashCurrency:'USD'}}:{})};
  const pick={ref:'S1',side:'buy' as const,quantity:3,limitPct:0,reason:'합성 수주 회복'};
  const holdReasons={buy:'',sell:'보유 종목 없음'};
  const task='session_candidates',instructions='합성 회차 재생',schema={};
  const promptHash=replayHash({task,instructions,schema}).slice(0,12), promptVersion=task+'@'+promptHash;
  const request={model,input,instructions,text:{format:{schema,name:task}}};
  const response={status:'completed',output:[{type:'message',content:[{type:'output_text',text:{picks:[pick],holds:[],holdReasons}}]}]};
  await c.query(`INSERT INTO instruments(market,symbol,name,exchange) VALUES($1,$2,$3,$4)
    ON CONFLICT(market,symbol) DO NOTHING`,[market,symbol,company,exchange]);
  await c.query(`INSERT INTO research(id,market,title,summary,as_of,received_at,source_url,model_allowed) VALUES
    ($1,$2,$3,$4,$5,$6,$7,true),($8,$2,$9,'합성 원가 부담',$5,$6,$10,true)`,
    [article.id,market,article.title,article.summary,article.date,before(41),article.url,
      article.id+'-counter',company+' '+symbol+' 합성 비용 증가',article.url+'-counter']);
  await syncIdentities(c);
  await syncEditions(c);
  // Pin only this synthetic listing and its own permitted editions to the historic clock.
  await c.query(`UPDATE ontology_codes SET known_from=least(known_from,$3),valid_from=least(valid_from,$3)
    WHERE market=$1 AND symbol=$2 AND known_to IS NULL`,[market,symbol,before(60)]);
  await c.query(`UPDATE ontology_mentions m SET known_from=$1 FROM ontology_editions e
    WHERE m.edition_id=e.id AND e.source_ref IN ($2,$3)`,[before(40),'news:'+article.id,'news:'+article.id+'-counter']);
  await c.query(`INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,close,source,adjustment)
    VALUES($1,'stock',$2,$3,1,$4,$5,$6,'kis.daily','adjusted')`,
    [market,symbol,previous.date,previous.close,new Date(Date.parse(previous.close)+60000),close]);
  await c.query(`INSERT INTO prompt_versions(id,task,hash,instructions,schema) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(id) DO NOTHING`,[promptVersion,task,promptHash,instructions,schema]);
  const callId=(await c.query<{id:string}>(`INSERT INTO ai_calls(at,role,task,model,ok,ms,trace_id,prompt_version)
    VALUES($1,'preopen',$2,$3,true,1000,$4,$5) RETURNING id::text`,[before(17),task,model,traceId,promptVersion])).rows[0].id;
  await c.query('INSERT INTO ai_payloads(call_id,at,request,response) VALUES($1,$2,$3,$4)',[callId,before(16),request,response]);
  const event:EvaluationCapture={marker,day,market,marketCutoff:before(20),selectedAt:before(19),decidedAt:before(15),
    strategyVersion:1,strategyHash:replayHash(['fixture',market]),invalidHolds:0,holdReasons,...(basket?{basket}:{}),
    call:{callId,traceId,model,resolvedModel:model,promptHash,promptVersion,requestedAt:before(17),
      respondedAt:before(16),inputHash:replayHash(input)},
    inputs:[{...stock,...pick,kind:'buy',name:company,rank:1,buyable:us?8:null,
      buyingPowerCheckedAt:us?before(18):null,afterExchangeQuantity:us?8:null,
      evidence:['daily:'+market+':'+symbol+':'+previous.date,article.id],
      price:close,effectiveQuantity:3,candidateId:null,gate:null,blocked:null}]};
  await c.query("INSERT INTO worker_state(key,value,updated_at) VALUES($1,'{}',$2)",[marker,before(14)]);
  await c.query('INSERT INTO evaluation_runs(marker,market,trading_date,event,recorded_at) VALUES($1,$2,$3,$4,$5)',
    [marker,market,day,event,before(14)]);
  return {marker};
}
