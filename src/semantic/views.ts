// 앱 데이터 이해 계층: 합성 조회. 여러 표를 한 번에 이어 읽어, AI와 화면이 같은 답을 받는다.
// 모두 읽기 전용이다. 결과의 각 줄에는 ref가 붙어 있어 다음 조회(entity_get, order_lineage …)로 이어갈 수 있다.
import { db } from '../db.ts';
import { entities, entity, type Entity } from './entities.ts';
import { formatRef, parseRef, ref, symbolPattern, type Ref } from './refs.ts';
import { riskFlags } from '../dart.ts';
import { replayAtDecision } from './strict-replay.ts';
import {allowedNews} from '../news-permission.ts';

type Row = Record<string, any>;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));

/** Cuts long text fields so one entity never floods a model's context. */
function trimRow(row: Row, max = 600): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) out[k] = typeof v === 'string' && v.length > max ? v.slice(0, max) + '…' : v;
  return out;
}

export class SemanticError extends Error {}
const badRef = (raw: unknown) => new SemanticError('ref 형식이 올바르지 않습니다: ' + String(raw).slice(0, 80) + ' (예: order:O-017, candidate:D-024, stock:KR:005930)');

function keyWhere(e: Entity, r: Ref): { sql: string; args: unknown[] } {
  if (e.kind === 'stock') return { sql: 'market=$1 AND symbol=$2', args: [r.market, r.id] };
  return { sql: `${e.key[0]}::text=$1`, args: [r.id] };
}
function rowRef(e: Entity, row: Row) {
  return e.kind === 'stock' ? ref('stock', row.symbol, row.market) : ref(e.kind, row[e.key[0]]);
}

/** One entity by ref: its row (long text cut) and the refs it links to, both ways. */
export async function entityGet(raw: unknown) {
  const r = parseRef(raw);
  const e = r && entity(r.kind);
  if (!r || !e) throw badRef(raw);
  const where = keyWhere(e, r);
  // Both the entity_get tool and MCP resource reads resolve their references here.
  const table = e.kind === 'chat' ? 'ax_searchable_chat' :
    e.kind==='news' ? `(SELECT r.* FROM research r WHERE ${allowedNews})` : e.table;
  const { rows: [found] } = await db.query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE ${where.sql}`, where.args);
  if (!found) return { ref: formatRef(r), found: false, note: `${e.label}을(를) 찾지 못했습니다.` };
  const row = found.row as Row;
  // 자료 저장소 규칙: model_allowed=false 자료는 AI 판단에 쓰지 않는다. 이 결과는 AX·외부 AI에게 가므로 없는 것으로 답한다.
  if (row.model_allowed === false) return { ref: formatRef(r), found: false, note: `${e.label}은(는) AI에게 보여 줄 수 없는 자료입니다.` };
  const links: { ref: string; about: string }[] = [];
  for (const l of e.links) {
    const [table, column] = l.via.split('.');
    const target = entity(l.to)!;
    if (table === e.table) {
      const v = row[column];
      if (v != null) links.push({ ref: l.to === 'stock' ? ref('stock', v, row.market) : ref(l.to, v), about: l.about });
    } else if (table === target.table) {
      const cond = e.kind === 'stock' ? `${column}=$1 AND market=$2` : `${column}::text=$1`;
      const { rows } = await db.query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE ${cond} ORDER BY 1 DESC LIMIT 10`,
        e.kind === 'stock' ? [r.id, r.market] : [r.id]);
      for (const x of rows) links.push({ ref: rowRef(target, x.row), about: l.about });
    }
  }
  if (e.kind !== 'event') {
    const subject = formatRef(r);
    const { rows } = await db.query('SELECT id::text FROM app_events WHERE subject=$1 ORDER BY at DESC LIMIT 5', [subject]);
    for (const x of rows) links.push({ ref: 'event:' + x.id, about: '관련 알림' });
  } else if (typeof row.subject === 'string' && parseRef(row.subject)) {
    links.push({ ref: row.subject, about: '알림의 대상' });
  }
  return { ref: rowRef(e, row), kind: e.kind, label: e.label, time: { column: e.time.column, meaning: e.time.meaning, value: row[e.time.column] ?? null },
    data: trimRow(row), links };
}

type Step = { at: string | null; step: string; ref: string; summary: string };

