import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

// 앱 데이터 이해 계층(src/semantic): 개체 목록이 실제 스키마와 맞는지, ref, 결과 정리, 합성 조회(주문 경위·종목·전략·판단 재현), MCP 자료·프롬프트.
const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
const namespace = 'test_sem_' + randomUUID().replaceAll('-', '');
if (connection) {
  const url = new URL(connection);
  url.searchParams.set('options', '-c search_path=' + namespace);
  process.env.DATABASE_URL = url.href;
}
process.env.APP_MODE = 'paper';

/** Tables and columns as the schema files create them (CREATE TABLE bodies and ALTER TABLE … ADD COLUMN). */
async function schemaColumns() {
  const dir = new URL('../src/', import.meta.url);
  const tables = new Map<string, Set<string>>();
  const types = '(?:text|bigint|integer|int|numeric|bigserial|serial|jsonb|boolean|timestamptz|date|smallint|real|double|bytea|vector|tsvector|uuid)';
  for (const f of (await readdir(dir)).filter((x) => x.endsWith('.sql'))) {
    const sql = await readFile(new URL(f, dir), 'utf8');
    for (const m of sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([^;]*)\);/g)) {
      const cols = tables.get(m[1]) ?? new Set<string>();
      for (const c of m[2].matchAll(new RegExp('(?:^|[,(]\\s*|\\n\\s*)(\\w+)\\s+' + types + '\\b', 'g'))) cols.add(c[1]);
      tables.set(m[1], cols);
    }
    for (const m of sql.matchAll(/ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+)/g)) {
      if (!tables.has(m[1])) tables.set(m[1], new Set());
      tables.get(m[1])!.add(m[2]);
    }
  }
  return tables;
}

test('개체 목록: 표·열·연결이 스키마에 있고, 적은 도구가 모두 등록돼 있다', async () => {
  const { entities } = await import('../src/semantic/entities.ts');
  await import('../src/ax-supervisor.ts');
  const { axTool } = await import('../src/ax-registry.ts');
  const tables = await schemaColumns();
  const kinds = new Set(entities.map((e) => e.kind));
  assert.equal(kinds.size, entities.length, 'one entry per kind');
  for (const e of entities) {
    const cols = tables.get(e.table);
    assert.ok(cols, `${e.kind}: table ${e.table} exists`);
    for (const c of [...e.key, e.time.column, ...Object.keys(e.fields)]) assert.ok(cols.has(c), `${e.kind}: ${e.table}.${c} exists`);
    for (const l of e.links) {
      const [t, c] = l.via.split('.');
      assert.ok(tables.get(t)?.has(c), `${e.kind} → ${l.to}: ${l.via} exists`);
      assert.ok(kinds.has(l.to), `${e.kind} → ${l.to} is a kind`);
      assert.ok(t === e.table || t === entities.find((x) => x.kind === l.to)!.table, `${l.via} sits in one of the two tables`);
    }
    for (const t of e.tools) assert.ok(axTool(t), `${e.kind}: tool ${t} is registered`);
  }
  const { refKinds } = await import('../src/semantic/refs.ts');
  assert.deepEqual([...kinds].sort(), [...refKinds].sort(), 'every ref kind has a catalog entry');
});

test('플레이북: 순서에 적은 도구가 모두 있고, 서버 안내문이 개체 목록에서 나온다', async () => {
  await import('../src/ax-supervisor.ts');
  const { axTool, axTools } = await import('../src/ax-registry.ts');
  const { playbooks, playbookPrompt, serverInstructions } = await import('../src/semantic/playbooks.ts');
  assert.equal(playbooks.length, 6);
  for (const p of playbooks) {
    const named = p.steps.join(' ').match(/\b[a-z]+(?:_[a-z0-9]+)+\b/g) ?? [];
    assert.ok(named.length, p.name + ' names tools');
    for (const n of named.filter((x) => !['min_severity'].includes(x))) assert.ok(axTool(n), `${p.name}: ${n} is a tool`);
    assert.match(playbookPrompt(p, {}), /순서\n1\. /);
  }
  const text = serverInstructions();
  assert.match(text, /order_lineage/);
  assert.match(text, /- stock\(종목\)/);
  // Overlap lint: tool names and descriptions are unique across the registry.
  const tools = axTools({ owner: true });
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length);
  assert.equal(new Set(tools.map((t) => t.description)).size, tools.length, 'no two tools share a description');
});

