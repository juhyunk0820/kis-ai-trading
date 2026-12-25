export type StrategyMarket = "KR" | "US";

export const rankingLabels = {
  weighted: "종합 점수순",
  abs_change: "등락폭 큰 순",
  gainers: "등락률 높은 순",
  losers: "등락률 낮은 순",
  volume: "거래량 많은 순",
};
export const factorLabels = {
  liquidity: "거래대금", size: "기업 규모", financial: "재무 체력",
  trend: "추세", stability: "낮은 변동성", news: "뉴스",
};
type Factor = keyof typeof factorLabels;
export const factorKeys = Object.keys(factorLabels) as Factor[];
type Scoring<T> = {weights: Record<Factor, T>; lookback: T; newsDays: T};
export const defaultScoring: Scoring<number> = {
  weights: {liquidity: 30, size: 15, financial: 15, trend: 15, stability: 15, news: 10},
  lookback: 20, newsDays: 7,
};
export function scoringForm(value = defaultScoring): Scoring<string> {
  const weights = {} as Record<Factor, string>;
  for (const key of factorKeys) weights[key] = String(value.weights[key]);
  return {weights, lookback: String(value.lookback), newsDays: String(value.newsDays)};
}
export const ruleLabels = {
  close: "최근 종가", previousClose: "직전 종가", changePct: "등락률 (%)",
  absChangePct: "등락폭 (%)", volume: "거래량 (주)", tradedValue: "추정 거래대금 (현지 통화)",
  heldQty: "보유 수량 (주)",
};
export const operatorLabels = {gt: "초과", gte: "이상", lt: "미만", lte: "이하", eq: "같음"};
export type Rule = {field: keyof typeof ruleLabels; op: keyof typeof operatorLabels; value: number};

export type Strategy = {
  limit: number;
  ranking: keyof typeof rankingLabels;
  scoring?: Scoring<number>;
  preferHeld: boolean;
  maxAgeDays: number;
  minChangePct: number | null;
  maxChangePct: number | null;
  minVolume: number | null;
  prompt: string;
  considerations: string;
  ruleMatch: "all" | "any";
  rules: Rule[];
};
export type StrategyRecord = {
  market: StrategyMarket; version: number; updatedAt: string | null; settings: Strategy;
};
export type Preview = {
  market: StrategyMarket; day: string; asOf: string; fixture: boolean; eligibleForModel: boolean; notice: string | null;
  instructions: string;
  input: {
    market: StrategyMarket; day: string; coverage: {recent: number; total: number};
    selection?: Scoring<number> & {eligible: number; coverage: Record<Factor, number>};
    buyingPower?: {verified?: number; total?: number; budgetUsd?: number | null};
    inputs: {ref: string; symbol: string; company: string; changePct: number; volume: number | null; held: number | null;
      selection?: {score: number; factors: Record<Factor, number | null>};
      brokerBuyableShares?: number | null; afterExchangeShares?: number | null; buyingPowerCheckedAt?: string | null;
      estimatedCashShares: number | null; closeDay?: string; buyAllowed?: false; risk?: string[]}[];
    news: {id: string; title: string}[];
    feedback?: FeedbackSummary;
  };
  riskRule?: {heldSymbols: number; disclosuresFetchedAt: string | null} | null;
};
export type FeedbackStats = {count: number; fillRate: number | null; avg1dPct?: number | null; avg5dPct?: number | null; avg20dPct?: number | null; hit5dPct?: number | null};
export const shares = (n: number | null | undefined) => n == null ? "미확인" : n.toLocaleString("ko-KR") + "주";
export function usSharesLine(c: Preview["input"]["inputs"][number]) {
  return "KIS 매수 가능 " + shares(c.brokerBuyableShares) + " · 환전 후 참고 " + shares(c.afterExchangeShares) +
    " · 달러만 " + shares(c.estimatedCashShares);
}
export type FeedbackSummary = {windowDays: number; all: FeedbackStats; buy: FeedbackStats; sell: FeedbackStats};
/** One line for the owner: how the last 90 days of pre-open decisions turned out. */
export function feedbackLine(f: FeedbackSummary | undefined): string {
  if (!f) return "지난 판단 성과 · 최근 90일 AI 판단 없음";
  const pct = (v: number | null | undefined) => (v == null ? "미확인" : (v > 0 ? "+" : "") + v + "%");
  return "지난 판단 성과(" + f.windowDays + "일) · " + f.all.count + "건 · 체결률 " + pct(f.all.fillRate).replace("+", "") +
    " · 5거래일 평균 " + pct(f.all.avg5dPct) + " · 5거래일 적중 " + pct(f.all.hit5dPct).replace("+", "");
}
export type DecisionTest = {
  blocked?: number; excluded?: {unknown: number; quantity: number; budget: number};
  market: StrategyMarket; day: string; model: string; simulated: boolean; feedbackUsed?: string;
  holdReasons?: { buy: string; sell: string };
  aiGate?: { status: "insufficient" | "ok" | "reduced" | "stopped"; reason: string };
  picks: {ref: string; symbol: string; company: string; side: "buy" | "sell"; quantity: number; limitPct: number; price: number; reason: string; gate?: "reduced" | "stopped" | null}[];
};
export type RuleForm = Omit<Rule, "value"> & {id: string; value: string};
export type StrategyForm = Omit<Strategy, "scoring" | "rules" | "limit" | "maxAgeDays" | "minChangePct" | "maxChangePct" | "minVolume"> & {
  scoring: Scoring<string>;
  savedScoring?: Scoring<number>;
  rules: RuleForm[]; limit: string; maxAgeDays: string; minChangePct: string; maxChangePct: string; minVolume: string;
};