/** Resolves any point of the order path to the candidate(s) it belongs to, plus the signal and intent around them. */
async function resolveAnchor(r: Ref) {
  let candidate: string | null = null, signal: string | null = null, intent: string | null = null;
  if (r.kind === 'candidate' || r.kind === 'proposal') candidate = r.id;
  else if (r.kind === 'order') candidate = (await db.query('SELECT candidate_id FROM orders WHERE id=$1', [r.id])).rows[0]?.candidate_id ?? null;
  else if (r.kind === 'intent') {
    const { rows: [i] } = await db.query('SELECT id::text,signal_id::text,candidate_id FROM strategy_intents WHERE id=$1', [r.id]);
    if (i) { intent = i.id; signal = i.signal_id; candidate = i.candidate_id; }
    // 경로로 넘기기 전에 오너가 시그널을 직접 채택하면 후보(SIG-…)는 시그널에만 이어지고 intent.candidate_id는 비어 있다.
    if (!candidate && signal) candidate = (await db.query('SELECT id FROM candidates WHERE signal_id=$1 ORDER BY created_at LIMIT 1', [signal])).rows[0]?.id ?? null;
  } else if (r.kind === 'signal') {
    signal = r.id;
    candidate = (await db.query(
      `SELECT id FROM candidates WHERE signal_id=$1 UNION SELECT candidate_id FROM strategy_intents WHERE signal_id=$1 AND candidate_id IS NOT NULL LIMIT 1`, [r.id])).rows[0]?.id ?? null;
  } else throw new SemanticError('주문 경위는 signal, intent, candidate, proposal, order ref로만 볼 수 있습니다.');
  if (candidate && !signal) signal = (await db.query('SELECT signal_id::text FROM candidates WHERE id=$1', [candidate])).rows[0]?.signal_id ?? null;
  if (!intent) {
    const { rows: [i] } = await db.query(
      `SELECT id::text FROM strategy_intents WHERE ($1::text IS NOT NULL AND candidate_id=$1) OR ($2::bigint IS NOT NULL AND signal_id=$2) ORDER BY id LIMIT 1`, [candidate, signal]);
    intent = i?.id ?? null;
  }
  return { candidate, signal, intent };
}