test('ref: 읽기·쓰기, 잘못된 형식은 null', async () => {
  const { parseRef, formatRef } = await import('../src/semantic/refs.ts');
  assert.deepEqual(parseRef('stock:KR:005930'), { kind: 'stock', id: '005930', market: 'KR' });
  assert.deepEqual(parseRef('order:O-017'), { kind: 'order', id: 'O-017' });
  assert.equal(formatRef(parseRef('candidate:INT-5')!), 'candidate:INT-5');
  assert.deepEqual(parseRef('stock:US:BRK-B'), { kind: 'stock', id: 'BRK-B', market: 'US' }, 'US share classes the universe stores');
  for (const bad of ['', 'order', 'nope:1', 'stock:US:-X', 'signal:abc', 'stock:005930', 'order:a b', 123, null]) assert.equal(parseRef(bad), null, String(bad));
});

test('결과 정리: 기존 도구 결과에 ref와 연결을 더하고 값은 바꾸지 않는다', async () => {
  const { shapeResult } = await import('../src/semantic/shape.ts');
  const orders = [{ id: 'O-1', market: 'KR', symbol: '005930', status: 'filled' }];
  assert.deepEqual(shapeResult('orders_recent', orders), [{ id: 'O-1', market: 'KR', symbol: '005930', status: 'filled', ref: 'order:O-1', links: ['stock:KR:005930'] }]);
  const intents = { intents: [{ id: 4, signalId: '9', strategyId: '2', candidateId: null, market: 'US', symbol: 'AAPL' }], allocations: {} };
  assert.deepEqual((shapeResult('strategy_intents', intents) as typeof intents).intents[0],
    { id: 4, signalId: '9', strategyId: '2', candidateId: null, market: 'US', symbol: 'AAPL', ref: 'intent:4', links: ['signal:9', 'strategy:2', 'stock:US:AAPL'] });
  assert.deepEqual(shapeResult('events_recent', [{ id: 3, subject: 'data:KR' }, { id: 4, subject: 'order:O-1' }]),
    [{ id: 3, subject: 'data:KR', ref: 'event:3' }, { id: 4, subject: 'order:O-1', ref: 'event:4', links: ['order:O-1'] }], 'only valid refs become links');
  assert.deepEqual(shapeResult('orders_recent', { error: 'x' }), { error: 'x' });
  assert.deepEqual(shapeResult('controls_get', { a: 1 }), { a: 1 });
});

