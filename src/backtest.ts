// Backtest engine: rule JSON → signals on daily bars → simulated fills with costs → metrics, grade and Monte Carlo.
// Every number shown on a result card comes from here; the language model only turns words into rules and explains results.
// The same evaluate() is meant to drive live signals later, so a backtest and a live signal never compute differently.

export type Bar = { day: string; open: number; high: number; low: number; close: number; volume: number | null };
export type Operand =
  | { value: number }
  | { ind: 'close' | 'open' | 'high' | 'low' | 'volume' }
  | { ind: 'sma' | 'ema' | 'rsi' | 'atr' | 'volumeRatio' | 'highest' | 'lowest'; period: number }
  | { ind: 'macd' | 'macdSignal' | 'macdHist'; fast?: number; slow?: number; signal?: number }
  | { ind: 'bbUpper' | 'bbLower'; period?: number; k?: number };
export type Condition = { left: Operand; op: '>' | '<' | '>=' | '<=' | 'crossAbove' | 'crossBelow'; right: Operand };
export type Rules = {
  version: 1;
  market: 'KR' | 'US';
  entry: { all?: Condition[]; any?: Condition[] };
  exit: { all?: Condition[]; any?: Condition[] };
  stopLossPct?: number | null;
  takeProfitPct?: number | null;
  maxHoldDays?: number | null;
  /** Share of equity put into one entry, in percent. */
  positionPct?: number;
  /**
   * 정기 매수: buy a fixed number of shares (or a fixed amount) at the open of every scheduled session, adding to what is held.
   * Entry conditions, when there are any, filter the scheduled days. Without exit rules the position is kept (accumulated).
   */
  schedule?: Schedule | null;
};
export type Schedule = { every: 'day' | 'week' | 'month'; shares?: number | null; amount?: number | null };
export const scheduleNames: Record<Schedule['every'], string> = { day: '매 거래일', week: '매주 첫 거래일', month: '매월 첫 거래일' };
/** "매 거래일 개장 때 1주" — the owner-facing sentence for a schedule. */
export function scheduleText(s: Schedule, market: 'KR' | 'US') {
  const size = s.shares != null ? s.shares + '주' : (s.amount ?? 0).toLocaleString('ko-KR') + (market === 'KR' ? '원어치' : ' USD어치');
  return scheduleNames[s.every] + ' 개장 때 ' + size;
}
const mondayOf = (day: string) => { const t = Date.parse(day + 'T00:00:00Z'); return new Date(t - ((new Date(t).getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10); };
/** Whether `day` is a scheduled session, given the session before it (null when unknown: the first one counts). */
export function scheduledDay(every: Schedule['every'], previous: string | null, day: string) {
  if (every === 'day' || !previous) return true;
  return every === 'week' ? mondayOf(previous) !== mondayOf(day) : previous.slice(0, 7) !== day.slice(0, 7);
}
/** Shares one scheduled buy takes at `price`. */
export const scheduleQuantity = (s: Schedule, price: number) => (s.shares != null ? s.shares : Math.floor((s.amount ?? 0) / price));
export type Costs = { buyPct: number; sellPct: number; sellTaxPct: number; slippagePct: number };
/** 2026 defaults: KR sell tax 0.20% (KOSPI 0.05% + 농특세 0.15%, KOSDAQ 0.20%), online commission about 0.015%. */
export const defaultCosts: Record<'KR' | 'US', Costs> = {
  KR: { buyPct: 0.015, sellPct: 0.015, sellTaxPct: 0.2, slippagePct: 0.05 },
  US: { buyPct: 0.25, sellPct: 0.25, sellTaxPct: 0, slippagePct: 0.05 },
};
export const initialCapital = { KR: 100_000_000, US: 100_000 } as const;

const indicatorNames = ['close', 'open', 'high', 'low', 'volume', 'sma', 'ema', 'rsi', 'atr', 'volumeRatio', 'highest', 'lowest', 'macd', 'macdSignal', 'macdHist', 'bbUpper', 'bbLower'];
const ops = ['>', '<', '>=', '<=', 'crossAbove', 'crossBelow'];

/** Checks rule JSON from a person or a model; returns readable problems instead of throwing. */
export function validateRules(input: unknown): { rules: Rules | null; problems: string[] } {
  const problems: string[] = [];
  const r = input as Rules;
  if (!r || typeof r !== 'object') return { rules: null, problems: ['규칙이 비어 있습니다.'] };
  if (r.market !== 'KR' && r.market !== 'US') problems.push('시장은 KR 또는 US여야 합니다.');
  const operand = (o: Operand, where: string) => {
    if (!o || typeof o !== 'object') return problems.push(where + ': 값이 없습니다.');
    if ('value' in o) { if (!Number.isFinite(o.value)) problems.push(where + ': 숫자가 아닙니다.'); return; }
    if (!indicatorNames.includes((o as { ind: string }).ind)) return problems.push(where + ': 지원하지 않는 지표 ' + String((o as { ind: string }).ind));
    for (const key of ['period', 'fast', 'slow', 'signal'] as const) {
      const v = (o as Record<string, unknown>)[key];
      if (v !== undefined && !(Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 400)) problems.push(where + ': ' + key + '는 1~400 정수여야 합니다.');
    }
    if (['sma', 'ema', 'rsi', 'atr', 'volumeRatio', 'highest', 'lowest'].includes((o as { ind: string }).ind) && !('period' in o)) problems.push(where + ': 기간이 필요합니다.');
  };
  const group = (g: Rules['entry'], name: string, optional = false) => {
    const list = [...(g?.all ?? []), ...(g?.any ?? [])];
    if (!list.length && !optional) problems.push(name + ' 조건이 없습니다.');
    list.forEach((c, i) => {
      if (!ops.includes(c?.op)) problems.push(name + ' ' + (i + 1) + ': 비교 방식이 올바르지 않습니다.');
      operand(c?.left, name + ' ' + (i + 1) + ' 왼쪽'); operand(c?.right, name + ' ' + (i + 1) + ' 오른쪽');
    });
  };
  const sched = r.schedule ?? null;
  if (sched != null) {
    if (typeof sched !== 'object' || !['day', 'week', 'month'].includes(sched.every)) problems.push('정기 매수 주기는 매 거래일·매주·매월 중 하나여야 합니다.');
    else {
      const shares = sched.shares ?? null, amount = sched.amount ?? null;
      if ((shares == null) === (amount == null)) problems.push('정기 매수는 주식 수와 금액 중 하나만 정하세요.');
      if (shares != null && !(Number.isInteger(shares) && shares >= 1 && shares <= 100_000)) problems.push('정기 매수 수량은 1~100,000주 정수여야 합니다.');
      if (amount != null && !(Number.isFinite(amount) && amount > 0 && amount <= 10_000_000_000)) problems.push('정기 매수 금액은 0보다 커야 합니다.');
    }
  }
  // A schedule is itself the buy rule (conditions only filter it), and an accumulation plan may have no sell rule at all.
  group(r.entry, '매수', sched != null);
  const hasExitLimit = [r.stopLossPct, r.takeProfitPct, r.maxHoldDays].some((v) => v != null);
  if ([...(r.exit?.all ?? []), ...(r.exit?.any ?? [])].length || (!hasExitLimit && sched == null)) group(r.exit, '매도');
  for (const [key, max] of [['stopLossPct', 90], ['takeProfitPct', 1000], ['maxHoldDays', 2000], ['positionPct', 100]] as const) {
    const v = r[key];
    if (v != null && !(Number.isFinite(v) && v > 0 && v <= max)) problems.push(key + '는 0 초과 ' + max + ' 이하여야 합니다.');
  }
  return { rules: problems.length ? null : r, problems };
}

// ---------- indicators (each returns one value per bar, null until enough history) ----------
type Series = (number | null)[];
function sma(v: Series, n: number): Series {
  const out: Series = []; let sum = 0, count = 0;
  for (let i = 0; i < v.length; i++) {
    const x = v[i]; if (x != null) { sum += x; count++; }
    const y = i >= n ? v[i - n] : null; if (i >= n && y != null) { sum -= y; count--; }
    out.push(i >= n - 1 && count === n ? sum / n : null);
  }
  return out;
}
function ema(v: Series, n: number): Series {
  const out: Series = []; const k = 2 / (n + 1); let prev: number | null = null; const seed: number[] = [];
  for (const x of v) {
    if (x == null) { out.push(prev); continue; }
    if (prev == null) { seed.push(x); if (seed.length === n) prev = seed.reduce((a, b) => a + b, 0) / n; out.push(prev); continue; }
    prev = x * k + prev * (1 - k); out.push(prev);
  }
  return out;
}
function rsi(close: number[], n: number): Series {
  const out: Series = [null]; let gain = 0, loss = 0;
  for (let i = 1; i < close.length; i++) {
    const d = close[i] - close[i - 1], g = Math.max(d, 0), l = Math.max(-d, 0);
    if (i <= n) { gain += g / n; loss += l / n; out.push(i === n ? (loss === 0 ? 100 : 100 - 100 / (1 + gain / loss)) : null); continue; }
    gain = (gain * (n - 1) + g) / n; loss = (loss * (n - 1) + l) / n;
    out.push(loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
  }
  return out;
}
function rolling(v: Series, n: number, f: (w: number[]) => number): Series {
  return v.map((_, i) => { if (i < n - 1) return null; const w = v.slice(i - n + 1, i + 1); return w.every((x) => x != null) ? f(w as number[]) : null; });
}

export function indicator(bars: Bar[], o: Operand, cache = new Map<string, Series>()): Series {
  const key = JSON.stringify(o);
  const hit = cache.get(key); if (hit) return hit;
  const close = bars.map((b) => b.close);
  let out: Series;
  if ('value' in o) out = bars.map(() => o.value);
  else switch (o.ind) {
    case 'close': case 'open': case 'high': case 'low': out = bars.map((b) => b[o.ind]); break;
    case 'volume': out = bars.map((b) => b.volume); break;
    case 'sma': out = sma(close, o.period); break;
    case 'ema': out = ema(close, o.period); break;
    case 'rsi': out = rsi(close, o.period); break;
    case 'atr': {
      const tr = bars.map((b, i) => (i ? Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close)) : b.high - b.low));
      out = ema(tr, o.period); break;
    }
    case 'volumeRatio': {
      // Today's volume over the average of the previous n days.
      const avg = sma(bars.map((b) => b.volume), o.period);
      out = bars.map((b, i) => (i && avg[i - 1] && b.volume != null ? b.volume / avg[i - 1]! : null)); break;
    }
    // Highest/lowest of the previous n bars, so "close > highest(20)" means a breakout above the prior 20-day high.
    case 'highest': out = bars.map((_, i) => (i >= o.period ? Math.max(...bars.slice(i - o.period, i).map((b) => b.high)) : null)); break;
    case 'lowest': out = bars.map((_, i) => (i >= o.period ? Math.min(...bars.slice(i - o.period, i).map((b) => b.low)) : null)); break;
    case 'macd': case 'macdSignal': case 'macdHist': {
      const f = ema(close, o.fast ?? 12), s = ema(close, o.slow ?? 26);
      const macd = f.map((x, i) => (x != null && s[i] != null ? x - s[i]! : null));
      const signal = ema(macd, o.signal ?? 9);
      out = o.ind === 'macd' ? macd : o.ind === 'macdSignal' ? signal : macd.map((x, i) => (x != null && signal[i] != null ? x - signal[i]! : null));
      break;
    }
    case 'bbUpper': case 'bbLower': {
      const n = o.period ?? 20, k = o.k ?? 2, mid = sma(close, n);
      const sd = rolling(close, n, (w) => { const m = w.reduce((a, b) => a + b, 0) / n; return Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / n); });
      out = mid.map((m, i) => (m != null && sd[i] != null ? m + (o.ind === 'bbUpper' ? k : -k) * sd[i]! : null));
      break;
    }
  }
  cache.set(key, out);
  return out;
}