/** The whole path of one order decision in time order: signal → strategy → intent → candidate → proposal/approval → order → journal → outcome, with alerts. */
export async function orderLineage(raw: unknown) {
  const r = parseRef(raw);
  if (!r) throw badRef(raw);
  const a = await resolveAnchor(r);
  const steps: Step[] = [];
  let strategy: Row | null = null, status = '';
  let sig: Row | undefined, cand: Row | undefined, ord: Row | undefined, prop: Row | undefined;
  if (a.signal) {
    sig = (await db.query(`SELECT id::text,strategy_id::text AS "strategyId",version,market,symbol,name,side,bar_day::text AS "barDay",reference_price::float8 AS "referencePrice",
      reason,status,created_at AS "createdAt" FROM signals WHERE id=$1`, [a.signal])).rows[0];
    if (sig) {
      steps.push({ at: iso(sig.createdAt), step: '시그널', ref: 'signal:' + sig.id,
        summary: `${sig.name} ${sig.side === 'buy' ? '매수' : '매도'} 시그널 (${sig.barDay} 종가 기준, 기준가 ${sig.referencePrice}) · ${sig.reason}`.slice(0, 300) });
      const { rows: [d] } = await db.query('SELECT decision,reason_code AS "reasonCode",note,decided_at AS "decidedAt" FROM signal_decisions WHERE signal_id=$1', [sig.id]);
      if (d) steps.push({ at: iso(d.decidedAt), step: d.decision === 'adopt' ? '시그널 채택' : '시그널 거절', ref: 'signal:' + sig.id, summary: d.note || (d.reasonCode ?? '') });
    }
  }
  if (a.intent) {
    const { rows: [i] } = await db.query(`SELECT id::text,mode,status,note,weight_pct::float8 AS "weightPct",created_at AS "createdAt",routed_at AS "routedAt" FROM strategy_intents WHERE id=$1`, [a.intent]);
    if (i) {
      steps.push({ at: iso(i.createdAt), step: '매매 의도', ref: 'intent:' + i.id,
        summary: `${i.mode === 'auto' ? '자동 실행' : '알림'} 전략의 의도 · 상태 ${i.status}${i.weightPct != null ? ' · 예산 비중 ' + i.weightPct + '%' : ''}${i.note ? ' · ' + i.note : ''}` });
      if (i.routedAt) {
        // 라우터는 보류할 때도 routed_at을 남긴다. 보류는 넘김이 아니다.
        if (i.status === 'held') steps.push({ at: iso(i.routedAt), step: '주문 경로에서 보류', ref: 'intent:' + i.id, summary: i.note || '예산·보유 한도 등으로 후보를 만들지 않았습니다.' });
        else steps.push({ at: iso(i.routedAt), step: '주문 경로로 넘김', ref: 'intent:' + i.id, summary: i.status === 'proposed' ? '제안으로 넘겼습니다.' : '주문 후보로 넘겼습니다.' });
      }
    }
  }
  if (a.candidate) {
    cand = (await db.query(`SELECT id,market,symbol,name,side,quantity,price::float8,reason,origin,source,strategy_id::text AS "strategyId",strategy_version AS "strategyVersion",signal_id::text AS "signalId",
      ai_gate AS "aiGate",feedback_note AS "feedbackNote",trading_date::text AS "tradingDate",created_at AS "createdAt" FROM candidates WHERE id=$1`, [a.candidate])).rows[0];
    if (cand) {
      const label = cand.origin === 'owner_chat' ? 'AX 대화 지시' : cand.source === 'adopted' ? '채택 전략 후보' : cand.signalId || sig ? '시그널 채택 후보' : '장전 AI 판단';
      const extra = [cand.aiGate ? 'AI 게이트: ' + cand.aiGate : '', cand.feedbackNote ? '피드백: ' + cand.feedbackNote : ''].filter(Boolean).join(' · ');
      steps.push({ at: iso(cand.createdAt), step: label, ref: 'candidate:' + cand.id,
        summary: `${cand.name} ${cand.side === 'buy' ? '매수' : '매도'} ${cand.quantity}주 @${cand.price} (${cand.tradingDate}) · ${cand.reason}${extra ? ' · ' + extra : ''}`.slice(0, 400) });
      prop = (await db.query('SELECT code,reason,status,created_at AS "createdAt",decided_at AS "decidedAt" FROM order_proposals WHERE candidate_id=$1', [cand.id])).rows[0];
      if (prop) {
        steps.push({ at: iso(prop.createdAt), step: '제안(오너 확인 대기)', ref: 'proposal:' + cand.id, summary: `${prop.code}: ${prop.reason}` });
        if (prop.decidedAt) steps.push({ at: iso(prop.decidedAt), step: prop.status === 'accepted' ? '제안 수락' : '제안 넘김', ref: 'proposal:' + cand.id, summary: '' });
      }
      ord = (await db.query(`SELECT id,status,quantity,filled,price::float8,owner_approved_at AS "approvedAt",created_at AS "createdAt",updated_at AS "updatedAt" FROM orders WHERE candidate_id=$1`, [cand.id])).rows[0];
      // 주문이 있으면 주문에 남은 승인 시각을 쓴다(live_approvals는 실전 전환 때 비워진다). 주문 전이면 live_approvals를 본다.
      const approvedAt = ord ? ord.approvedAt
        : (await db.query('SELECT approved_at AS "approvedAt" FROM live_approvals WHERE candidate_id=$1', [cand.id])).rows[0]?.approvedAt;
      if (approvedAt) steps.push({ at: iso(approvedAt), step: '실전 승인', ref: 'candidate:' + cand.id, summary: '오너가 비밀번호로 승인했습니다.' });
      if (ord) {
        steps.push({ at: iso(ord.createdAt), step: '주문', ref: 'order:' + ord.id, summary: `${ord.quantity}주 @${ord.price} · 상태 ${ord.status} · 체결 ${ord.filled}주` });
        const { rows: js } = await db.query('SELECT id::text,event,detail,occurred_at AS "occurredAt" FROM journal WHERE order_id=$1 ORDER BY occurred_at LIMIT 20', [ord.id]);
        for (const j of js) steps.push({ at: iso(j.occurredAt), step: '일지: ' + j.event, ref: 'journal:' + j.id, summary: String(j.detail).slice(0, 200) });
      }
      const sid = cand.strategyId ?? sig?.strategyId;
      if (sid) strategy = (await db.query(`SELECT id::text,name,status FROM strategies WHERE id=$1`, [sid])).rows[0] ?? null;
    }
  } else if (sig?.strategyId) strategy = (await db.query(`SELECT id::text,name,status FROM strategies WHERE id=$1`, [sig.strategyId])).rows[0] ?? null;
  if (!sig && !cand) return { ref: formatRef(r), found: false, note: '이 ref로 이어진 주문 경위를 찾지 못했습니다.' };

  const subjects = [cand && 'candidate:' + cand.id, ord && 'order:' + ord.id, a.intent && 'intent:' + a.intent].filter(Boolean);
  const { rows: evs } = await db.query(`SELECT id::text,kind,title,at FROM app_events WHERE subject = ANY($1::text[]) ORDER BY at LIMIT 20`, [subjects]);
  for (const e of evs) steps.push({ at: iso(e.at), step: '알림: ' + e.kind, ref: 'event:' + e.id, summary: e.title });
  let outcomes: Row[] = [];
  if (sig) outcomes = (await db.query('SELECT horizon,day::text,return_pct::float8 AS "returnPct" FROM signal_outcomes WHERE signal_id=$1 ORDER BY horizon', [sig.id])).rows;
  steps.sort((x, y) => String(x.at ?? '').localeCompare(String(y.at ?? '')));

  if (ord) status = `주문 ${ord.status}(체결 ${ord.filled}/${ord.quantity}주)`;
  else if (prop) status = prop.status === 'pending' ? '오너 확인을 기다리는 제안' : `제안 ${prop.status}, 주문 없음`;
  else if (cand) status = '후보만 있고 주문은 없음';
  else status = `시그널 ${sig!.status}, 후보 없음`;
  return {
    ref: formatRef(r),
    status,
    strategy: strategy ? { ref: 'strategy:' + strategy.id, name: strategy.name, status: strategy.status } : null,
    stock: cand ? ref('stock', cand.symbol, cand.market) : sig ? ref('stock', sig.symbol, sig.market) : null,
    steps,
    outcomes: outcomes.map((o) => ({ horizonDays: o.horizon, day: o.day, returnPct: o.returnPct })),
    note: 'steps는 시각 순서다. 시그널이 없는 후보는 장전 AI 판단이나 AX 대화에서 바로 만든 것이다.',
  };
}

