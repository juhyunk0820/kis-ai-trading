import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,writeFile,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {setTimeout as delay} from 'node:timers/promises';
import {KisClient} from '../src/kis/client.ts';
import {kisOrderKey,kisBranchKey,ExecutionEvidenceQueue} from '../src/kis/accounting.ts';
import {ledgerDescriptor,parseLedgerPage} from '../src/kis/accounting-ledger.ts';

const identity={account:'00000000',product:'01',appKey:'fixture',appSecret:'fixture'};
const scope=randomUUID();
const leak={cano:'sensitive',ctac_tlno:'sensitive',inqr_ip_addr:'sensitive',msg1:'sensitive'};
const kr={...leak,ord_dt:'20261228',odno:'0012345678',ord_gno_brno:'0044122',sll_buy_dvsn_cd:'02',
  pdno:'005930',ord_tmd:'090300',infm_tmd:'090304',ord_qty:'3',tot_ccld_qty:'2',tot_ccld_amt:'222000',rmn_qty:'1'};
const us={...leak,ovrs_excg_cd:'NASD',ord_dt:'20261228',odno:'0012345678',sll_buy_dvsn_cd:'01',pdno:'AAPL',
  ft_ord_qty:'3',ft_ccld_qty:'2',ft_ccld_amt3:'201.20',ft_ord_unpr3:'100',nccs_qty:'1',tr_crcy_cd:'USD',
  thco_ord_tmd:'010000',ord_tmd:'110000',dmst_ord_dt:'20261229'};
const query={market:'KR' as const,from:'20261228',to:'20261228'};
function replay(reply:(id:string,url:URL)=>object,account=identity.account){
  return new KisClient('paper',{...identity,account},{intervalMs:0,fetch:(async (input,init)=>{
    const url=new URL(String(input));
    if(url.pathname==='/oauth2/tokenP')return Response.json({access_token:'fake',expires_in:86400});
    assert.equal(url.port,'29443');
    assert.equal(init?.method,'GET');
    const id=new Headers(init?.headers).get('tr_id')!;
    assert.match(id,/^V(?:TTC8434|TTS3012|TRP6504|TTS3035|TTC0081|TSC9215)R$/);
    return Response.json({rt_cd:'0',...reply(id,url)});
  }) as typeof fetch});
}
test('잔고·체결기준 합계와 USD 최초 고시 환율을 분리하고 총순자산으로 승격하지 않는다',async()=>{
  const client=replay((id,url)=>{
    if(id==='VTTC8434R')return {output1:[],output2:[{...leak,nass_amt:'70000',dnca_tot_amt:'2200',thdt_tlex_amt:'0',bfdy_tlex_amt:'',
      nxdy_excc_amt:'-720',prvs_rcdl_excc_amt:'-100',evlu_amt_smtl_amt:'67800'}]};
    if(id==='VTTS3012R')return {output1:[],output2:{...leak,frcr_pchs_amt1:url.searchParams.get('OVRS_EXCG_CD')==='NASD'?'9':'0'}};
    return {output2:[{crcy_cd:'USD',frst_bltn_exrt:'1400.90',frcr_dncl_amt_2:'0'}],
      output3:{...leak,evlu_amt_smtl:'13000',tot_asst_amt:'109000',ustl_sll_amt_smtl:'2000'}};
  });
  const {balances,evidence}=await client.balanceHistory();
  assert.equal(balances.totalNavKrw,null);
  assert.equal(balances.exchangeRateUsdKrw,1400.9);
  assert.ok(!JSON.stringify(balances).includes('nass_amt'));
  const rows=evidence.observations('2026-12-28T16:00:00Z');
  assert.equal(rows.length,6);
  assert.ok(rows.every(row=>row.day==='2026-12-29'));
  assert.deepEqual(rows.filter(x=>x.source==='us_balance').map(x=>[x.item_key,x.facts.frcr_pchs_amt1]),
    [['NASD',9],['NYSE',0],['AMEX',0]]);
  const domestic=rows.find(x=>x.source==='kr_balance')!.facts;
  assert.equal(domestic.thdt_tlex_amt,0);assert.equal(domestic.bfdy_tlex_amt,null);
  assert.equal(domestic.nxdy_excc_amt,-720);assert.equal(domestic.nass_amt,70000);
  assert.equal(rows.find(x=>x.source==='present_total')!.facts.ustl_sll_amt_smtl,2000);
  assert.doesNotMatch(JSON.stringify(rows),/sensitive|cano|inqr_ip_addr/);
});