/** True where the condition group holds at bar i (decided on that bar's close). */
export function evaluate(bars: Bar[], group: Rules['entry'], cache = new Map<string, Series>()): boolean[] {
  const test = (c: Condition) => {
    const a = indicator(bars, c.left, cache), b = indicator(bars, c.right, cache);
    return bars.map((_, i) => {
      const x = a[i], y = b[i];
      if (x == null || y == null) return false;
      if (c.op === '>') return x > y; if (c.op === '<') return x < y; if (c.op === '>=') return x >= y; if (c.op === '<=') return x <= y;
      const px = a[i - 1], py = b[i - 1];
      if (px == null || py == null) return false;
      return c.op === 'crossAbove' ? px <= py && x > y : px >= py && x < y;
    });
  };
  const all = (group.all ?? []).map(test), any = (group.any ?? []).map(test);
  return bars.map((_, i) => (all.length ? all.every((s) => s[i]) : true) && (any.length ? any.some((s) => s[i]) : all.length > 0));
}

/** KRX tick size (2023 unified table) so KR fills land on real prices. */
export function krTick(price: number) {
  return price < 2000 ? 1 : price < 5000 ? 5 : price < 20000 ? 10 : price < 50000 ? 50 : price < 200000 ? 100 : price < 500000 ? 500 : 1000;
}
function fillPrice(market: 'KR' | 'US', raw: number, side: 'buy' | 'sell', slippagePct: number) {
  const p = raw * (1 + ((side === 'buy' ? 1 : -1) * slippagePct) / 100);
  if (market === 'US') return Math.round(p * 100) / 100;
  const t = krTick(p);
  return side === 'buy' ? Math.ceil(p / t) * t : Math.floor(p / t) * t;
}