/** Everything the app holds about one stock, in one answer, with a one-line summary for screens. */
export async function symbol360(market: string, symbol: string) {
  if (!/^(KR|US)$/.test(market) || !symbolPattern.test(symbol)) throw new SemanticError('시장(KR|US)과 종목 코드가 필요합니다.');
  const one = async (sql: string) => (await db.query(sql, [market, symbol])).rows;
  const [inst] = await one('SELECT name,exchange FROM instruments WHERE market=$1 AND symbol=$2');
  const [quote] = await one('SELECT name,price::float8,currency,as_of AS "asOf",daily_change_pct::float8 AS "dailyChangePct" FROM quotes WHERE market=$1 AND symbol=$2 ORDER BY as_of DESC LIMIT 1');
  const [holding] = await one(`SELECT h AS holding, v.as_of AS "asOf" FROM (SELECT holdings,as_of FROM valuations ORDER BY as_of DESC LIMIT 1) v,
    jsonb_array_elements(v.holdings) h WHERE h->>'market'=$1 AND h->>'symbol'=$2`);
  const [watch] = await one('SELECT note,added_at AS "addedAt" FROM watchlist WHERE market=$1 AND symbol=$2');
  const closes = await one('SELECT day::text,close::float8 FROM daily_prices WHERE market=$1 AND symbol=$2 ORDER BY day DESC LIMIT 21');
  const signals = await one(`SELECT 'signal:'||id AS ref,side,status,bar_day::text AS "barDay",strategy_id::text AS "strategyId" FROM signals
    WHERE market=$1 AND symbol=$2 AND created_at > now()-interval '30 days' ORDER BY created_at DESC LIMIT 5`);
  const intents = await one(`SELECT 'intent:'||id AS ref,mode,status,strategy_id::text AS "strategyId" FROM strategy_intents
    WHERE market=$1 AND symbol=$2 AND status IN ('new','routed','proposed','held') ORDER BY created_at DESC LIMIT 5`);
  const orders = await one(`SELECT 'order:'||id AS ref,side,quantity,filled,status,created_at AS "createdAt" FROM orders WHERE market=$1 AND symbol=$2 ORDER BY created_at DESC LIMIT 5`);
  const candidates = await one(`SELECT 'candidate:'||c.id AS ref,c.side,c.quantity,c.trading_date::text AS "tradingDate",left(c.reason,160) AS reason
    FROM candidates c WHERE c.market=$1 AND c.symbol=$2 AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.candidate_id=c.id) ORDER BY c.created_at DESC LIMIT 5`);
  const disclosures = await one(`SELECT 'disclosure:'||receipt_no AS ref,report_name AS title,received_date::text AS day,severity FROM disclosures
    WHERE market=$1 AND symbol=$2 ORDER BY received_date DESC LIMIT 5`);
  const events = (await db.query(`SELECT 'event:'||id AS ref,kind,title,at FROM app_events WHERE subject=$1 ORDER BY at DESC LIMIT 5`, [ref('stock', symbol, market)])).rows;
  // 요약 깃발은 표시용 5줄이 아니라 전체 기록과 주문 관문이 쓰는 공시 위험 규칙(src/dart.ts)으로 정한다.
  const [{ open: hasOpen }] = await one(`SELECT EXISTS (SELECT 1 FROM orders WHERE market=$1 AND symbol=$2 AND status IN ('open','partial','uncertain')) AS open`);
  const risk = market === 'KR'
    ? (await riskFlags(db, [symbol], new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date()))).get(symbol) ?? []
    : [];
  const change20 = closes.length >= 2 ? Math.round((closes[0].close / closes[closes.length - 1].close - 1) * 1000) / 10 : null;
  const h = holding?.holding;
  const parts = [
    h ? `보유 ${h.quantity}주${h.weightPct != null ? `(${h.weightPct}%)` : ''}` : '보유 없음',
    watch ? '관심 종목' : '',
    signals.length ? `최근 30일 시그널 ${signals.length}건` : '',
    intents.length ? `진행 중 의도 ${intents.length}건` : '',
    hasOpen ? '미체결 주문 있음' : '',
    risk.length ? '자동매매 제외: ' + [...new Set(risk.map((f) => f.label))].join(', ') : '',
    change20 != null ? `${closes.length - 1}거래일 ${change20 > 0 ? '+' : ''}${change20}%` : '',
  ].filter(Boolean);
  return {
    ref: ref('stock', symbol, market),
    name: inst?.name ?? quote?.name ?? symbol,
    summary: parts.join(' · '),
    quote: quote ?? null,
    holding: h ? { ...h, asOf: iso(holding.asOf) } : null,
    watchlist: watch ?? null,
    closes: closes.slice(0, 5),
    signals, intents, candidates, orders, disclosures, events,
    autoBuyBlocked: risk.map((f) => ({ label: f.label, date: f.date, title: f.title })),
  };
}

