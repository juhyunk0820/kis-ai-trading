export type StrategyMarket = "KR" | "US";

export const rankingLabels = {
  abs_change: "등락폭 큰 순",
  gainers: "등락률 높은 순",
  losers: "등락률 낮은 순",
  volume: "거래량 많은 순",
};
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
    inputs: {ref: string; symbol: string; company: string; changePct: number; volume: number | null; held: number | null;
      estimatedCashShares: number | null; closeDay?: string; buyAllowed?: false; risk?: string[]}[];
    news: {id: string; title: string}[];
    feedback?: FeedbackSummary;
  };
  riskRule?: {heldSymbols: number; disclosuresFetchedAt: string | null} | null;
};
export type FeedbackStats = {count: number; fillRate: number | null; avg1dPct?: number | null; avg5dPct?: number | null; avg20dPct?: number | null; hit5dPct?: number | null};
export type FeedbackSummary = {windowDays: number; all: FeedbackStats; buy: FeedbackStats; sell: FeedbackStats};
/** One line for the owner: how the last 90 days of pre-open decisions turned out. */
export function feedbackLine(f: FeedbackSummary | undefined): string {
  if (!f) return "지난 판단 성과 · 최근 90일 AI 판단 없음";
  const pct = (v: number | null | undefined) => (v == null ? "미확인" : (v > 0 ? "+" : "") + v + "%");
  return "지난 판단 성과(" + f.windowDays + "일) · " + f.all.count + "건 · 체결률 " + pct(f.all.fillRate).replace("+", "") +
    " · 5거래일 평균 " + pct(f.all.avg5dPct) + " · 5거래일 적중 " + pct(f.all.hit5dPct).replace("+", "");
}
export type DecisionTest = {
  market: StrategyMarket; day: string; model: string; simulated: boolean; feedbackUsed?: string;
  holdReasons?: { buy: string; sell: string };
  aiGate?: { status: "insufficient" | "ok" | "reduced" | "stopped"; reason: string };
  picks: {ref: string; symbol: string; company: string; side: "buy" | "sell"; quantity: number; limitPct: number; price: number; reason: string; gate?: "reduced" | "stopped" | null}[];
};
export type RuleForm = Omit<Rule, "value"> & {id: string; value: string};
export type StrategyForm = Omit<Strategy, "rules" | "limit" | "maxAgeDays" | "minChangePct" | "maxChangePct" | "minVolume"> & {
  rules: RuleForm[]; limit: string; maxAgeDays: string; minChangePct: string; maxChangePct: string; minVolume: string;
};

export function toForm(settings: Strategy): StrategyForm {
  return {
    ranking: settings.ranking, preferHeld: settings.preferHeld, prompt: settings.prompt,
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
  return {settings: {limit, maxAgeDays, minChangePct, maxChangePct, minVolume, ranking: f.ranking, preferHeld: f.preferHeld,
    prompt: f.prompt, considerations: f.considerations, ruleMatch: f.ruleMatch, rules}};
}
