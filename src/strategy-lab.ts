// 전략 보관함: rule strategies with immutable versions, and stored backtest result cards.
import type { PoolClient } from 'pg';
import { backtest, defaultCosts, metrics, simulate, validateRules, type Bar, type Costs, type Rules } from './backtest.ts';

type Client = Pick<PoolClient, 'query'>;
export class LabError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
import { isLowGrade, nextStep } from './strategy-next.ts';
const statuses = ['draft', 'verified', 'signal', 'paused', 'archived'];

function checkRules(rules: unknown, market: 'KR' | 'US') {
  const { rules: ok, problems } = validateRules(rules);
  if (!ok) throw new LabError('규칙을 확인하세요: ' + problems.slice(0, 5).join(' · '));
  if (ok.market !== market) throw new LabError('규칙의 시장과 전략의 시장이 다릅니다.');
  return ok;
}
const text = (v: unknown, max: number, label: string) => {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || v.length > max) throw new LabError(label + '은(는) ' + max + '자 이하 문자열이어야 합니다.');
  return v.trim();
};

export async function createStrategy(c: Client, input: { name?: unknown; market?: unknown; prompt?: unknown; rules?: unknown; source?: unknown }) {
  const market = input.market === 'US' ? 'US' : input.market === 'KR' ? 'KR' : null;
  if (!market) throw new LabError('시장은 KR 또는 US여야 합니다.');
  const name = text(input.name, 80, '이름');
  if (!name) throw new LabError('전략 이름이 필요합니다.');
  const rules = checkRules(input.rules, market);
  const source = input.source === 'ai' || input.source === 'derived' ? input.source : 'owner';
  const { rows: [s] } = await c.query<{ id: string }>('INSERT INTO strategies(name,market,source) VALUES($1,$2,$3) RETURNING id::text', [name, market, source]);
  await c.query('INSERT INTO strategy_versions(strategy_id,version,prompt,rules) VALUES($1,1,$2,$3)', [s.id, text(input.prompt, 4000, '설명') ?? '', JSON.stringify(rules)]);
  return readStrategy(c, s.id);
}

/** Rule or prompt changes make a new version; name, status and pin change in place. */
export async function updateStrategy(c: Client, id: string, input: { name?: unknown; prompt?: unknown; rules?: unknown; status?: unknown; pinned?: unknown; expectedVersion?: unknown; signalSymbols?: unknown; confirmLowGrade?: unknown }) {
  const current = await readStrategy(c, id);
  const name = text(input.name, 80, '이름');
  if (input.status !== undefined && !statuses.includes(input.status as string)) throw new LabError('상태 값이 올바르지 않습니다.');
  if (input.pinned !== undefined && typeof input.pinned !== 'boolean') throw new LabError('고정 여부가 올바르지 않습니다.');
  const symbols = input.signalSymbols;
  if (symbols !== undefined && !(Array.isArray(symbols) && symbols.length <= 30 && symbols.every((x) => typeof x === 'string' && /^[0-9A-Z.]{1,12}$/.test(x))))
    throw new LabError('시그널 종목은 종목 코드 30개 이하로 입력하세요.');
  if (input.status === 'signal' && !(symbols as string[] | undefined)?.length && !current.signalSymbols.length && !current.runs.length)
    throw new LabError('시그널로 켜려면 종목을 정하거나 먼저 백테스트를 실행하세요.');
  const changing = input.rules !== undefined || input.prompt !== undefined;
  if (changing && input.expectedVersion !== current.version) throw new LabError('다른 곳에서 전략이 바뀌었습니다. 새로 불러온 뒤 다시 저장하세요.', 409);
  const rules = input.rules !== undefined ? checkRules(input.rules, current.market) : current.rules;
  // Grade-consistent switch: a D·E·F latest result turns on only when the owner confirmed it on screen (정기 매수, as saved now, is exempt).
  if (input.status === 'signal' && current.status !== 'signal' && !rules.schedule && isLowGrade(current.runs[0]?.grade) && input.confirmLowGrade !== true)
    throw new LabError('최근 백테스트 신뢰도가 ' + current.runs[0].grade + '입니다. 그래도 켜려면 화면에서 위험을 확인하세요.', 409);
  let version = current.version;
  if (changing) {
    const prompt = text(input.prompt, 4000, '설명') ?? current.prompt;
    version = current.version + 1;
    await c.query('INSERT INTO strategy_versions(strategy_id,version,prompt,rules) VALUES($1,$2,$3,$4)', [id, version, prompt, JSON.stringify(rules)]);
  }
  // Switching on again (or anything else than paused) clears the server's automatic pause note.
  await c.query(`UPDATE strategies SET name=coalesce($2,name), status=coalesce($3,status), pinned=coalesce($4,pinned),
    signal_symbols=coalesce($5,signal_symbols), paused_reason=CASE WHEN $3::text IS NULL THEN paused_reason END, updated_at=now() WHERE id=$1`,
    [id, name || null, input.status ?? null, input.pinned ?? null, symbols === undefined ? null : [...new Set(symbols as string[])]]);
  return readStrategy(c, id);
}