export type Trade = {
  entryDay: string; entryPrice: number; exitDay: string; exitPrice: number; quantity: number;
  returnPct: number; pnl: number; bars: number; reason: 'signal' | 'stop' | 'target' | 'time' | 'end'; regime: Regime;
};
type Regime = 'up' | 'down' | 'sideways';
export type EquityPoint = { day: string; close: number; equity: number; hold: number; drawdownPct: number };

/** Up when close sits above a rising 60-day average, down when below a falling one, otherwise sideways. */
function regimes(bars: Bar[]): Regime[] {
  const m = sma(bars.map((b) => b.close), 60);
  return bars.map((b, i) => {
    const now = m[i], before = i >= 20 ? m[i - 20] : null;
    if (now == null || before == null) return 'sideways';
    return b.close > now && now > before * 1.01 ? 'up' : b.close < now && now < before * 0.99 ? 'down' : 'sideways';
  });
}

/**
 * Runs one symbol. Signals are read on a bar's close and filled at the next bar's open (with slippage and tick rounding).
 * Stops and targets trigger inside a bar from its low/high; a gap through the level fills at the open. If both could
 * trigger in one bar the stop wins, the conservative reading. KR opens at the ±30% limit do not fill on that side.
 */
/** `start`: the first bar a new position may be bought on. Earlier bars only warm up the indicators (used to measure from a promotion day). */
export function simulate(bars: Bar[], rules: Rules, costs: Costs = defaultCosts[rules.market], capital: number = initialCapital[rules.market], start = 0) {
  if (rules.schedule) return simulateSchedule(bars, rules, rules.schedule, costs, start);
  const cache = new Map<string, Series>();
  const enter = evaluate(bars, rules.entry, cache);
  const hasExit = (rules.exit?.all?.length ?? 0) + (rules.exit?.any?.length ?? 0) > 0;
  const leave = hasExit ? evaluate(bars, rules.exit, cache) : bars.map(() => false);
  const regime = regimes(bars);
  const size = (rules.positionPct ?? 100) / 100;
  const trades: Trade[] = [], equity: EquityPoint[] = [];
  let cash = capital, quantity = 0, entryPrice = 0, entryCost = 0, entryIndex = -1, pending: 'buy' | 'sell' | null = null, peak = capital;
  const limitHit = (i: number, side: 'buy' | 'sell') => rules.market === 'KR' && i > 0 &&
    (side === 'buy' ? bars[i].open >= bars[i - 1].close * 1.295 : bars[i].open <= bars[i - 1].close * 0.705);
  const close = (i: number, raw: number, reason: Trade['reason']) => {
    const price = fillPrice(rules.market, raw, 'sell', reason === 'end' ? 0 : costs.slippagePct);
    const proceeds = price * quantity * (1 - (costs.sellPct + costs.sellTaxPct) / 100);
    cash += proceeds;
    trades.push({ entryDay: bars[entryIndex].day, entryPrice, exitDay: bars[i].day, exitPrice: price, quantity,
      returnPct: (proceeds / entryCost - 1) * 100, pnl: proceeds - entryCost, bars: i - entryIndex, reason, regime: regime[entryIndex] });
    quantity = 0; pending = null;
  };
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (pending === 'buy' && quantity === 0 && !limitHit(i, 'buy')) {
      const price = fillPrice(rules.market, b.open, 'buy', costs.slippagePct);
      const budget = cash * size;
      const q = Math.floor(budget / (price * (1 + costs.buyPct / 100)));
      if (q > 0) {
        entryCost = q * price * (1 + costs.buyPct / 100);
        cash -= entryCost; quantity = q; entryPrice = price; entryIndex = i;
      }
      pending = null;
    } else if (pending === 'sell' && quantity > 0 && !limitHit(i, 'sell')) close(i, b.open, 'signal');
    // A blocked fill (limit-up buy, limit-down sell) stays pending and retries at the next open.
    if (quantity > 0) {
      const stop = rules.stopLossPct != null ? entryPrice * (1 - rules.stopLossPct / 100) : null;
      const target = rules.takeProfitPct != null ? entryPrice * (1 + rules.takeProfitPct / 100) : null;
      if (stop != null && b.low <= stop) close(i, Math.min(b.open, stop), 'stop');
      else if (target != null && b.high >= target) close(i, Math.max(b.open, target), 'target');
    }
    if (i < bars.length - 1) {
      if (quantity > 0 && (leave[i] || (rules.maxHoldDays != null && i - entryIndex + 1 >= rules.maxHoldDays))) pending = 'sell';
      else if (quantity === 0 && enter[i] && i + 1 >= start) pending = 'buy';
    }
    const value = cash + quantity * b.close;
    peak = Math.max(peak, value);
    equity.push({ day: b.day, close: b.close, equity: value, hold: (capital * b.close) / bars[0].close, drawdownPct: (value / peak - 1) * 100 });
  }
  if (quantity > 0) close(bars.length - 1, bars.at(-1)!.close, 'end');
  if (equity.length) equity[equity.length - 1].equity = cash;
  // Mark exits that came from the holding limit rather than an exit rule.
  if (rules.maxHoldDays != null) for (const t of trades) if (t.reason === 'signal' && t.bars >= rules.maxHoldDays) {
    const exitIndex = bars.findIndex((b) => b.day === t.exitDay);
    if (!leave[exitIndex - 1]) t.reason = 'time';
  }
  return { trades, equity, capital, costs };
}