test('다일 GET 응답의 개별 주문만 거래일별 분리하고 추정제비용은 기간에 귀속한다',async()=>{
  const client=replay(()=>({output1:[kr,{...kr}],output2:{...leak,prsm_tlex_smtl:'20',tot_ccld_qty:'2'}}));
  const {history}=await client.executionHistory({...query,from:'20261227'});
  const {rows,count,complete}=history[0].observations(scope);
  assert.equal(count,1);assert.equal(complete,true);
  assert.equal(rows.filter(x=>x.source==='execution_scan').length,2);
  assert.equal(rows.find(x=>x.source==='execution_range')!.facts.prsm_tlex_smtl,20);
  assert.ok(!rows.some(x=>x.source==='execution_total'));
  const row=rows.find(x=>x.source==='execution')!;
  assert.equal(row.day,'2026-12-28');
  assert.equal(row.item_key,kisOrderKey(scope,'KR','2026-12-28','12345678'));
  assert.notEqual(row.item_key,kisOrderKey(randomUUID(),'KR',row.day,'12345678'));
  assert.notEqual(row.item_key,kisOrderKey(scope,'US',row.day,'12345678'));
  assert.equal(row.facts.branch_key,kisBranchKey(scope,'44122'));
  assert.equal(row.facts.ord_tmd,'090300');assert.equal(row.facts.infm_tmd,'090304');
  assert.equal(row.facts.amount,222000);assert.equal(row.facts.filled,2);
  assert.doesNotMatch(JSON.stringify(rows),/sensitive|0012345678|0044122|ctac_tlno/);
});

test('미국은 현지 거래일과 국내 주문일을 구분하며 중복 지점·기간 외 주문은 보류한다',async()=>{
  const client=replay(()=>({output:[us]}));
  const {history}=await client.executionHistory({...query,market:'US'});
  const data=history[0].observations(scope);
  const row=data.rows.find(x=>x.source==='execution')!;
  assert.equal(row.day,'2026-12-28');assert.equal(row.facts.dmst_ord_dt,'20261229');
  assert.equal(row.facts.amount,201.2);assert.equal(row.facts.thco_ord_tmd,'010000');
  const mismatch=replay(()=>({output1:[kr,{...kr,ord_gno_brno:'2210'},{...kr,ord_dt:'20261226'}]}));
  const result=(await mismatch.executionHistory(query)).history[0].observations(scope);
  assert.equal(result.complete,false);assert.equal(result.ambiguous,true);
  assert.ok(!result.rows.some(r=>r.day==='2026-12-26'));
  assert.equal(result.rows.find(r=>r.source==='execution')!.facts.ambiguous,true);
  client.onPaperHistory=()=>{throw new Error('optional accounting error');};
  assert.equal((await client.executions({...query,market:'US'}))[0].filledQuantity,2);
});

test('미지원 TR은 모의에서 거절하고 실전 수수료·세금·등록환율은 네트워크 없이 합성 검증한다',()=>{
  assert.throws(()=>ledgerDescriptor('paper','KR',query.from,query.to),/모의/);
  assert.throws(()=>ledgerDescriptor('paper','US',query.from,query.to,'NAS'),/모의/);
  const k=ledgerDescriptor('live','KR',query.from,query.to);
  assert.equal(k.tr_id,'TTTC8715R');
  const local=parseLedgerPage(k,{rt_cd:'0',output1:[{...leak,pdno:'005930',trad_dt:query.to,fee:'151',tl_tax:'321'}],output2:{tot_fee:'151'}});
  assert.equal(local.details[0].fee,151);assert.equal(local.details[0].tl_tax,321);assert.equal(local.confirmed,false);
  const u=ledgerDescriptor('live','US',query.from,query.to,'NAS');
  assert.equal(u.tr_id,'CTOS4001R');
  const fx=parseLedgerPage(u,{rt_cd:'0',output1:{dmst_fee_smtl:'2.1'},output2:[{...leak,pdno:'AAPL',sll_buy_dvsn_cd:'02',
    trad_dt:query.to,sttl_dt:'20261229',crcy_cd:'USD',frcr_fee1:'2',erlm_exrt:'1405.3'}]});
  assert.equal(fx.details[0].sttl_dt,'20261229');assert.equal(fx.details[0].fx_basis,'registration');
  assert.equal(fx.details[0].dmst_wcrc_fee,null);assert.equal(fx.details[0].frcr_fee1,2);
  assert.doesNotMatch(JSON.stringify([local,fx]),/sensitive|cano/);
});

test('동일한 응답은 합치고 부분체결→완료 상태는 저장 실패 후에도 순서대로 남긴다',async()=>{
  let record=kr;
  const client=replay(()=>({output1:[record]}));
  const queue=new ExecutionEvidenceQueue();
  client.onPaperHistory=(history,at)=>queue.add(history,at);
  const orders=await client.executions(query);
  orders[0].filledQuantity=0;
  await client.executions(query);
  record={...kr,tot_ccld_qty:'3',rmn_qty:'0',tot_ccld_amt:'333000'};
  await client.executions(query);
  await assert.rejects(queue.drain(async()=>{throw new Error('write busy');}),/busy/);
  const fills:(string|number|boolean|null)[]=[];
  await queue.drain(async h=>fills.push(h.observations(scope).rows.find(r=>r.source==='execution')!.facts.filled));
  assert.deepEqual(fills,[2,3]);
  assert.equal(queue.pending,false);
});
test('장전 또는 리더 교체 시 이력 요청 및 다음 페이지를 중단한다',async()=>{
  let reads=0,active=true;
  const client=new KisClient('paper',identity,{intervalMs:0,fetch:(async input=>{
    if(String(input).includes('/oauth2/tokenP'))return Response.json({access_token:'fake',expires_in:86400});
    reads++;active=false;
    return Response.json({rt_cd:'0',output1:[kr],ctx_area_nk100:'next'},{headers:{tr_cont:'M'}});
  }) as typeof fetch});
  await assert.rejects(client.executionHistory(query,()=>false),/일시 중지/);
  assert.equal(reads,0);
  await assert.rejects(client.executionHistory(query,()=>active),/일시 중지/);
  assert.equal(reads,1);
});