export async function readStrategy(c: Client, id: string) {
  if (!/^\d{1,18}$/.test(id)) throw new LabError('전략을 찾을 수 없습니다.', 404);
  const { rows: [s] } = await c.query<{ id: string; name: string; market: 'KR' | 'US'; source: string; status: string; pinned: boolean; signal_symbols: string[]; paused_reason: string | null; created_at: Date; updated_at: Date }>(
    'SELECT id::text,name,market,source,status,pinned,signal_symbols,paused_reason,created_at,updated_at FROM strategies WHERE id=$1', [id]);
  if (!s) throw new LabError('전략을 찾을 수 없습니다.', 404);
  const { rows: versions } = await c.query<{ version: number; prompt: string; rules: Rules; created_at: Date }>(
    'SELECT version,prompt,rules,created_at FROM strategy_versions WHERE strategy_id=$1 ORDER BY version DESC', [id]);
  const { rows: runs } = await c.query(
    `SELECT id::text,version,symbol,from_day::text AS "from",to_day::text AS "to",grade,score,summary,created_at AS "createdAt"
     FROM backtest_runs WHERE strategy_id=$1 ORDER BY created_at DESC LIMIT 30`, [id]);
  const latest = versions[0];
  const { rows: [allocation] } = await c.query(
    `SELECT mode,budget_pct::float8 AS "budgetPct",max_positions AS "maxPositions",adopted_at AS "adoptedAt" FROM strategy_allocations WHERE strategy_id=$1`, [id]);
  return { allocation: allocation ?? null, id: s.id, name: s.name, market: s.market, source: s.source, status: s.status, pinned: s.pinned, signalSymbols: s.signal_symbols, pausedReason: s.paused_reason, createdAt: s.created_at, updatedAt: s.updated_at,
    version: latest.version, prompt: latest.prompt, rules: latest.rules,
    versions: versions.map((v) => ({ version: v.version, createdAt: v.created_at })), runs };
}