/**
 * 정기 매수: on each scheduled session (decided on the previous bar's close, conditions included) buy at that session's open
 * and add to the position. Each buy is its own lot, so trades and win rate read "how many purchases are in profit".
 * Exit rules, stop and target (against the average cost) and the holding limit (from the first lot) sell everything at once;
 * buying resumes on the next scheduled session. Starting money is what the whole plan would cost, so returns are on the money
 * put in, and 단순 보유 is the same money bought all at once on the first day.
 */
function simulateSchedule(bars: Bar[], rules: Rules, plan: Schedule, costs: Costs, start: number) {
  const cache = new Map<string, Series>();
  const filtered = (rules.entry?.all?.length ?? 0) + (rules.entry?.any?.length ?? 0) > 0;
  const enter = filtered ? evaluate(bars, rules.entry, cache) : null;
  const hasExit = (rules.exit?.all?.length ?? 0) + (rules.exit?.any?.length ?? 0) > 0;
  const leave = hasExit ? evaluate(bars, rules.exit, cache) : null;
  const regime = regimes(bars);
  const buyAt = (i: number) => fillPrice(rules.market, bars[i].open, 'buy', costs.slippagePct);
  const due = bars.map((b, i) => i > 0 && i >= start && scheduledDay(plan.every, bars[i - 1].day, b.day) && (!enter || enter[i - 1]));
  // The plan's own cost: every scheduled buy at its fill price (sales would only add cash back).
  const capital = Math.max(1, Math.ceil(due.reduce((sum, d, i) => sum + (d ? scheduleQuantity(plan, buyAt(i)) * buyAt(i) * (1 + costs.buyPct / 100) : 0), 0)));
  const limitHit = (i: number, side: 'buy' | 'sell') => rules.market === 'KR' && i > 0 &&
    (side === 'buy' ? bars[i].open >= bars[i - 1].close * 1.295 : bars[i].open <= bars[i - 1].close * 0.705);
  const trades: Trade[] = [], equity: EquityPoint[] = [];
  let lots: { index: number; price: number; quantity: number; cost: number }[] = [];
  let cash = capital, pending = false, peak = capital;
  const held = () => lots.reduce((a, l) => a + l.quantity, 0);
  const average = () => lots.reduce((a, l) => a + l.price * l.quantity, 0) / held();
  const sellAll = (i: number, raw: number, reason: Trade['reason']) => {
    const price = fillPrice(rules.market, raw, 'sell', reason === 'end' ? 0 : costs.slippagePct);
    for (const l of lots) {
      const proceeds = price * l.quantity * (1 - (costs.sellPct + costs.sellTaxPct) / 100);
      cash += proceeds;
      trades.push({ entryDay: bars[l.index].day, entryPrice: l.price, exitDay: bars[i].day, exitPrice: price, quantity: l.quantity,
        returnPct: (proceeds / l.cost - 1) * 100, pnl: proceeds - l.cost, bars: i - l.index, reason, regime: regime[l.index] });
    }
    lots = []; pending = false;
  };
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    let sold = false;
    if (pending && lots.length && !limitHit(i, 'sell')) { sellAll(i, b.open, 'signal'); sold = true; }
    if (!sold && !pending && due[i] && !limitHit(i, 'buy')) {
      const price = buyAt(i), q = scheduleQuantity(plan, price), cost = q * price * (1 + costs.buyPct / 100);
      if (q > 0 && cost <= cash + 1e-6) { cash -= cost; lots.push({ index: i, price, quantity: q, cost }); }
    }
    if (lots.length && !pending) {
      const avg = average();
      const stop = rules.stopLossPct != null ? avg * (1 - rules.stopLossPct / 100) : null;
      const target = rules.takeProfitPct != null ? avg * (1 + rules.takeProfitPct / 100) : null;
      if (stop != null && b.low <= stop) sellAll(i, Math.min(b.open, stop), 'stop');
      else if (target != null && b.high >= target) sellAll(i, Math.max(b.open, target), 'target');
    }
    if (i < bars.length - 1 && lots.length && !pending &&
      ((leave && leave[i]) || (rules.maxHoldDays != null && i - lots[0].index + 1 >= rules.maxHoldDays))) pending = true;
    const value = cash + held() * b.close;
    peak = Math.max(peak, value);
    equity.push({ day: b.day, close: b.close, equity: value, hold: (capital * b.close) / bars[0].close, drawdownPct: (value / peak - 1) * 100 });
  }
  if (lots.length) sellAll(bars.length - 1, bars.at(-1)!.close, 'end');
  if (equity.length) equity[equity.length - 1].equity = cash;
  return { trades, equity, capital, costs };
}