/** One strategy in one answer: rules version, backtest grade, budget, scorecard, signals, intents, orders and signal outcomes. */
export async function strategy360(id: string) {
  if (!/^\d{1,18}$/.test(id)) throw new SemanticError('전략 id(숫자)가 필요합니다.');
  const q = async (sql: string) => (await db.query(sql, [id])).rows;
  const [s] = await q(`SELECT id::text,name,market,status,source,paused_reason AS "pausedReason",signal_symbols AS "signalSymbols",created_at AS "createdAt" FROM strategies WHERE id=$1`);
  if (!s) return { ref: 'strategy:' + id, found: false, note: '전략을 찾지 못했습니다.' };
  const [version] = await q('SELECT version,left(prompt,400) AS prompt,rules FROM strategy_versions WHERE strategy_id=$1 ORDER BY version DESC LIMIT 1');
  const [backtest] = await q(`SELECT id::text,version,symbol,grade,score::float8,created_at AS "createdAt" FROM backtest_runs WHERE strategy_id=$1 ORDER BY created_at DESC LIMIT 1`);
  const [allocation] = await q(`SELECT mode,budget_pct::float8 AS "budgetPct",max_positions AS "maxPositions",adopted_at AS "adoptedAt" FROM strategy_allocations WHERE strategy_id=$1`);
  const [scorecard] = await q(`SELECT version,day::text,status,data FROM strategy_scorecards WHERE strategy_id=$1 ORDER BY day DESC LIMIT 1`);
  const [review] = await q(`SELECT week,outcome,reviewed_at AS "reviewedAt" FROM strategy_reviews WHERE strategy_id=$1 ORDER BY reviewed_at DESC LIMIT 1`);
  const signals = await q(`SELECT status,count(*)::int AS n FROM signals WHERE strategy_id=$1 AND created_at > now()-interval '30 days' GROUP BY status ORDER BY status`);
  const intents = await q(`SELECT status,count(*)::int AS n FROM strategy_intents WHERE strategy_id=$1 AND created_at > now()-interval '30 days' GROUP BY status ORDER BY status`);
  const orders = await q(`SELECT o.status,count(*)::int AS n FROM orders o JOIN candidates c ON c.id=o.candidate_id
    WHERE (c.strategy_id=$1 OR c.signal_id IN (SELECT id FROM signals WHERE strategy_id=$1)) GROUP BY o.status ORDER BY o.status`);
  const outcomes = await q(`SELECT o.horizon,count(*)::int AS n,round(avg(o.return_pct),2)::float8 AS "avgReturnPct",
    round(100.0*avg((o.return_pct>0)::int),1)::float8 AS "winPct" FROM signal_outcomes o JOIN signals g ON g.id=o.signal_id WHERE g.strategy_id=$1 GROUP BY o.horizon ORDER BY o.horizon`);
  const recentSignals = await q(`SELECT 'signal:'||id AS ref,symbol,name,side,status,bar_day::text AS "barDay" FROM signals WHERE strategy_id=$1 ORDER BY created_at DESC LIMIT 5`);
  const events = (await db.query(`SELECT 'event:'||id AS ref,kind,title,at FROM app_events WHERE subject=$1 ORDER BY at DESC LIMIT 5`, ['strategy:' + id])).rows;
  return {
    ref: 'strategy:' + id, ...s,
    version: version ?? null, backtest: backtest ?? null, allocation: allocation ?? null,
    scorecard: scorecard ?? null, review: review ?? null,
    last30d: { signals, intents }, orders, outcomes, recentSignals, events,
    note: 'outcomes는 이 전략 시그널의 1·5·20거래일 뒤 수익률(%) 평균과 오른 비율이다. 실제 체결 손익과는 다르다.',
  };
}