/** 보관함 cards: latest version and the newest run of each strategy. */
export async function listStrategies(c: Client) {
  const { rows } = await c.query(
    `SELECT s.id::text,s.name,s.market,s.source,s.status,s.pinned,s.signal_symbols AS "signalSymbols",s.paused_reason AS "pausedReason",s.updated_at AS "updatedAt",v.version,v.rules,
       r.id::text AS "runId",r.symbol,r.grade,r.score,r.summary,r.created_at AS "testedAt",k.status AS "scoreStatus",
       (SELECT count(*)::int FROM strategy_proposals p WHERE p.strategy_id=s.id AND p.status='pending') AS "pendingProposals",
       rc.status AS "recommendStatus",rc.basket_label AS "basketLabel",rc.demote_reason AS "demoteReason",
       rc.result->'validate'->>'returnPct' AS "validatePct",rc.result->'hold'->'validate'->>'returnPct' AS "validateHoldPct",(rc.result->>'trades')::int AS "recommendTrades",
       r.result->'grade'->'checks' AS "checks",(r.result->'metrics'->>'trades')::int AS "trades",
       CASE WHEN al.strategy_id IS NOT NULL THEN jsonb_build_object('mode',al.mode,'budgetPct',al.budget_pct,'maxPositions',al.max_positions) END AS "allocation"
     FROM strategies s
     LEFT JOIN recommended_strategies rc ON rc.strategy_id=s.id
     LEFT JOIN strategy_allocations al ON al.strategy_id=s.id
     CROSS JOIN LATERAL (SELECT version,rules FROM strategy_versions WHERE strategy_id=s.id ORDER BY version DESC LIMIT 1) v
     LEFT JOIN LATERAL (SELECT * FROM backtest_runs WHERE strategy_id=s.id ORDER BY created_at DESC LIMIT 1) r ON true
     LEFT JOIN LATERAL (SELECT status FROM strategy_scorecards WHERE strategy_id=s.id AND version=v.version ORDER BY day DESC LIMIT 1) k ON true
     ORDER BY s.pinned DESC, s.updated_at DESC LIMIT 200`);
  // 추천 = promoted by the recommendation engine (even after demotion); 내 전략 = everything the owner made.
  return rows.map((row) => {
    const { checks, trades, recommendStatus, basketLabel, demoteReason, validatePct, validateHoldPct, recommendTrades, ...s } = row;
    const split = (checks as { label: string; state: 'pass' | 'warn' | 'fail' }[] | null)?.find((x) => x.label === '학습·검증 구간')?.state ?? null;
    const num = (v: string | null) => (v == null ? null : Number(v));
    const recommend = recommendStatus ? { status: recommendStatus, basket: basketLabel, demoteReason, validatePct: num(validatePct), holdPct: num(validateHoldPct), trades: recommendTrades } : null;
    return { ...s, kind: recommend ? 'recommended' : 'mine', recommend,
      next: nextStep({ status: s.status, grade: s.grade, trades, split, scoreStatus: s.scoreStatus, recommend, adopted: s.allocation }) };
  });
}

export async function loadBars(c: Client, market: 'KR' | 'US', symbol: string, years: number): Promise<Bar[]> {
  const { rows } = await c.query<{ day: string; open: number | null; high: number | null; low: number | null; close: number; volume: number | null }>(
    `SELECT day::text,open::float8,high::float8,low::float8,close::float8,volume::float8 FROM daily_prices
     WHERE market=$1 AND symbol=$2 AND ($3::int=0 OR day >= current_date - ($3::int * 365))
     ORDER BY day`, [market, symbol, years]);
  // Older rows hold only the close; they stand in for open/high/low so the series stays continuous.
  return rows.map((r) => ({ day: r.day, open: r.open ?? r.close, high: Math.max(r.high ?? r.close, r.close), low: Math.min(r.low ?? r.close, r.close), close: r.close, volume: r.volume }));
}

/** The same rules on the largest instruments of the market, to see whether the edge is more than one symbol's luck. */
async function others(c: Client, market: 'KR' | 'US', rules: Rules, skip: string, years: number, costs: Costs) {
  const { rows } = await c.query<{ symbol: string; name: string }>(
    `SELECT i.symbol,i.name FROM instruments i LEFT JOIN instrument_meta m ON m.market=i.market AND m.symbol=i.symbol
     WHERE i.market=$1 AND i.active AND i.symbol<>$2
       AND (SELECT count(*) FROM daily_prices p WHERE p.market=i.market AND p.symbol=i.symbol) >= 120
     ORDER BY m.market_cap_krw DESC NULLS LAST, i.symbol LIMIT 30`, [market, skip]);
  const out = [];
  for (const r of rows) {
    const bars = await loadBars(c, market, r.symbol, years);
    const m = metrics(simulate(bars, rules, costs));
    out.push({ symbol: r.symbol, name: r.name, totalReturnPct: m.totalReturnPct, buyHoldPct: m.buyHoldPct, trades: m.trades, maxDrawdownPct: m.maxDrawdownPct });
  }
  return out.sort((a, b) => b.totalReturnPct - a.totalReturnPct);
}