const url=process.env.TEST_EXTERNAL_DATABASE_URL;
test('격리된 모의 DB에서 계좌 결합·중복 배제·정정 이력·사라진 주문과 기준 시각을 검증한다',{skip:!url},async()=>{
  const dbUrl=new URL(url!);
  assert.match(dbUrl.pathname,/^\/store_test_[a-f0-9]{32}$/);
  const root=await mkdtemp(join(tmpdir(),'accounting-test-'));
  const filename=join(root,'credentials.json');
  const schema='acct_'+randomUUID().replaceAll('-','');
  const admin=new pg.Pool({connectionString:url});
  dbUrl.searchParams.set('options','-c search_path='+schema);
  process.env.DATABASE_URL=dbUrl.href;
  process.env.APP_MODE='paper';process.env.DEPLOY_ENV='development';process.env.DATA_DIR=root;
  await writeFile(filename,JSON.stringify({mode:'paper',kis:identity}));
  const {db,initDb}=await import('../src/db.ts');
  const {bindScope}=await import('../src/ontology.ts');
  const {collectPaperHistory,recordPaperBalance,readKisEvidence}=await import('../src/kis/accounting-store.ts');
  try{
    await admin.query('CREATE SCHEMA '+schema);
    await initDb();await initDb();
    const key=await bindScope(db,true);
    const day='2026-12-28';
    const read=()=>readKisEvidence(db,key,'paper',day,'2099-12-31');
    const other=replay(()=>assert.fail('different account must not call KIS'),'00000001');
    await assert.rejects(collectPaperHistory(db,other,'KR',day),/계좌/);
    let records=[kr];
    const broker=replay(id=>id==='VTTC8434R'?{output1:[],output2:[{nass_amt:50000}]}:
      id==='VTRP6504R'?{output3:{evlu_amt_smtl:12000}}:
      id==='VTTS3012R'?{output1:[]}:{output1:records,output2:{prsm_tlex_smtl:'18'}});
    const backfill=()=>collectPaperHistory(db,broker,'KR',day);
    assert.equal((await backfill()).inserted,3);
    assert.equal((await backfill()).inserted,0);
    assert.equal((await readKisEvidence(db,key,'live',day,'2099-12-31')).length,0);
    assert.equal((await readKisEvidence(db,key,'paper',day,'2020-01-01')).length,0);
    records=[{...kr,tot_ccld_qty:'3',tot_ccld_amt:'333000',rmn_qty:'0'}];
    await delay(5);
    assert.equal((await backfill()).inserted,2); // order correction plus updated scan fingerprint
    const latest=(await read()).find(r=>r.source==='execution')!;
    assert.equal(latest.facts.filled,3);assert.equal(latest.revision,2);
    await assert.rejects(db.query('DELETE FROM kis_accounting_evidence'),/corrected/);
    assert.equal((await db.query('SELECT 1 FROM orders')).rowCount,0);
    await delay(5);records=[];
    await backfill();
    assert.equal((await read()).find(r=>r.source==='execution_scan')!.facts.complete,false);
    const {evidence}=await broker.balanceHistory(),asOf=day+'T14:59:00Z';
    await db.query("INSERT INTO valuations(as_of,holdings) VALUES($1,'[]')",[asOf]);
    assert.equal(await recordPaperBalance(db,broker,evidence,asOf),2);
    assert.equal(await recordPaperBalance(db,broker,evidence,asOf),0);
    assert.equal((await read()).find(r=>r.source==='kr_balance')!.valuation_at,new Date(asOf).toISOString());
  }finally{
    await db.end();await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await admin.end();
    await unlink(filename);await rmdir(root);
  }
});
test('폐장 후 두 시장 모두 장전 창까지 여유가 있어야 과거 두 세션을 재조회한다',async()=>{
  const {closedHistoryRange}=await import('../src/kis/accounting-store.ts');
  const afternoon=new Date('2026-12-28T08:00Z');
  assert.deepEqual(closedHistoryRange('US',afternoon),{from:'2026-12-23',to:'2026-12-24'});
  assert.deepEqual(closedHistoryRange('KR',afternoon),{from:'2026-12-24',to:'2026-12-28'});
  for(const t of ['2026-12-28T02:00Z','2026-12-28T10:21Z','2026-12-28T10:31Z','2026-12-28T14:40Z','2034-12-28T08:00Z'])
    assert.equal(closedHistoryRange('KR',new Date(t)),null);
});