/** What the app knew at the moment a decision was made (and only that), next to what it learned later. */
export async function decisionReplay(raw: unknown, strict = false) {
  const r = parseRef(raw);
  if (!r || !['candidate', 'signal', 'order', 'proposal'].includes(r.kind)) throw new SemanticError('판단 재현은 candidate, signal, order, proposal ref로 볼 수 있습니다.');
  if (strict) return replayAtDecision(r, db);
  let d: Row | undefined;
  if (r.kind === 'signal') {
    d = (await db.query(`SELECT 'signal:'||id AS ref,market,symbol,name,side,reason,created_at AS at,strategy_id::text AS "strategyId",id::text AS "signalId",
      version AS "strategyVersion",bar_day::text AS "barDay" FROM signals WHERE id=$1`, [r.id])).rows[0];
  } else {
    const cid = r.kind === 'order' ? (await db.query('SELECT candidate_id FROM orders WHERE id=$1', [r.id])).rows[0]?.candidate_id : r.id;
    // 채택 전략 후보는 strategy_version을 비워 두므로 이어진 시그널·의도에서 전략 버전을 찾는다.
    d = (await db.query(`SELECT 'candidate:'||c.id AS ref,c.market,c.symbol,c.name,c.side,c.reason,c.created_at AS at,c.strategy_id::text AS "strategyId",c.signal_id::text AS "signalId",
      COALESCE(c.strategy_version,(SELECT g.version FROM signals g WHERE g.id=c.signal_id),(SELECT i.version FROM strategy_intents i WHERE i.candidate_id=c.id LIMIT 1)) AS "strategyVersion",
      (SELECT g.bar_day::text FROM signals g WHERE g.id=c.signal_id) AS "barDay",ai_gate AS "aiGate",feedback_note AS "feedbackNote",evidence,quantity,price::float8 FROM candidates c WHERE c.id=$1`, [cid ?? ''])).rows[0];
  }
  if (!d) return { ref: formatRef(r), found: false, note: '판단을 찾지 못했습니다.' };
  const at = d.at as Date, args = [d.market, d.symbol, at];
  const before = async (sql: string, a: unknown[] = args) => (await db.query(sql, a)).rows;
  // 일봉 경계: 시그널과 시그널에서 나온 후보는 그 시그널이 본 종가 봉(bar_day)까지 알고 있었다. 장전 후보·대화 주문은 판단한 날 전날 봉까지다.
  const lastKnownDay: string = d.barDay
    ?? (await db.query(`SELECT (($1::timestamptz AT TIME ZONE 'Asia/Seoul')::date - 1)::text AS day`, [at])).rows[0].day;
  const closes = await before(`SELECT day::text,close::float8 FROM daily_prices WHERE market=$1 AND symbol=$2 AND day <= $3::date ORDER BY day DESC LIMIT 5`, [d.market, d.symbol, lastKnownDay]);
  const disclosures = await before(`SELECT 'disclosure:'||receipt_no AS ref,report_name AS title,received_date::text AS day,severity FROM disclosures
    WHERE market=$1 AND symbol=$2 AND received_date <= ($3::timestamptz AT TIME ZONE 'Asia/Seoul')::date AND fetched_at <= $3 ORDER BY received_date DESC LIMIT 5`);
  // 뉴스: 그 시장 뉴스와 공통(WORLD) 뉴스. 기사 시각과 앱이 받은 시각이 모두 판단 전이어야 한다.
  const news = await before(`SELECT 'news:'||id AS ref,title,as_of AS "asOf" FROM research r WHERE market IN ($1,'WORLD') AND ${allowedNews} AND as_of <= $2 AND received_at <= $2 AND (source_updated_at IS NULL OR source_updated_at<=$2)
    ORDER BY as_of DESC LIMIT 5`, [d.market, at]);
  const reports = await before(`SELECT 'report:'||id AS ref,title,as_of AS "asOf" FROM reports WHERE as_of <= $1 ORDER BY as_of DESC LIMIT 3`, [at]);
  const events = await before(`SELECT 'event:'||id AS ref,kind,title,at FROM app_events WHERE subject=$1 AND at <= $2 ORDER BY at DESC LIMIT 5`, [ref('stock', d.symbol, d.market), at]);
  // 성적표는 같은 날 다시 계산되면 덮어써진다. 판단 전에 계산된 것만 쓰고, 그 뒤에 덮어써졌으면 없다고 답한다.
  // 그 판단의 전략 버전을 모르면 다른 버전 성적표를 대신 쓰지 않고 비워 둔다.
  const scorecard = d.strategyId && d.strategyVersion != null ? (await before(`SELECT day::text,version,status FROM strategy_scorecards WHERE strategy_id=$1 AND version=$3
    AND computed_at <= $2 ORDER BY day DESC LIMIT 1`, [d.strategyId, at, d.strategyVersion]))[0] ?? null : null;
  const after = await before(`SELECT day::text,close::float8 FROM daily_prices WHERE market=$1 AND symbol=$2 AND day > $3::date ORDER BY day LIMIT 5`, [d.market, d.symbol, lastKnownDay]);
  const outcomes = d.signalId ? await before('SELECT horizon,return_pct::float8 AS "returnPct" FROM signal_outcomes WHERE signal_id=$1 ORDER BY horizon', [d.signalId]) : [];
  const order = d.ref.startsWith('candidate:') ? (await db.query(`SELECT 'order:'||id AS ref,status,filled,quantity FROM orders WHERE candidate_id=$1`, [d.ref.slice(10)])).rows[0] ?? null : null;
  const { at: _at, barDay: _bar, ...decision } = d;
  return {
    decision: { ...decision, at: iso(at), stock: ref('stock', d.symbol, d.market) },
    knownThen: { closes, disclosures, news, reports, events, scorecard },
    learnedLater: { closes: after, outcomes, order },
    note: 'knownThen은 판단 시각 이전에 앱이 알 수 있었던 자료만이다. learnedLater는 판단 뒤에 생긴 자료이므로 그때 판단의 근거로 쓰면 안 된다.',
  };
}

/** The entity catalog: all entities, or one with its fields. */
export function schemaDescribe(kind?: string) {
  if (kind) {
    const e = entity(kind);
    if (!e) throw new SemanticError('없는 종류입니다: ' + kind + ' (가능: ' + entities.map((x) => x.kind).join(', ') + ')');
    return e;
  }
  return {
    entities: entities.map((e) => ({ kind: e.kind, label: e.label, table: e.table, about: e.about, time: e.time,
      links: e.links.map((l) => ({ to: l.to, about: l.about })), tools: e.tools })),
    refFormat: '종류:id (종목은 stock:시장:코드). 결과의 ref를 entity_get, order_lineage, decision_replay에 그대로 넘기면 된다.',
    units: 'KR 가격·금액은 원, US는 달러. 비중·수익률은 %. 시각은 ISO 8601(UTC), 날짜(day, trading_date)는 그 시장의 거래일.',
  };
}

