export const navEndpoint = "/api/evaluation/nav";
export const timings = { none:"없음", end:"기말", intraday:"장중" } as const;
type Timing = keyof typeof timings;
type Amount = number | null;
type Statement = {
  navKrw:number; feesKrw:number; taxKrw:number; outstandingKrw:number;
  depositKrw:number; withdrawalKrw:number; timing:Timing; usdExposure:boolean; fx:Amount;
};
export type NavPage = {
  day:string | null; previous:string | null; next:string | null;
  valuation:null | { at:string; previousAt?:string|null; navKrw:Amount; usdExposure:boolean | null; fx:Amount };
  revision:number;
  history:Array<Statement & { revision:number; reviewedAt:string }>;
  period:null | { from:string; to:string; returnPct:Amount; drawdownPct:Amount; netPnlKrw:Amount;
    feesKrw:Amount; taxKrw:Amount; externalKrw:Amount; reason:string | null };
};
export type NavDraft = Record<Exclude<keyof Statement,"timing" | "usdExposure">,string> &
  { timing:Timing | ""; usdExposure:boolean | null };

export function navPath(day?:string) {
  if (day === undefined) return navEndpoint;
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0,10) !== day) throw Error("조회할 날짜를 YYYY-MM-DD 형식으로 확인하세요.");
  return navEndpoint + "?day=" + day;
}

export function draftFor(page:NavPage):NavDraft {
  const v = page.valuation, latest = page.history[0];
  return {
    navKrw:String(v?.navKrw ?? latest?.navKrw ?? ""), feesKrw:String(latest?.feesKrw ?? ""),
    taxKrw:String(latest?.taxKrw ?? ""), outstandingKrw:String(latest?.outstandingKrw ?? ""),
    depositKrw:String(latest?.depositKrw ?? ""), withdrawalKrw:String(latest?.withdrawalKrw ?? ""),
    timing:latest?.timing ?? "", usdExposure:v?.usdExposure ?? latest?.usdExposure ?? null,
    fx:String(v?.fx ?? latest?.fx ?? ""),
  };
}

function amount(raw:string, label:string, places = 2) {
  const text = raw.trim();
  const [whole, decimal = ""] = text.replace(/,/g,"").split(".");
  const units = Number(whole + decimal.padEnd(places,"0"));
  const n = units / 10 ** places;
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text) ||
      decimal.length > places || !Number.isSafeInteger(units) || Math.round(n * 10 ** places) !== units)
    throw Error(label + "에 0 이상의 숫자를 소수점 " + places + "자리 이내로 입력하세요.");
  return n;
}

// Send only the reviewed fields. A server-provided valuation always takes precedence.
export function prepareReview(page:NavPage, draft:NavDraft, confirmed:boolean) {
  const v = page.valuation;
  if (!confirmed) throw Error("입력한 금액과 시점이 증권사 명세와 일치하는지 확인하세요.");
  if (!page.day || !v) throw Error("완료된 계좌 평가를 다시 조회하세요.");
  const navKrw = v.navKrw ?? amount(draft.navKrw,"전체 순자산");
  const feesKrw = amount(draft.feesKrw,"수수료");
  const taxKrw = amount(draft.taxKrw,"세금");
  const outstandingKrw = amount(draft.outstandingKrw,"미반영 비용");
  if (!(navKrw > outstandingKrw)) throw Error("전체 순자산은 미반영 비용보다 커야 합니다.");
  const depositKrw = amount(draft.depositKrw,"입금");
  const withdrawalKrw = amount(draft.withdrawalKrw,"출금");
  const { timing } = draft;
  if (!timing || !Object.hasOwn(timings,timing) || (timing === "none") !== (depositKrw === 0 && withdrawalKrw === 0))
    throw Error("입금액과 출금액에 맞는 입출금 시점을 선택하세요.");
  const usdExposure = v.usdExposure ?? draft.usdExposure;
  if (usdExposure === null) throw Error("달러 자산 보유 여부를 선택하세요.");
  const fx = usdExposure ? v.fx ?? amount(draft.fx,"원·달러 환율",6) : null;
  if (usdExposure && !(fx && fx > 0)) throw Error("1달러당 원화 환율은 0보다 커야 합니다.");
  return { day:page.day, valuationAt:v.at, ...(v.previousAt?{previousAt:v.previousAt}:{}), expectedRevision:page.revision, confirmed:true,
    navKrw, feesKrw, taxKrw, outstandingKrw, depositKrw, withdrawalKrw, timing, usdExposure, fx };
}