test('합성 조회: 시그널부터 체결·결과까지 경위, 종목·전략 한눈에, 판단 재현은 그때 자료만', { skip: !connection }, async () => {
  const pool = new pg.Pool({ connectionString: connection });
  await pool.query('CREATE SCHEMA ' + namespace);
  const { db, initDb } = await import('../src/db.ts');
  try {
    await initDb();
    await import('../src/ax-supervisor.ts');
    const sem = await import('../src/semantic/index.ts');
    const { runTool } = await import('../src/ax-registry.ts');
    const ctx = { mode: 'paper' as const, owner: true, now: () => new Date() };

    await db.query(`INSERT INTO instruments(market,symbol,exchange,name) VALUES('KR','005930','KOSPI','삼성전자')`);
    for (let i = 0; i < 10; i++) await db.query(`INSERT INTO daily_prices(market,symbol,day,open,high,low,close,volume) VALUES('KR','005930',$1,$2,$2,$2,$2,1000)`,
      [`2026-12-${String(i + 1).padStart(2, '0')}`, 50000 + i * 100]);
    const { rows: [s] } = await db.query(`INSERT INTO strategies(name,market,status) VALUES('돌파','KR','signal') RETURNING id::text`);
    await db.query(`INSERT INTO strategy_versions(strategy_id,version,rules) VALUES($1,1,'{}')`, [s.id]);
    await db.query(`INSERT INTO strategy_allocations(strategy_id,mode,budget_pct,max_positions) VALUES($1,'auto',20,3)`, [s.id]);
    const { rows: [g] } = await db.query(`INSERT INTO signals(strategy_id,version,market,symbol,name,side,bar_day,reference_price,quantity,limit_price,trading_date,reason,expires_at,created_at)
      VALUES($1,1,'KR','005930','삼성전자','buy','2026-12-05',50400,0,50400,'2026-12-08','20일 고점 돌파','2026-12-09','2026-12-05T08:00Z') RETURNING id::text`, [s.id]);
    const { rows: [it] } = await db.query(`INSERT INTO strategy_intents(strategy_id,version,signal_id,mode,market,symbol,name,side,bar_day,trading_date,reference_price,weight_pct,reason,expires_at,status,candidate_id,routed_at,created_at)
      VALUES($1,1,$2,'auto','KR','005930','삼성전자','buy','2026-12-05','2026-12-08',50400,10,'20일 고점 돌파','2026-12-09','routed',null,'2026-12-07T23:00Z','2026-12-05T08:01Z') RETURNING id::text`, [s.id, g.id]);
    const cid = 'INT-' + it.id;
    await db.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,evidence,origin,signal_id,source,strategy_id,created_at)
      VALUES($1,'KR','005930','삼성전자','KRX','2026-12-08','buy',3,50400,'채택 전략 시그널','[]','signal',$2,'adopted',$3,'2026-12-07T23:00Z')`, [cid, g.id, s.id]);
    await db.query('UPDATE strategy_intents SET candidate_id=$1 WHERE id=$2', [cid, it.id]);
    await db.query(`INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,filled,filled_amount,status,trading_date,created_at)
      VALUES('O-9',$1,'KR','005930','KRX','buy',3,50400,3,151200,'filled','2026-12-08','2026-12-08T00:01Z')`, [cid]);
    await db.query(`INSERT INTO journal(event_key,order_id,occurred_at,event,detail) VALUES('k1','O-9','2026-12-08T00:02Z','체결','3주 체결')`);
    await db.query(`INSERT INTO signal_outcomes(signal_id,horizon,day,return_pct) VALUES($1,1,'2026-12-08',1.2)`, [g.id]);
    await db.query(`INSERT INTO disclosures(receipt_no,market,symbol,corp_name,report_name,filer,received_date,severity,fetched_at)
      VALUES('2026120400001','KR','005930','삼성전자','주요사항보고서','삼성전자','2026-12-04','caution','2026-12-04T10:00Z'),
        ('2026121000001','KR','005930','삼성전자','나중 공시','삼성전자','2026-12-10',null,'2026-12-10T10:00Z'),
        ('2026120700009','KR','005930','삼성전자','판단 뒤에 받은 공시','삼성전자','2026-12-07','caution','2026-12-08T05:00Z')`);
    // A block filing today: the summary flag follows the order gate's risk rule, not the five-row list.
    await db.query(`INSERT INTO disclosures(receipt_no,market,symbol,corp_name,report_name,filer,received_date,severity,category)
      VALUES('2099010100001','KR','005930','삼성전자','횡령 혐의 발생','삼성전자',(now() AT TIME ZONE 'Asia/Seoul')::date,'block','embezzlement')`);
    await db.query(`INSERT INTO research(id,market,title,summary,source_url,as_of,model_allowed) VALUES('N-1','WORLD','허용 뉴스','요약','https://example.com/1','2026-12-07T00:00Z',true),
      ('N-2','KR','허용 안 된 자료','비공개','https://example.com/2','2026-12-07T00:00Z',false)`);
    await db.query(`UPDATE research SET received_at=as_of`);
    // A pre-open AI candidate with no signal, stopped as a proposal.
    await db.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,evidence,source,ai_gate,created_at)
      VALUES('D-1','KR','005930','삼성전자','KRX','2026-12-09','buy',5,50900,'장전 판단','[]','preopen','pass','2026-12-08T23:40Z')`);
    await db.query(`INSERT INTO order_proposals(candidate_id,code,reason) VALUES('D-1','weight','종목 비중 한도 초과')`);

    for (const start of ['order:O-9', 'candidate:' + cid, 'intent:' + it.id, 'signal:' + g.id]) {
      const l = await sem.orderLineage(start) as any;
      assert.deepEqual(l.steps.map((x: any) => x.step).filter((x: string) => !x.startsWith('알림')),
        ['시그널', '매매 의도', '주문 경로로 넘김', '채택 전략 후보', '주문', '일지: 체결'], start);
      assert.equal(l.strategy.ref, 'strategy:' + s.id);
      assert.deepEqual(l.outcomes, [{ horizonDays: 1, day: '2026-12-08', returnPct: 1.2 }]);
      assert.match(l.status, /filled/);
    }
    const pre = await sem.orderLineage('proposal:D-1') as any;
    assert.deepEqual(pre.steps.filter((x: any) => !x.step.startsWith('알림')).map((x: any) => x.step), ['장전 AI 판단', '제안(오너 확인 대기)']);
    assert.equal(pre.status, '오너 확인을 기다리는 제안');
    assert.ok(pre.steps.some((x: any) => x.step === '알림: proposal.created'), 'the proposal alert joins the lineage');
    assert.equal((await sem.orderLineage('order:none') as any).found, false);
    await assert.rejects(sem.orderLineage('report:R-1'), sem.SemanticError);

    const sym = await sem.symbol360('KR', '005930') as any;
    assert.equal(sym.name, '삼성전자');
    assert.match(sym.summary, /보유 없음 · 최근 30일 시그널|보유 없음/);
    assert.match(sym.summary, /자동매매 제외: 횡령·배임/);
    assert.equal(sym.autoBuyBlocked[0].label, '횡령·배임');
    assert.equal(sym.candidates[0].ref, 'candidate:D-1', 'only candidates without an order');
    assert.equal(sym.orders[0].ref, 'order:O-9');

    const st = await sem.strategy360(s.id) as any;
    assert.equal(st.allocation.budgetPct, 20);
    assert.deepEqual(st.orders, [{ status: 'filled', n: 1 }]);
    assert.deepEqual(st.outcomes, [{ horizon: 1, n: 1, avgReturnPct: 1.2, winPct: 100 }]);

    const rp = await sem.decisionReplay('order:O-9') as any;
    assert.equal(rp.decision.ref, 'candidate:' + cid);
    assert.equal(rp.knownThen.closes[0].day, '2026-12-05', 'a candidate from a signal knew the signal\'s bar');
    assert.deepEqual(rp.knownThen.disclosures.map((d: any) => d.title), ['주요사항보고서'], 'a later disclosure, or one fetched after the decision, is not known then');
    assert.deepEqual(rp.knownThen.news.map((n: any) => n.ref), ['news:N-1'], 'WORLD news counts; model_allowed=false does not');
    // Scorecards: the decision's own strategy version (found through the signal), computed before the decision only.
    await db.query(`INSERT INTO strategy_versions(strategy_id,version,rules) VALUES($1,2,'{}')`, [s.id]);
    await db.query(`INSERT INTO strategy_scorecards(strategy_id,version,day,status,data,computed_at) VALUES
      ($1,1,'2026-12-05','ok','{}','2026-12-05T09:00Z'),($1,1,'2026-12-07','stop','{}','2026-12-08T01:00Z'),($1,2,'2026-12-06','watch','{}','2026-12-06T09:00Z')`, [s.id]);
    assert.deepEqual((await sem.decisionReplay('order:O-9') as any).knownThen.scorecard, { day: '2026-12-05', version: 1, status: 'ok' },
      'version 1 only, and not the one computed after the decision');
    const rs = await sem.decisionReplay('signal:' + g.id) as any;
    assert.equal(rs.knownThen.closes[0].day, '2026-12-05', 'a signal knew its own closing bar');
    assert.equal(rs.learnedLater.closes[0].day, '2026-12-06');
    assert.equal((await sem.entityGet('news:N-2') as any).found, false, 'model_allowed=false is never handed to AI');
    assert.equal((await sem.entityGet('news:N-1') as any).found, undefined);

    // Approval survives live_approvals being cleared: it is read from the order.
    await db.query(`UPDATE orders SET owner_approved_at='2026-12-08T00:00Z' WHERE id='O-9'`);
    assert.ok((await sem.orderLineage('order:O-9') as any).steps.some((x: any) => x.step === '실전 승인'));
    // An owner-adopted signal whose intent the router then held: the intent still finds the SIG- candidate, and held is not a handoff.
    const { rows: [g2] } = await db.query(`INSERT INTO signals(strategy_id,version,market,symbol,name,side,bar_day,reference_price,quantity,limit_price,trading_date,reason,expires_at,created_at)
      VALUES($1,1,'KR','005930','삼성전자','buy','2026-12-09',50800,0,50800,'2026-12-10','재돌파','2026-12-11','2026-12-09T08:00Z') RETURNING id::text`, [s.id]);
    const { rows: [it2] } = await db.query(`INSERT INTO strategy_intents(strategy_id,version,signal_id,mode,market,symbol,name,side,bar_day,trading_date,reference_price,weight_pct,reason,expires_at,status,note,routed_at,created_at)
      VALUES($1,1,$2,'auto','KR','005930','삼성전자','buy','2026-12-09','2026-12-10',50800,10,'재돌파','2026-12-11','held','이미 채택됨','2026-12-09T23:00Z','2026-12-09T08:01Z') RETURNING id::text`, [s.id, g2.id]);
    await db.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,evidence,origin,signal_id,created_at)
      VALUES($1,'KR','005930','삼성전자','KRX','2026-12-10','buy',1,50800,'오너 채택','[]','signal',$2,'2026-12-09T09:00Z')`, ['SIG-' + g2.id, g2.id]);
    const held = (await sem.orderLineage('intent:' + it2.id) as any).steps.map((x: any) => x.step);
    assert.ok(held.includes('주문 경로에서 보류') && !held.includes('주문 경로로 넘김'), held.join());
    assert.ok(held.includes('시그널 채택 후보'), 'candidate found through the signal');
    assert.equal((await sem.decisionReplay('candidate:SIG-' + g2.id) as any).knownThen.closes[0].day, '2026-12-09', 'adopted after the close keeps that day\'s bar');
    assert.equal(rp.learnedLater.closes[0].day, '2026-12-06');
    assert.equal((await sem.decisionReplay('candidate:D-1') as any).knownThen.closes[0].day, '2026-12-08', 'a pre-open candidate excludes that day\'s close');
    assert.equal(rp.learnedLater.order.ref, 'order:O-9');

    const ent = await sem.entityGet('candidate:' + cid) as any;
    const refs = ent.links.map((l: any) => l.ref);
    for (const r of ['signal:' + g.id, 'strategy:' + s.id, 'order:O-9']) assert.ok(refs.includes(r), r);
    const stock = await sem.entityGet('stock:KR:005930') as any;
    assert.ok(stock.links.some((l: any) => l.ref === 'disclosure:2026120400001'));

    // Through the registry (what AX and MCP call): refs on existing tool rows, composite tools, refusals as {error}.
    const rows = await runTool('orders_recent', {}, ctx) as any[];
    assert.equal(rows[0].ref, 'order:O-9');
    assert.equal((await runTool('order_lineage', { ref: 'order:O-9' }, ctx) as any).steps.length >= 6, true);
    assert.match((await runTool('order_lineage', { ref: 'report:R-1' }, ctx) as any).error, /주문 경위/);
    assert.equal((await runTool('symbol_360', { symbol: '005930' }, ctx) as any).ref, 'stock:KR:005930');
    assert.equal((await runTool('schema_describe', { kind: 'order' }, { ...ctx, owner: false }) as any).table, 'orders');
    assert.match((await runTool('entity_get', { ref: 'order:O-9' }, { ...ctx, owner: false }) as any).error, /사용할 수 없는/);

    // MCP: resources and prompts come from the same layer.
    const m = await import('../src/mcp.ts');
    const client = { id: '1', name: 'test', scope: 'read' as const };
    const call = async (method: string, params?: unknown) => await m.handleMcp({ jsonrpc: '2.0', id: 1, method, params }, client) as any;
    const init = await call('initialize', { protocolVersion: '2025-06-18' });
    assert.ok(init.result.capabilities.resources && init.result.capabilities.prompts);
    assert.match(init.result.instructions, /order_lineage/);
    assert.ok((await call('resources/list')).result.resources.some((r: any) => r.uri === 'kis://schema/entities'));
    assert.equal((await call('resources/templates/list')).result.resourceTemplates[0].uriTemplate, 'kis://entity/{ref}');
    const map = JSON.parse((await call('resources/read', { uri: 'kis://schema/entities' })).result.contents[0].text);
    assert.equal(map.entities.length, sem.entities.length);
    const one = JSON.parse((await call('resources/read', { uri: 'kis://entity/' + encodeURIComponent('order:O-9') })).result.contents[0].text);
    assert.equal(one.ref, 'order:O-9');
    assert.equal((await call('resources/read', { uri: 'kis://nope' })).error.code, -32002);
    assert.equal((await call('resources/read', { uri: 'kis://entity/order:missing' })).error.code, -32002, 'a missing record');
    assert.equal((await call('resources/read', { uri: 'kis://entity/order%ZZ' })).error.code, -32602, 'bad percent encoding');
    const prompts = (await call('prompts/list')).result.prompts;
    assert.equal(prompts.length, 6);
    assert.equal((await call('prompts/get', { name: 'symbol_check' })).error.code, -32602, 'required argument');
    const got = (await call('prompts/get', { name: 'symbol_check', arguments: { symbol: '005930' } })).result;
    assert.match(got.messages[0].content.text, /symbol: 005930/);

    const signalReplay=await sem.decisionReplay('order:O-9',true) as any;
    assert.equal(signalReplay.decision.at,'2026-12-05T08:00:00.000Z');
    assert.equal(signalReplay.knownThen.reference.close,50400);
    assert.ok(!('learnedLater' in signalReplay));
    assert.ok('error' in await sem.decisionReplay('candidate:D-1',true),'legacy timestamps cannot substitute for a model decision');
    const event={marker:'plan-KR-2026-12-09',selectedAt:'2026-12-08T23:30:00Z',decidedAt:'2026-12-08T23:40:00Z',
      inputs:[{candidateId:'D-1',symbol:'005930',side:'buy',reason:'원제안',closeDay:'2026-12-08',close:50000}]};
    await db.query("INSERT INTO evaluation_runs(marker,market,trading_date,event) VALUES($1,'KR','2026-12-09',$2)",[event.marker,event]);
    await db.query(`INSERT INTO price_revisions(market,kind,symbol,day,revision,session_close,observed_at,close,source,adjustment) VALUES
      ('KR','stock','005930','2026-12-08',1,'2026-12-08T06:30Z','2026-12-08T07:00Z',50000,'kis.daily','adjusted'),
      ('KR','stock','005930','2026-12-08',2,'2026-12-08T06:30Z','2026-12-08T23:35Z',48000,'kis.daily','adjusted')`);
    await db.query(`INSERT INTO research(id,market,title,summary,as_of,received_at,model_allowed)
      VALUES('LATE','KR','늦게 수신','요약','2026-12-08T22:00Z','2026-12-08T23:31Z',true)`);
    const historical=await sem.decisionReplay('candidate:D-1',true) as any;
    assert.equal(historical.decision.reason,'원제안');
    assert.equal(historical.knownThen.closes[0].close,50000);
    assert.deepEqual(historical.knownThen.news.map((n:any)=>n.ref),['news:N-1']);
    assert.ok(!JSON.stringify(historical).includes('48000'));
    assert.ok(!('learnedLater' in historical));
  } finally {
    await db.end();
    await pool.query('DROP SCHEMA IF EXISTS ' + namespace + ' CASCADE');
    await pool.end();
  }
});