// ---------- metrics ----------
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
const stdev = (v: number[]) => { const m = mean(v); return v.length > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1)) : 0; };
const r2 = (v: number) => Math.round(v * 100) / 100;

export function metrics(run: ReturnType<typeof simulate>) {
  const { trades, equity, capital } = run;
  const last = equity.at(-1)?.equity ?? capital;
  const years = equity.length / 252;
  const daily = equity.slice(1).map((p, i) => p.equity / equity[i].equity - 1);
  const vol = stdev(daily) * Math.sqrt(252);
  const downside = Math.sqrt(mean(daily.map((d) => Math.min(d, 0) ** 2))) * Math.sqrt(252);
  const totalReturn = (last / capital - 1) * 100;
  const cagr = years > 0 && last > 0 ? ((last / capital) ** (1 / years) - 1) * 100 : 0;
  const mdd = Math.min(0, ...equity.map((p) => p.drawdownPct));
  const wins = trades.filter((t) => t.pnl > 0), losses = trades.filter((t) => t.pnl <= 0);
  const grossWin = wins.reduce((a, t) => a + t.pnl, 0), grossLoss = -losses.reduce((a, t) => a + t.pnl, 0);
  let streak = 0, maxStreak = 0;
  for (const t of trades) { streak = t.pnl <= 0 ? streak + 1 : 0; maxStreak = Math.max(maxStreak, streak); }
  let recovery = 0, since = 0;
  for (const p of equity) { since = p.drawdownPct < 0 ? since + 1 : 0; recovery = Math.max(recovery, since); }
  const held = trades.reduce((a, t) => a + t.bars, 0);
  const hold = equity.length ? (equity.at(-1)!.hold / capital - 1) * 100 : 0;
  return {
    totalReturnPct: r2(totalReturn), cagrPct: r2(cagr), maxDrawdownPct: r2(mdd), winRatePct: trades.length ? r2((wins.length / trades.length) * 100) : null,
    trades: trades.length, buyHoldPct: r2(hold), excessPct: r2(totalReturn - hold),
    sharpe: vol ? r2((mean(daily) * 252) / vol) : null, sortino: downside ? r2((mean(daily) * 252) / downside) : null,
    calmar: mdd < 0 ? r2(cagr / -mdd) : null, volatilityPct: r2(vol * 100),
    profitFactor: grossLoss ? r2(grossWin / grossLoss) : null,
    payoff: wins.length && losses.length ? r2(mean(wins.map((t) => t.returnPct)) / -mean(losses.map((t) => t.returnPct))) : null,
    maxLosingStreak: maxStreak, avgHoldBars: trades.length ? r2(held / trades.length) : null,
    exposurePct: equity.length ? r2((held / equity.length) * 100) : 0, longestRecoveryBars: recovery,
  };
}