export async function runBacktest(c: Client, input: { strategyId?: unknown; version?: unknown; symbol?: unknown; years?: unknown; testShare?: unknown; costs?: unknown }) {
  const s = await readStrategy(c, String(input.strategyId ?? ''));
  const version = input.version === undefined ? s.version : Number(input.version);
  const row = (await c.query<{ rules: Rules }>('SELECT rules FROM strategy_versions WHERE strategy_id=$1 AND version=$2', [s.id, version])).rows[0];
  if (!row) throw new LabError('전략 버전을 찾을 수 없습니다.', 404);
  const symbol = typeof input.symbol === 'string' && /^[0-9A-Z.]{1,12}$/.test(input.symbol) ? input.symbol : null;
  if (!symbol) throw new LabError('종목 코드가 필요합니다.');
  const years = [1, 3, 5, 0].includes(Number(input.years)) ? Number(input.years) : 3;
  const testShare = Number(input.testShare ?? 0.4);
  if (!(testShare >= 0.1 && testShare <= 0.6)) throw new LabError('검증 구간 비율은 10~60%여야 합니다.');
  const costs = { ...defaultCosts[s.market], ...pickCosts(input.costs) };
  const bars = await loadBars(c, s.market, symbol, years);
  if (bars.length < 60) throw new LabError('이 종목의 저장된 일봉이 ' + bars.length + '개라 백테스트에 부족합니다(60개 이상).', 422);
  const card = backtest(bars, row.rules, { costs, testShare });
  const name = (await c.query<{ name: string }>('SELECT name FROM instruments WHERE market=$1 AND symbol=$2', [s.market, symbol])).rows[0]?.name ?? symbol;
  const result = { ...card, symbol, name, market: s.market, rules: row.rules, version, others: await others(c, s.market, row.rules, symbol, years, costs) };
  const summary = { ...card.metrics, testShare, name };
  const { rows: [saved] } = await c.query<{ id: string; created_at: Date }>(
    `INSERT INTO backtest_runs(strategy_id,version,symbol,from_day,to_day,test_share,costs,grade,score,summary,result)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id::text,created_at`,
    [s.id, version, symbol, card.from, card.to, testShare, JSON.stringify(costs), card.grade.letter, card.grade.score, JSON.stringify(summary), JSON.stringify(result)]);
  if (s.status === 'draft') await c.query(`UPDATE strategies SET status='verified',updated_at=now() WHERE id=$1`, [s.id]);
  return { id: saved.id, strategyId: s.id, strategyName: s.name, createdAt: saved.created_at, ...result };
}
function pickCosts(v: unknown): Partial<Costs> {
  if (!v || typeof v !== 'object') return {};
  const out: Partial<Costs> = {};
  for (const k of ['buyPct', 'sellPct', 'sellTaxPct', 'slippagePct'] as const) {
    const x = (v as Record<string, unknown>)[k];
    if (x === undefined) continue;
    if (typeof x !== 'number' || !(x >= 0 && x <= 5)) throw new LabError('비용 가정은 0~5% 사이여야 합니다.');
    out[k] = x;
  }
  return out;
}

export async function readRun(c: Client, id: string) {
  if (!/^\d{1,18}$/.test(id)) throw new LabError('백테스트 결과를 찾을 수 없습니다.', 404);
  const { rows: [r] } = await c.query(
    `SELECT r.id::text,r.strategy_id::text AS "strategyId",s.name AS "strategyName",r.created_at AS "createdAt",r.result,
       r.ai_commentary AS "aiCommentary",r.ai_commentary_at AS "aiCommentaryAt"
     FROM backtest_runs r JOIN strategies s ON s.id=r.strategy_id WHERE r.id=$1`, [id]);
  if (!r) throw new LabError('백테스트 결과를 찾을 수 없습니다.', 404);
  const aiCommentary = r.aiCommentary ? { ...r.aiCommentary, createdAt: r.aiCommentaryAt } : null;
  return { id: r.id, strategyId: r.strategyId, strategyName: r.strategyName, createdAt: r.createdAt, ...r.result, aiCommentary };
}