export function toForm(settings: Strategy): StrategyForm {
  return {
    ranking: settings.ranking, preferHeld: settings.preferHeld, prompt: settings.prompt,
    scoring: scoringForm(settings.scoring),
    savedScoring: settings.scoring,
    limit: String(settings.limit), maxAgeDays: String(settings.maxAgeDays),
    minChangePct: settings.minChangePct?.toString() ?? "",
    maxChangePct: settings.maxChangePct?.toString() ?? "",
    minVolume: settings.minVolume?.toString() ?? "",
    considerations: settings.considerations, ruleMatch: settings.ruleMatch,
    rules: settings.rules.map((rule, index) => ({...rule, id: "saved-" + index, value: String(rule.value)})),
  };
}

function numeric(value: string): number | null {
  const text = value.trim();
  if (!text) return null;
  return /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(text) ? Number(text) : NaN;
}
export function parseScoring(form: Scoring<string>): {value: Scoring<number>; error?: undefined} | {error: string; value?: undefined} {
  const weights = {} as Record<Factor, number>;
  let sum = 0;
  for (const key of factorKeys) {
    const weight = numeric(form.weights[key]);
    if (weight === null || !Number.isInteger(weight) || weight < 0 || weight > 100)
      return {error: factorLabels[key] + " 가중치는 0~100 사이의 정수로 입력하세요."};
    weights[key] = weight;
    sum += weight;
  }
  if (sum === 0) return {error: "적어도 한 기준의 가중치를 1 이상으로 설정하세요."};
  const lookback = numeric(form.lookback), newsDays = numeric(form.newsDays);
  if (lookback === null || !Number.isInteger(lookback) || lookback < 5 || lookback > 60)
    return {error: "가격 분석 기간은 5~60거래일의 정수로 입력하세요."};
  if (newsDays === null || !Number.isInteger(newsDays) || newsDays < 1 || newsDays > 30)
    return {error: "뉴스 수집 기간은 1~30일의 정수로 입력하세요."};
  return {value: {weights, lookback, newsDays}};
}
function validText(text: string) {
  if (text.includes("\0")) return false;
  for (const part of text) {
    const point = part.codePointAt(0)!;
    if (point >= 0xd800 && point <= 0xdfff) return false;
  }
  return true;
}

export function parseForm(f: StrategyForm): {settings: Strategy; error?: undefined} | {settings?: undefined; error: string} {
  const limit = numeric(f.limit), maxAgeDays = numeric(f.maxAgeDays);
  const minChangePct = numeric(f.minChangePct), maxChangePct = numeric(f.maxChangePct), minVolume = numeric(f.minVolume);
  if (limit === null || !Number.isInteger(limit) || limit < 1 || limit > 200)
    return {error: "후보 수는 1~200 사이의 정수로 입력하세요."};
  if (maxAgeDays === null || !Number.isInteger(maxAgeDays) || maxAgeDays < 1 || maxAgeDays > 30)
    return {error: "최근 종가의 최대 경과 일수는 1~30 사이의 정수로 입력하세요."};
  if ([minChangePct, maxChangePct].some(n => n !== null && (!Number.isFinite(n) || n < -100)))
    return {error: "등락률은 -100 이상의 숫자로 입력하거나 비워 두세요."};
  if (minChangePct !== null && maxChangePct !== null && minChangePct > maxChangePct)
    return {error: "최소 등락률은 최대 등락률보다 클 수 없습니다."};
  if (minVolume !== null && (!Number.isSafeInteger(minVolume) || minVolume < 0))
    return {error: "최소 거래량은 0 이상의 정수로 입력하거나 비워 두세요."};
  if (f.rules.length > 16) return {error: "사용자 조건은 최대 16개까지 설정하세요."};
  const rules: Rule[] = [];
  for (const [index, rule] of f.rules.entries()) {
    const value = numeric(rule.value);
    if (value === null || !Number.isFinite(value)) return {error: "사용자 조건 " + (index + 1) + "의 비교값을 숫자로 입력하세요."};
    rules.push({field: rule.field, op: rule.op, value});
  }
  if (!f.prompt.trim() || f.prompt.length > 4000 || !validText(f.prompt))
    return {error: "매매 프롬프트에 올바른 텍스트를 1~4,000자 입력하세요."};
  if (f.considerations.length > 2000 || !validText(f.considerations))
    return {error: "개인 고려사항은 올바른 텍스트로 2,000자 이내에 입력하세요."};
  const scoring = f.ranking === "weighted" ? parseScoring(f.scoring) : null;
  if (scoring?.error) return {error: scoring.error};
  return {settings: {limit, maxAgeDays, minChangePct, maxChangePct, minVolume, ranking: f.ranking, preferHeld: f.preferHeld,
    ...(scoring?.value ? {scoring: scoring.value} : f.savedScoring ? {scoring: f.savedScoring} : {}),
    prompt: f.prompt, considerations: f.considerations, ruleMatch: f.ruleMatch, rules}};
}
