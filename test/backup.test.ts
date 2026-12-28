import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type {AccountBalances,BrokerOrder,ExecutionQuery} from '../src/kis/types.ts';
import { ObjectStore, r2Config, signV4, StoreError, validKey } from '../src/object-store.ts';

// 외부 저장소(R2): SigV4 서명, 목록·오류 해석, 밤 백업 → 복원, 30일 정리, 디스크 경보 단계.
test('SigV4: AWS 문서의 GET Object 예시와 같은 서명', () => {
  const h = signV4({
    method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', headers: { Range: 'bytes=0-9' },
    payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', date: new Date('2013-05-24T00:00:00Z'),
    region: 'us-east-1', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  });
  assert.equal(h.Authorization, 'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
    'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});

test('R2 자격 형식과 키 이름 검사', () => {
  const ok = { accountId: 'a'.repeat(32), accessKeyId: 'b'.repeat(32), secretAccessKey: 'c'.repeat(64), bucket: 'kis-backup' };
  assert.equal(r2Config(ok)?.endpoint, 'https://' + 'a'.repeat(32) + '.r2.cloudflarestorage.com');
  assert.equal(r2Config({ ...ok, bucket: 'Bad_Bucket' }), null);
  assert.equal(r2Config({ ...ok, accountId: 'x' }), null);
  assert.equal(r2Config(undefined), null);
  assert.ok(validKey('paper/backups/2026-12-10/orders/00000.ndjson.gz'));
  assert.ok(!validKey('../x') && !validKey('/x') && !validKey('a/../b') && !validKey('한글'));
});

test('ObjectStore: 서명된 요청, 목록 이어받기, 없는 객체, 오류 코드', async () => {
  const calls: { url: string; method: string; auth: string }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const h = init.headers as Record<string, string>;
    calls.push({ url, method: init.method!, auth: h.Authorization });
    const u = new URL(url);
    if (u.searchParams.get('list-type') === '2') {
      const second = u.searchParams.has('continuation-token');
      return new Response(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${second ? 'false' : 'true'}</IsTruncated>` +
        (second ? '' : '<NextContinuationToken>t1</NextContinuationToken>') +
        `<Contents><Key>p/${second ? 'b' : 'a'}</Key><Size>3</Size><LastModified>2026-12-10T00:00:00Z</LastModified></Contents></ListBucketResult>`);
    }
    if (u.pathname.endsWith('/missing')) return new Response('', { status: 404 });
    if (u.pathname.endsWith('/denied')) return new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
    return new Response(init.method === 'GET' ? 'abc' : '');
  }) as unknown as typeof fetch;
  const store = new ObjectStore(r2Config({ accountId: 'a'.repeat(32), accessKeyId: 'b'.repeat(32), secretAccessKey: 'c'.repeat(64), bucket: 'kis-backup' })!, fetcher);
  await store.put('p/a', new TextEncoder().encode('abc'));
  assert.match(calls[0].url, /^https:\/\/a{32}\.r2\.cloudflarestorage\.com\/kis-backup\/p\/a$/);
  assert.match(calls[0].auth, /^AWS4-HMAC-SHA256 Credential=b{32}\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
  assert.deepEqual((await store.list('p/')).map((o) => o.key), ['p/a', 'p/b']);
  assert.equal(await store.get('p/missing'), null);
  assert.equal(new TextDecoder().decode((await store.get('p/a'))!), 'abc');
  await assert.rejects(store.get('p/denied'), (e: unknown) => e instanceof StoreError && e.status === 403 && /AccessDenied/.test(e.message));
});

/** In-memory stand-in for the bucket. */
function memoryStore() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key: string, body: Uint8Array) { objects.set(key, body); },
    async get(key: string) { return objects.get(key) ?? null; },
    async delete(key: string) { objects.delete(key); },
    async list(prefix: string) { return [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, size: v.length, modified: '' })); },
  };
}

const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
test('백업 → 격리 복원 → 원장·잔고 대사 후 모의 잠금 해제, 보관 기간과 디스크 단계', { skip: !connection }, async (t) => {
  const namespace = 'test_backup_' + randomUUID().replaceAll('-', '');
  const isolated = 'recovery_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool({ connectionString: connection });
  const dir = await mkdtemp(join(tmpdir(), 'backup-'));
  await writeFile(join(dir, 'owner'), 'pw');
  const configure = (account: string) => writeFile(join(dir, 'credentials.json'),
    JSON.stringify({ mode:'paper', kis:{ account, product:'01', appKey:'synthetic-key', appSecret:'synthetic-secret' } }));
  await configure('11111111');
  process.env.APP_MODE = 'paper';
  process.env.OWNER_PASSWORD_FILE = join(dir, 'owner');
  process.env.DATA_DIR = dir;
  try {
    await pool.query('CREATE SCHEMA ' + namespace);
    await pool.query('CREATE SCHEMA ' + isolated);
    const url = new URL(connection!);
    url.searchParams.set('options', '-c search_path=' + namespace);
    process.env.DATABASE_URL = url.href;
    url.searchParams.set('options', '-c search_path=' + isolated);
    const target = new pg.Pool({ connectionString: url.href });
    const { db, initDb } = await import('../src/db.ts');
    try {
      await initDb();
      const b = await import('../src/backup.ts');
      const {bindScope} = await import('../src/ontology.ts');
      await bindScope(db,true);
      const { axTool } = await import('../src/ax-registry.ts');
      assert.ok(axTool('storage_status'));
      const store = memoryStore();
      // A backup containing active authorities must never re-enable the owner's orders.
      await db.query(`UPDATE settings SET running=true,live_enabled=true,autonomous_live=true,settings_version=41;
        INSERT INTO activity(action,detail) VALUES ('setup','synthetic');
        INSERT INTO strategies(id,name,market,status) VALUES(4,'synthetic','US','signal');
        INSERT INTO strategy_allocations(strategy_id,mode,budget_pct,max_positions) VALUES(4,'auto',15,4);
        INSERT INTO valuations(as_of,holdings,account_details)
          VALUES ('2026-12-10T21:45:00Z','[{"market":"US","symbol":"ABC","quantity":2}]','{"mode":"paper"}');
        INSERT INTO orders(id,market,symbol,exchange,side,quantity,price,filled,filled_amount,status,broker_id,branch,trading_date,created_at,updated_at)
          VALUES ('split','US','ABC','NASD','buy',5,100,2,200,'partial','017','1','2026-12-10','2026-12-10T21:30:00Z','2026-12-10T21:35:00Z');
        UPDATE orders SET filled=5,filled_amount=500,status='filled',updated_at='2026-12-10T21:50:00Z' WHERE id='split';
        INSERT INTO browser_sessions VALUES ('old-browser', now()+interval '1 day');
        UPDATE desktop_login_profile SET login_id='fixture-id' WHERE singleton;
        INSERT INTO desktop_sessions VALUES (gen_random_uuid(),repeat('a',64),repeat('b',64),
          repeat('c',64),NULL,now(),now(),now()+interval '1 day');
        INSERT INTO mcp_clients(name,token_hash) VALUES ('old-mcp', 'old-token');
        INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason)
          VALUES('old-request','US','ABC','ABC','NASD','2026-12-10','buy',2,100,'synthetic');
        INSERT INTO live_approvals(candidate_id,expires_at) VALUES ('old-request',now()+interval '1 hour');
        INSERT INTO order_proposals(candidate_id,code,reason,status) VALUES ('old-request','market','synthetic','accepted');
        INSERT INTO chat_messages(id,question,answer,sources) VALUES (10,'test','answer','[]');
        INSERT INTO chat_actions(message_id,account_mode,payload,title,description,confirm_label,status,expires_at,password_confirmed_at)
          VALUES (10,'paper','{}','test','','OK','processing',now()+interval '1 hour',now());
        INSERT INTO chat_action_items(message_id,seq,title,description,state) VALUES (10,1,'test','','approved');
        INSERT INTO ax_experiment_grants(id,mode,role,models,scope,dataset_rev,price_rev,request_key,expires_at,max_calls,max_usd,status)
          VALUES(gen_random_uuid(),'paper','test','{test}','test','test','test','test',now()+interval '1 hour',1,0.1,'approved')`);
      // Rows with awkward values: quotes, newlines, json, numeric precision, nulls.
      await db.query(`INSERT INTO app_events(kind,severity,title,body,data) SELECT 'test.row','info','행 '||g,E'줄\\n"따옴표"',jsonb_build_object('g',g,'n',0.1234567890123456789::numeric) FROM generate_series(1,12001) g`);
      await db.query(`INSERT INTO ai_calls(role,task,model,ms,ok,error) VALUES('other','t','m',5,false,NULL)`);
      const before = (await db.query(`SELECT count(*)::int AS n, max(id)::text AS max, md5(string_agg(row_to_json(e)::text, '|' ORDER BY id)) AS h FROM app_events e`)).rows[0];
      // Exercise non-empty v1 tables and their parent keys, including the immutable result history.
      const {cohortApi}=await import('../src/comparison-cohorts.ts');
      const sample=await cohortApi(db,'POST',null,{market:'US',from:'2026-12-07',to:'2026-12-09'},new Date('2026-12-10T21:00Z'));
      assert('cohort' in sample.body);
      await db.query(`INSERT INTO daily_nav_reviews(scope,day,revision,valuation_at,reviewed_at,statement)
        SELECT id,'2026-12-11',1,'2026-12-10T21:45Z','2026-12-12T00:00Z','{"source":"fixture"}' FROM ontology_scope;
        INSERT INTO kis_accounting_evidence(scope,mode,market,day,source,tr_id,item_key,revision,observed_at,valuation_at,facts)
          SELECT id,'paper','KR','2026-12-11','kr_balance','VTTC8434R','summary',1,'2026-12-10T21:45Z',
            '2026-12-10T21:45Z','{}' FROM ontology_scope;
        INSERT INTO evaluation_runs(marker,market,trading_date,event)
          VALUES ('plan-US-2026-12-10','US','2026-12-10','{"marker":"plan-US-2026-12-10","inputs":[]}');
        INSERT INTO comparison_sources(scope,marker,digest,snapshot)
          SELECT id,'plan-US-2026-12-10','fixture','{"source":"restore-test"}' FROM ontology_scope`);
      const now = new Date('2026-12-10T22:00:00Z'); // 07:00 KST on the 11th
      const manifest = await b.runBackup(store, now);
      assert.equal(manifest.date, '2026-12-11');
      const events = manifest.tables.find((t) => t.name === 'app_events')!;
      assert.equal(events.rows, before.n);
      assert.equal(events.parts, 3);
      assert.ok(store.objects.has('paper/backups/2026-12-11/manifest.json'));
      assert.equal(await b.backupDue(new Date('2026-12-10T23:00:00Z')), false, 'one backup per Seoul day');
      assert.equal(await b.backupDue(new Date('2026-12-11T21:00:00Z')), false, 'not before 06:30 KST');
      assert.equal(await b.backupDue(new Date('2026-12-11T21:31:00Z')), true);
      assert.deepEqual(await b.listBackups(store), ['2026-12-11']);
      assert.equal((await db.query(`SELECT count(*)::int AS n FROM app_events WHERE kind='storage.backup_done'`)).rows[0].n, 1);

      // A later attempt that fails part-way leaves the day's complete backup as it was.
      const failing = { ...store, put: async (key: string, body: Uint8Array) => { if (key.includes('/orders/')) throw new Error('network'); await store.put(key, body); } };
      const manifestBefore = store.objects.get('paper/backups/2026-12-11/manifest.json');
      await assert.rejects(b.runBackup(failing, new Date('2026-12-10T23:30:00Z')));
      assert.equal(store.objects.get('paper/backups/2026-12-11/manifest.json'), manifestBefore);
      assert.equal((await b.storageStatus(true)).lastBackup?.label, '2026-12-11', 'last success still shown after a failure');

      // The old path overwrote this application DB, including its own authorizations.
      await db.query(`DELETE FROM app_events WHERE id % 2 = 0`);
      await db.query(`UPDATE ai_calls SET task='changed'`);
      const date = '2026-12-11', file = b.backupPrefix(date) + 'manifest.json';
      await assert.rejects(b.restoreBackup(store, date, db), /격리/);
      assert.equal(manifest.version, 2);
      const raw = Buffer.from(manifestBefore!).toString();
      assert.doesNotMatch(raw, /11111111|synthetic-secret|synthetic-key|browser_sessions|desktop_sessions|mcp_clients|live_approvals/);
      assert.ok(![...store.objects.keys()].some(key => /browser_sessions|desktop_sessions|mcp_clients|live_approvals/.test(key)));
      for (const alteration of [{version:1},{mode:'live'},{production:true},{tables:manifest.tables.slice(1)}]) {
        await store.put(file, Buffer.from(JSON.stringify({...manifest,...alteration})));
        await assert.rejects(b.restoreBackup(store,date,target));
      }
      await store.put(file,manifestBefore!);
      const part = [...store.objects.keys()].find(key => key.endsWith('/app_events/00001.ndjson.gz'))!;
      const bytes = store.objects.get(part)!;
      await store.delete(part);
      await assert.rejects(b.restoreBackup(store,date,target), /조각/);
      await store.put(part,store.objects.get(part.replace('00001','00000'))!);
      await assert.rejects(b.restoreBackup(store,date,target), /지문/);
      await store.put(part,bytes);
      // Corrupt a relation and rebuild even the part digest. FK checks must still run.
      const orphanPart = [...store.objects.keys()].find(key => key.endsWith('/order_proposals/00000.ndjson.gz'))!;
      const source = store.objects.get(orphanPart)!;
      const orphan = gzipSync(gunzipSync(source).toString().replace('old-request','absent-request'));
      const altered = JSON.parse(raw);
      const entry = altered.tables.find((t:{name:string}) => t.name === 'order_proposals');
      entry.bytes = orphan.length;
      entry.sha256 = [createHash('sha256').update(orphan).digest('hex')];
      await store.put(orphanPart,orphan);
      await store.put(file,Buffer.from(JSON.stringify(altered)));
      await assert.rejects(b.restoreBackup(store,date,target),{ code:'23503' });
      await store.put(orphanPart,source);
      await store.put(file,manifestBefore!);
      await configure('22222222');
      await assert.rejects(b.restoreBackup(store,date,target), /계좌/);
      assert.deepEqual(await b.appTables(target), [], 'no partial initialization after failure');
      await configure('11111111');
      const started = performance.now();
      const restored = await b.restoreBackup(store,date,target);
      for(const table of ['desktop_login_profile','kis_accounting_evidence','daily_nav_reviews','evaluation_runs','comparison_sources','comparison_cohorts',
        'comparison_results','comparison_refresh','report_order_states']){
        const select='SELECT row_to_json(t)::text AS entry FROM '+table+' t ORDER BY 1';
        const original=(await db.query(select)).rows;
        assert(original.length>0,table);
        assert.deepEqual((await target.query(select)).rows,original,table);
      }
      await assert.rejects(target.query("UPDATE comparison_results SET seal='changed'"),/immutable/);
      await assert.rejects(target.query('DELETE FROM daily_nav_reviews'),/corrected/);
      t.diagnostic(`격리 복원 ${Math.round(performance.now()-started)}ms · ${restored.tables.length}개 표`);
      const startup = async () => {
        const sourceUrl = process.env.DATABASE_URL!;
        process.env.DATABASE_URL = url.href;
        try {
          const check = await import(new URL('../src/db.ts?startup='+randomUUID(),import.meta.url).href);
          try { await check.initDb(); }
          finally { await check.db.end(); }
        } finally { process.env.DATABASE_URL = sourceUrl; }
      };
      await assert.rejects(startup(),/기동/);
      await assert.rejects(b.restoreBackup(store,date,target), /격리/);
      assert.equal((await db.query('SELECT task FROM ai_calls')).rows[0].task, 'changed', 'source intact');
      assert.deepEqual((await target.query(`SELECT running,halted,live_enabled,autonomous_live,
        (SELECT count(*)::int FROM live_approvals) AS approvals,
        (SELECT count(*)::int FROM mcp_clients WHERE revoked_at IS NULL) AS tokens,
        (SELECT count(*)::int FROM chat_action_items WHERE state='approved') AS cards,
        (SELECT count(*)::int FROM ax_experiment_grants WHERE status='approved') AS experiments FROM settings`)).rows[0],
        {running:false,halted:true,live_enabled:false,autonomous_live:false,approvals:0,tokens:0,cards:0,experiments:0});
      assert.ok(restored.tables.length > 20);
      const after = (await target.query(`SELECT count(*)::int AS n, max(id)::text AS max, md5(string_agg(row_to_json(e)::text, '|' ORDER BY id)) AS h FROM app_events e`)).rows[0];
      assert.deepEqual(after, before);
      assert.equal((await target.query(`SELECT task FROM ai_calls`)).rows[0].task, 't');
      const next = (await target.query(`INSERT INTO app_events(kind,severity,title) VALUES('test.row','info','다음') RETURNING id::text`)).rows[0].id;
      assert.equal(BigInt(next), BigInt(before.max) + 1n, 'sequence continues after the restored max');
      await assert.rejects(b.restoreBackup(store, '2026-11-01',target), /없거나/);
      assert.equal((await target.query(`SELECT count(*)::int AS n FROM recovery_retired_candidates WHERE candidate_id='old-request'`)).rows[0].n, 1);
      assert.equal((await target.query('SELECT count(*)::int AS n FROM browser_sessions')).rows[0].n, 0);
      assert.equal((await target.query('SELECT count(*)::int AS n FROM desktop_sessions')).rows[0].n, 0);
      assert.equal((await target.query('SELECT status FROM order_proposals')).rows[0].status,'dismissed');
      assert.equal((await target.query('SELECT password_confirmed_at FROM chat_actions')).rows[0].password_confirmed_at,null);
      assert.deepEqual((await target.query(`SELECT status,budget_pct::int AS budget,max_positions FROM strategies
        JOIN strategy_allocations ON strategy_id=id`)).rows[0], {status:'paused',budget:15,max_positions:4});
      assert.equal((await target.query('SELECT enabled FROM report_policy')).rows[0].enabled,false);
      assert.deepEqual((await target.query('SELECT action FROM activity ORDER BY id')).rows.map(r=>r.action),['setup','recovery.locked']);
      assert.ok(Number((await target.query('SELECT settings_version FROM settings')).rows[0].settings_version) > 41);
      for (const command of ['running=true','halted=false','autonomous_live=true','live_enabled=true'])
        await assert.rejects(target.query('UPDATE settings SET '+command), /복구/);
      await assert.rejects(target.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,status,trading_date)
        VALUES ('replay','old-request','US','ABC','NASD','buy',2,100,'sending','2026-12-10')`), /복구/);

      // The recovery reader deliberately has no order method.
      const { releaseRecoveredPaper } = await import('../src/recovery.ts');
      const time = new Date('2026-12-12T08:00:00Z');
      const calls:ExecutionQuery[] = [];
      const late:BrokerOrder = {market:'US',symbol:'ABC',tradingDate:'20261211',brokerOrderId:'018',branch:'1',
        side:'buy',orderedQuantity:2,filledQuantity:2,filledAmount:200,limitPrice:100,averageFillPrice:100,
        remainingQuantity:0,status:'filled'};
      const split:BrokerOrder = {...late,brokerOrderId:'017',tradingDate:'20261210',orderedQuantity:5,filledQuantity:5,filledAmount:500};
      const balance:AccountBalances = {mode:'paper',receivedAt:time.toISOString(),cash:{KRW:100,USD:0},
        totalNavKrw:null,exchangeRateUsdKrw:1250,holdings:[{market:'US',symbol:'ABC',exchange:'NASD',
          currency:'USD',name:'ABC',price:100,quantity:7,availableQuantity:7,averagePrice:100,marketValue:700}]};
      const reader = {
        balances:async () => balance,
        executions:async (q:ExecutionQuery) => {calls.push(q); return q.market==='US'?[split,late]:[];},
        paperUsOutstanding:async ():Promise<BrokerOrder[]> => [],
      };
      const generation = restored.generation;
      const release = (id=generation,password='pw') => releaseRecoveredPaper(target,reader,id,password,()=>time);
      await assert.rejects(release(generation,'bad'),/오너/);
      await assert.rejects(release(randomUUID()),/세대/);
      const worker = await target.connect();
      try {
        await worker.query('BEGIN');
        assert.equal((await worker.query('SELECT pg_try_advisory_xact_lock(4172510) AS ok')).rows[0].ok,true);
        await assert.rejects(release(), /워커/);
        assert.equal(calls.length,0);
      } finally {
        await worker.query('ROLLBACK');
        worker.release();
      }
      await assert.rejects(releaseRecoveredPaper(target,reader,generation,'pw',()=>new Date('2026-12-11T01:00:00Z')), /장외/);
      await configure('22222222');
      await assert.rejects(release(),/계좌/);
      await configure('11111111');
      await assert.rejects(target.query(`UPDATE valuations SET as_of='2026-12-12T00:00:00Z'`),{code:'23503'});
      await target.query(`INSERT INTO valuations(as_of,holdings,account_details)
        SELECT '2026-12-12T00:00:00Z',holdings,account_details FROM valuations WHERE as_of='2026-12-10T21:45:00Z'`);
      await assert.rejects(release(),/잔고/);
      await target.query(`DELETE FROM valuations WHERE as_of='2026-12-12T00:00:00Z'`);
      await target.query('UPDATE valuations SET account_details=NULL');
      await assert.rejects(release(),/잔고/);
      await target.query(`UPDATE valuations SET account_details='{"mode":"paper"}'`);
      assert.equal(calls.length,0,'no broker reads before identity and owner checks');
      await assert.rejects(releaseRecoveredPaper(target,{...reader,paperUsOutstanding:async()=>[late]},generation,'pw',()=>time), /미체결/);
      await assert.rejects(releaseRecoveredPaper(target,{...reader,executions:async()=>{throw Error('offline');}},generation,'pw',()=>time), /offline/);
      late.status='unknown';
      await assert.rejects(release(),/미확정/);
      assert.equal((await target.query('SELECT released_at FROM recovery_guard')).rows[0].released_at,null);
      late.status='filled';
      balance.receivedAt = now.toISOString();
      await assert.rejects(release(),/잔고/);
      assert.equal((await target.query('SELECT count(*)::int AS n FROM external_order_observations')).rows[0].n,0,
        'failed verification must roll back gap observations');
      balance.receivedAt = time.toISOString();
      balance.holdings[0].quantity=6;
      await assert.rejects(release(),/잔고/);
      balance.holdings[0].quantity=7; // 2 already reflected, +3 before backup, +2 found in the gap.
      await assert.rejects(releaseRecoveredPaper(target,{...reader,executions:async()=>[]},generation,'pw',()=>time),/누락/);
      split.filledAmount = 501;
      await assert.rejects(release(),/원장/);
      split.filledAmount = 500;
      calls.length=0;
      await release();
      await startup();
      await configure('22222222');
      await assert.rejects(startup(),/계좌/);
      await configure('11111111');
      assert.deepEqual(calls.map(q=>[q.market,q.from,q.to]),[['KR','20261211','20261212'],['US','20261210','20261212']]);
      assert.equal((await target.query('SELECT count(*)::int AS n FROM external_order_observations')).rows[0].n,1);
      assert.deepEqual((await target.query('SELECT halted,running,live_enabled,autonomous_live FROM settings')).rows[0],
        {halted:true,running:false,live_enabled:false,autonomous_live:false});
      await assert.rejects(release(),/세대/);
      await target.query('UPDATE settings SET halted=false');
      await assert.rejects(target.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,status,trading_date)
        VALUES ('replay','old-request','US','ABC','NASD','buy',2,100,'sending','2026-12-10')`), /복구/);

      // Retention: backups older than 30 days go, manifest first; others stay.
      await store.put('paper/backups/2026-11-01/manifest.json', new Uint8Array(1));
      await store.put('paper/backups/2026-11-01/orders/00000.ndjson.gz', new Uint8Array(1));
      await store.put('live/backups/2026-11-01/manifest.json', new Uint8Array(1));
      assert.equal(await b.pruneBackups(store, now), 2);
      assert.ok(store.objects.has('live/backups/2026-11-01/manifest.json'), 'other account environment untouched');
      assert.ok(store.objects.has('paper/backups/2026-12-11/manifest.json'));

      assert.equal(b.diskLevel(40), 'ok');
      assert.equal(b.diskLevel(12), 'low');
      assert.equal(b.diskLevel(3), 'critical');
      const disk = await b.checkDisk(now, dir);
      assert.ok(disk.totalBytes > 0 && disk.dbBytes > 0);
      const status = await b.storageStatus(false);
      assert.equal(status.lastBackup?.label, '2026-12-11');
      assert.equal(status.disk.dbBytes, disk.dbBytes);
    } finally {
      await target.end();
      await db.end();
    }
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + isolated + ' CASCADE');
    await pool.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
    await pool.end();
  }
});
