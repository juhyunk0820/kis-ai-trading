import {inDatabase,skip} from './support/ontology.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readDecision} from '../src/ontology-plan.ts';
import {newsEditions} from '../src/company-news.ts';
import {entityGet} from '../src/semantic/views.ts';

test('withdrawal of an older edition blocks later editions in selection and reasons after payload expiry',{skip},()=>inDatabase(async db=>{
  const market='US',day='2025-03-14',marker='plan-US-'+day;
  const event={market,day,marker,selectedAt:'2025-03-14T13:00Z',decidedAt:'2025-03-14T13:01Z',
    call:{model:'fixture'},holdReasons:{buy:'기사 인용',sell:''},inputs:[
      {ref:'S1',symbol:'AAPL',kind:'hold',reason:'기사 인용',evidence:['SBH-new']},
      {ref:'S2',symbol:'AMD',kind:'hold',reason:'기사 인용',evidence:[]}
    ]};
  await db.query(`INSERT INTO research(id,market,title,summary,source_url,as_of,received_at,model_allowed) VALUES
    ('SBH-old','WORLD','old','old','https://example.org/demo','2025-03-12','2025-03-12',true),
    ('SBH-new','WORLD','new','new','https://example.org/demo','2025-03-13','2025-03-13',true),
    ('SBH-other','WORLD','other','other','https://example.org/other','2025-03-13','2025-03-13',true)`);
  await db.query("INSERT INTO worker_state(key,value) VALUES ($1,'{}')",[marker]);
  await db.query("INSERT INTO evaluation_runs(marker,market,trading_date,event) VALUES($1,$2,$3,$4)",[marker,market,day,event]);
  const query=()=>newsEditions(db,new Date(event.selectedAt)).then(rows=>rows.map(r=>r.id));
  const decision=(key:string)=>readDecision(db,'decision:'+marker+':'+key);
  assert.deepEqual(await query(),['SBH-new','SBH-other']);
  assert.equal((await decision('S1'))?.reason,'기사 인용');
  await db.query("UPDATE research SET model_allowed=false WHERE id='SBH-old'");
  assert.deepEqual(await query(),['SBH-other']);
  assert.equal((await entityGet('news:SBH-new')).found,false);
  for(const key of ['S1','S2','market-buy']){
    const d=await decision(key);
    assert.equal(d?.delivery,'restricted');
    assert.equal(d?.reason,null);
  }
}));