/** Deterministic PRNG so the same run gives the same Monte Carlo table. */
function prng(seed: number) { let s = seed >>> 0 || 1; return () => ((s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x297a2d39 >>> 0) / 2 ** 32); }

/** Resamples trade returns with replacement and compounds them: what if the same edge came in a different order? */
export function monteCarlo(trades: Trade[], runs = 1000, seed = 42) {
  if (trades.length < 2) return null;
  const rnd = prng(seed), finals: number[] = [], drawdowns: number[] = [];
  for (let r = 0; r < runs; r++) {
    let value = 1, peak = 1, worst = 0;
    for (let k = 0; k < trades.length; k++) {
      value *= 1 + trades[Math.floor(rnd() * trades.length)].returnPct / 100;
      peak = Math.max(peak, value); worst = Math.min(worst, value / peak - 1);
    }
    finals.push((value - 1) * 100); drawdowns.push(worst * 100);
  }
  const q = (v: number[], p: number) => { const s = [...v].sort((a, b) => a - b); return r2(s[Math.min(s.length - 1, Math.floor(p * s.length))]); };
  const lo = Math.min(...finals), hi = Math.max(...finals), bins = 20, width = (hi - lo) / bins || 1;
  const histogram = Array.from({ length: bins }, (_, i) => ({ from: r2(lo + i * width), count: 0 }));
  for (const f of finals) histogram[Math.min(bins - 1, Math.floor((f - lo) / width))].count++;
  return {
    runs, returnPct: { p5: q(finals, 0.05), p50: q(finals, 0.5), p95: q(finals, 0.95) },
    maxDrawdownPct: { p5: q(drawdowns, 0.05), p50: q(drawdowns, 0.5), p95: q(drawdowns, 0.95) },
    lossProbabilityPct: r2((finals.filter((f) => f < 0).length / runs) * 100), histogram,
  };
}

