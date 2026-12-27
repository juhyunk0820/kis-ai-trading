import {skip,inDatabase} from './support/ontology.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {EvaluationCapture} from '../src/strategy.ts';

test('paper GraphRAG · 장전 전달·종목 언급·자동환전·관계 시각·철회와 원본 만료', {skip}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'graph-proof-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  process.env.APP_MODE='paper';
  process.env.DATA_DIR=dir;
  await writeFile(join(dir,'credentials.json'),JSON.stringify({mode:'paper',kis:{account:'fixture',product:'example'}}));
  const {syncIdentities}=await import('../src/ontology-identity.ts');
  const {syncEditions}=await import('../src/ontology-editions.ts');
  const {readDecision}=await import('../src/ontology-plan.ts');
  const {graphTarget}=await import('../src/graph-target.ts');
  const {gatherFacts}=await import('../src/graph-facts.ts');
  const {evidenceFrame,validateClaims}=await import('../src/graph-claims.ts');
  const {fingerprint}=await import('../src/quality-cases.ts');
  const {replayHash}=await import('../src/model.ts');
  const market='US',day='2025-03-14',marker='plan-US-'+day,decision='decision:'+marker+':S1';
  const at=(minute:string)=>day+'T13:'+minute+':00Z';
  const stock={ref:'S1',symbol:'NVDA',company:'엔비디아',close:100,closeDay:'2025-03-13',held:0,
    estimatedCashShares:0,brokerBuyableShares:8,afterExchangeShares:8,buyingPowerCheckedAt:at('06')};
  const basket={budgetUsd:800,cashKrw:1120000,cashUsd:0,exchangeRate:1400,checkedAt:at('06')};
  const title='NVDA 1판';
  const input={market,day,inputs:[stock],news:[{id:'SBH-original',title,symbols:['NVDA']}],articles:[],
    buyingPower:{...basket,cashCurrency:'USD'}};
  const event:EvaluationCapture={
    marker,market,day,marketCutoff:at('01'),selectedAt:at('02'),decidedAt:at('11'),
    call:{callId:'1',traceId:'trace',model:'test',resolvedModel:'test',promptHash:'012345678901',
      promptVersion:'session_candidates@012345678901',inputHash:replayHash(input),requestedAt:at('08'),respondedAt:at('10')},
    strategyVersion:1,strategyHash:'hash',invalidHolds:0,holdReasons:{buy:'',sell:''},basket,
    inputs:[{...stock,name:'엔비디아',kind:'buy',buyable:8,afterExchangeQuantity:8,exchange:'NASD',rank:1,side:'buy',
      reason:'원본의 민감 사유',quantity:5,limitPct:0,price:100,effectiveQuantity:5,candidateId:null,gate:null,blocked:null,
      evidence:['SBH-original'],previousClose:99,changePct:1,volume:200}]
  };
  await inDatabase(async db=>{
    await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES('US','NVDA','NASD','엔비디아');
      INSERT INTO ai_calls(id,role,task,model,ok,ms,trace_id,prompt_version)
        VALUES(1,'preopen','session_candidates','test',true,1,'trace','session_candidates@012345678901');
      INSERT INTO prompt_versions(id,task,hash,instructions,schema)
        VALUES('session_candidates@012345678901','session_candidates','012345678901','fixture','{}');
      INSERT INTO research(id,title,market,summary,as_of,received_at,model_allowed,source_url) VALUES
        ('SBH-original','NVDA 1판','WORLD','NVDA','2025-03-14T12:00Z','2025-03-14T12:50Z',true,'https://example.org/1'),
        ('SBH-related','NVDA 미전달','WORLD','','2025-03-14T12:00Z','2025-03-14T12:51Z',true,'https://example.org/2'),
        ('SBH-late','NVDA 늦게 연결','WORLD','','2025-03-14T12:00Z','2025-03-14T12:52Z',true,'https://example.org/3'),
        ('SBH-revision','NVDA 정정 2판','WORLD','','2025-03-14T13:12Z','2025-03-14T13:16Z',true,'https://example.org/1');
      INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,close,source,adjustment)
        VALUES('US','stock','NVDA','2025-03-13',1,'2025-03-13T20:00Z','2025-03-13T20:01Z',100,'example','adjusted')`);
    await syncIdentities(db);
    await syncEditions(db);
    // Simulate the historical registration times of the listing and each mention.
    await db.query(`UPDATE ontology_codes SET known_from='2025-03-10',valid_from='2025-03-10';
      UPDATE ontology_mentions m SET known_from=CASE WHEN e.source_ref='news:SBH-late'
        THEN '2025-03-14T13:03Z'::timestamptz ELSE e.known_at END FROM ontology_editions e WHERE e.id=m.edition_id`);
    const request={model:'test',input,instructions:'fixture',text:{format:{schema:{},name:'session_candidates'}}};
    await db.query(`INSERT INTO ai_payloads(call_id,request,response) VALUES(1,$1,'{"status":"completed"}')`,[request]);
    await db.query(`INSERT INTO worker_state(key,value,updated_at) VALUES($1,'{}',$2)`,[marker,at('11')]);
    await db.query('INSERT INTO evaluation_runs(marker,market,trading_date,event,recorded_at) VALUES($1,$2,$3,$4,$5)',
      [marker,market,day,event,at('11')]);
    const read=async(minute='15')=>{
      const target=await graphTarget(db,{market,day,decision,question:'NVDA 장전 기사 전달과 구매력',asOf:at(minute)},false,new Date());
      assert('symbols' in target);
      assert.deepEqual(target.symbols,['NVDA']);
      return gatherFacts(db,target);
    };
    const detail=await readDecision(db,decision);
    assert.equal(detail?.delivery,'verified');
    assert.equal(detail.power?.basket?.cashUsd,0);
    const facts=await read();
    const frame=evidenceFrame(facts,new Date(at('15')));
    const ranked=validateClaims(frame,['F8','F9','F11','F12','F10','F1','F3','F2','F4','F7','F5','F6'],fingerprint(frame));
    assert.deepEqual(ranked[0].factIds,['F8','F11']);
    assert(ranked.some(r=>r.factIds.includes('F10')&&r.group==='limit'));
    assert.throws(()=>validateClaims(frame,['F8','F10'],fingerprint(frame)));
    const {syntheticPair}=await import('./support/graph-pair.ts');
    await syntheticPair('delivery',day,new Date(at('15')),()=>read());
    await syntheticPair('power',day,new Date(at('15')),()=>read());
    assert.equal(facts.find(f=>f.field==='cashUsd')?.value,0);
    assert.equal(facts.find(f=>f.field==='cashUsd')?.unit,'USD');
    assert.equal(facts.find(f=>f.field==='cashKrw')?.value,1120000);
    assert.equal(facts.find(f=>f.field==='buyable')?.value,8);
    assert.equal(facts.find(f=>f.field==='exchange')?.value,8);
    assert.equal(facts.find(f=>f.field==='exchange')?.knownAt,at('06'));
    assert.equal(facts.filter(f=>f.field==='edition'&&f.value===title).length,1);
    assert(!facts.some(f=>f.value==='NVDA 늦게 연결'||f.field==='correction'));
    const sent=facts.find(f=>f.field==='delivery'&&f.path.includes('news:SBH-original'));
    assert(sent&&sent.path.includes('input.news[0]'));
    assert.match(String(sent.value),/전달 확인/);
    assert.match(String(facts.find(f=>f.field==='delivery'&&f.path.includes('news:SBH-related'))?.value),/확인되지/);
    assert.match(String(facts.find(f=>f.field==='influence')?.value),/미확인/);
    const after=await read('17');
    assert.equal(after.find(f=>f.field==='correction')?.value,'NVDA 정정 2판');
    assert(after.some(f=>f.field==='edition'&&f.value===title));
    assert(!after.some(f=>f.field==='delivery'&&f.path.includes('news:SBH-revision')));
    await db.query(`INSERT INTO valuations(as_of,nav,cash_krw,fx,holdings) VALUES
      ('2025-03-14T12:59Z',100,100,1400,'[]'),('2025-03-14T13:02Z',999,999,1400,'[]');
      INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,close,source,adjustment)
        VALUES ('US','index','NASDAQ','2025-03-13',1,'2025-03-13T20:00Z','2025-03-14T12:59Z',201,'kis.indexDaily','index'),
        ('US','index','NASDAQ','2025-03-13',2,'2025-03-13T20:00Z','2025-03-14T13:02Z',999,'kis.indexDaily','index');
      INSERT INTO research(id,title,market,summary,as_of,received_at,model_allowed)
        SELECT 'extra-'||n,'NVDA 추가 기사 '||n,'US','','2025-03-14T12:58Z','2025-03-14T12:59Z',true FROM generate_series(1,8)n;
      INSERT INTO research(id,title,market,summary,as_of,received_at,model_allowed)
        VALUES('next','NVDA 다음날 기사','US','','2025-03-15T04:01Z','2025-03-15T04:02Z',true)`);
    await syncEditions(db);
    await db.query(`UPDATE ontology_mentions m SET known_from=e.known_at FROM ontology_editions e
      WHERE e.id=m.edition_id AND (e.source_ref LIKE 'news:extra-%' OR e.source_ref='news:next')`);
    const ask=(question:string)=>gatherFacts(db,{market,day,question,purpose:'graph_read',symbols:['NVDA'],
      anchor:null,at:new Date('2025-03-16T01:00Z')});
    assert.equal((await ask('장전 당시 예수금')).find(f=>f.field==='nav')?.value,100);
    assert.equal((await ask('당시 지수')).find(f=>f.field==='close')?.value,201);
    const articles=await ask('2025-03-14 NVDA 기사');
    assert(articles.some(f=>f.value==='NVDA 정정 2판'));
    assert(!articles.some(f=>f.value==='NVDA 다음날 기사'));
    const crowded=evidenceFrame(await read(),new Date(at('15')));
    const claims=validateClaims(crowded,crowded.map(f=>f.id),fingerprint(crowded));
    assert(claims.some(r=>r.text.includes('전달 확인')&&r.factIds.length===2));
    await db.query(`UPDATE ontology_mentions SET known_from='2025-03-14T13:05Z'
      WHERE edition_id=(SELECT id FROM ontology_editions WHERE source_ref='news:SBH-original')`);
    assert((await read()).some(f=>f.field==='deliveryGap'&&String(f.value).includes('종목 연결')));
    await db.query("UPDATE research SET model_allowed=false WHERE id='SBH-revision'");
    const checkRevoked=async()=>{
      const hidden=await read('17');
      assert.equal(hidden.find(f=>f.field==='deliveryGap')?.value,'이용 제한');
      assert(!hidden.some(f=>['reason','delivery','buyable','exchange','cashUsd','cashKrw'].includes(f.field)));
      assert.doesNotMatch(JSON.stringify(hidden),/NVDA 1판|정정 2판|원본의 민감 사유/);
    };
    await checkRevoked();
    await db.query('DELETE FROM ai_payloads WHERE call_id=1');
    await checkRevoked();
  });
});