/** Return of each of n equal calendar slices, to show whether the edge holds over time. */
function segments(equity: EquityPoint[], n: number) {
  const size = Math.floor(equity.length / n);
  if (size < 2) return [];
  return Array.from({ length: n }, (_, k) => {
    const a = equity[k * size], b = equity[k === n - 1 ? equity.length - 1 : (k + 1) * size - 1];
    return { from: a.day, to: b.day, returnPct: r2((b.equity / a.equity - 1) * 100), holdPct: r2((b.hold / a.hold - 1) * 100) };
  });
}

export type GradeCheck = { label: string; state: 'pass' | 'warn' | 'fail'; detail: string };
/** A~F from five checks: sample size, train and test both profitable, drawdown, concentration and stability over time. */
export function grade(run: ReturnType<typeof simulate>, testShare = 0.4) {
  const { trades, equity } = run;
  const split = equity[Math.floor(equity.length * (1 - testShare))]?.day ?? '';
  const part = (inTest: boolean) => trades.filter((t) => (t.entryDay >= split) === inTest).reduce((a, t) => a + t.pnl, 0);
  const train = part(false), test = part(true);
  const word = (v: number) => (v > 0 ? '수익' : v < 0 ? '손실' : '거래 없음');
  const m = metrics(run);
  const profit = trades.filter((t) => t.pnl > 0).reduce((a, t) => a + t.pnl, 0);
  const top = Math.max(0, ...trades.map((t) => t.pnl));
  const share = profit > 0 ? top / profit : 1;
  const quarters = segments(equity, 4), positive = quarters.filter((s) => s.returnPct > 0).length;
  const checks: GradeCheck[] = [
    { label: '거래 수', state: trades.length >= 30 ? 'pass' : trades.length >= 10 ? 'warn' : 'fail', detail: trades.length + '회 (30회 이상 권장)' },
    { label: '학습·검증 구간', state: train > 0 && test > 0 ? 'pass' : test > 0 ? 'warn' : 'fail',
      detail: '학습 ' + word(train) + ' · 검증(최근 ' + Math.round(testShare * 100) + '%) ' + word(test) },
    { label: '최대 낙폭', state: m.maxDrawdownPct > -20 ? 'pass' : m.maxDrawdownPct > -35 ? 'warn' : 'fail', detail: m.maxDrawdownPct + '%' },
    { label: '수익 쏠림', state: share <= 0.35 ? 'pass' : share <= 0.6 ? 'warn' : 'fail', detail: '가장 큰 거래가 수익의 ' + Math.round(share * 100) + '%' },
    { label: '구간 안정성', state: positive >= 3 ? 'pass' : positive === 2 ? 'warn' : 'fail', detail: '4구간 중 ' + positive + '구간 수익' },
  ];
  const score = Math.round(checks.reduce((a, c) => a + (c.state === 'pass' ? 20 : c.state === 'warn' ? 10 : 0), 0));
  const letter = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : score >= 40 ? 'D' : score >= 25 ? 'E' : 'F';
  return { letter, score, checks, split, quarters };
}

/** Trade results grouped by the market regime at entry, so the commentary can say where the rules work. */
export function byRegime(trades: Trade[]) {
  return (['up', 'sideways', 'down'] as const).map((regime) => {
    const list = trades.filter((t) => t.regime === regime);
    return { regime, trades: list.length, winRatePct: list.length ? r2((list.filter((t) => t.pnl > 0).length / list.length) * 100) : null,
      avgReturnPct: list.length ? r2(mean(list.map((t) => t.returnPct))) : null };
  });
}

/** One full result card for one symbol. */
export function backtest(bars: Bar[], rules: Rules, options: { costs?: Costs; testShare?: number } = {}) {
  const run = simulate(bars, rules, options.costs ?? defaultCosts[rules.market]);
  return {
    from: bars[0]?.day ?? null, to: bars.at(-1)?.day ?? null, bars: bars.length,
    assumptions: { capital: run.capital, costs: run.costs, positionPct: rules.positionPct ?? 100,
      fill: rules.schedule ? '정기 매수일 개장 시가(전날 마감에 결정) · 시작 자금 = 계획 전체 매수 금액' : '봉 마감 확인 후 다음 봉 시가',
      schedule: rules.schedule ? scheduleText(rules.schedule, rules.market) : null },
    metrics: metrics(run), grade: grade(run, options.testShare), monteCarlo: monteCarlo(run.trades), regimes: byRegime(run.trades),
    trades: run.trades, equity: run.equity,
  };
}
