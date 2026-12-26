/** One row per complete KST calendar day, in ascending order. NAV is the broker's
 * whole account in KRW. FX conversions are internal and must never enter externalKrw. */
export type PortfolioInput = Array<{
  day: string;
  navKrw: number | null;
  externalKrw: number | null;
  flowAtEnd: boolean | null;
  usdExposure: boolean | null;
  fx: number | null;
  fxSource: string | null;
  costsIncluded: boolean | null;
  riskFreeDaily: number | null; // decimal return for exactly this interval
}>;

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** All-or-nothing chain for the requested period. The risk-free series is needed
 * only for the non-annualized mean excess return / sample standard deviation. */
export function evaluatePortfolio(input: PortfolioInput) {
  const observations = input.length;
  const unavailable = (reason: string) => ({
    returnPct: null, drawdownPct: null, riskAdjusted: null, days: 0, riskDays: 0, observations, reason,
  });
  if (!observations) return unavailable('완료된 일별 원화 순자산 기록이 없습니다.');
  if (input.some(x => !finite(x.navKrw) || x.navKrw <= 0))
    return unavailable('증권사 계좌 전체의 원화 순자산을 확인할 수 없습니다.');
  if (observations < 2) return unavailable('비교할 원화 순자산 기록이 2일 미만입니다.');

  let priorDay = 0, priorNav = 0, fxSource: string | null = null;
  let wealth = 1, peak = 1, drawdown = 0;
  let mean = 0, sumSquares = 0, riskDays = 0;
  for (const [i, row] of input.entries()) {
    const day = Date.parse(row.day + 'T00:00:00Z');
    if (!finite(day) || new Date(day).toISOString().slice(0, 10) !== row.day || (i && day - priorDay !== 86400000))
      return unavailable('일별 원화 평가일이 누락됐거나 순서가 맞지 않습니다.');
    if (row.usdExposure !== false) {
      if (row.usdExposure !== true) return unavailable(row.day + ' 달러 자산 보유 여부가 미확인입니다.');
      if (!finite(row.fx) || row.fx <= 0 || !row.fxSource?.trim() || (fxSource && fxSource !== row.fxSource))
        return unavailable(row.day + ' 원·달러 환율 또는 동일한 환율 출처를 확인할 수 없습니다.');
      fxSource = row.fxSource;
    }
    if (row.costsIncluded !== true)
      return unavailable(row.day + ' 순자산의 수수료·세금 반영 여부가 미확인입니다.');
    const nav = row.navKrw!;
    if (i) {
      if (!finite(row.externalKrw)) return unavailable(row.day + ' 외부 순입출금 확인이 필요합니다. 0원도 확인 대상입니다.');
      if (row.flowAtEnd === false || (row.externalKrw !== 0 && row.flowAtEnd !== true))
        return unavailable(row.day + ' 입출금 시점과 기말 평가 기준이 맞는지 확인이 필요합니다.');
      const factor = (nav - row.externalKrw) / priorNav;
      wealth *= factor;
      if (factor < 0 || !finite(wealth * 100)) return unavailable(row.day + ' 순자산과 입출금 금액의 대사가 필요합니다.');
      peak = Math.max(peak, wealth);
      drawdown = Math.min(drawdown, wealth / peak - 1);
      if (finite(row.riskFreeDaily) && row.riskFreeDaily > -1) {
        const excess = factor - 1 - row.riskFreeDaily;
        const delta = excess - mean;
        mean += delta / ++riskDays;
        sumSquares += delta * (excess - mean);
      }
    }
    priorDay = day;
    priorNav = nav;
  }
  const days = observations - 1;
  const metrics = { returnPct: (wealth - 1) * 100, drawdownPct: drawdown * 100, days, riskDays, observations };
  if (riskDays !== days) return { ...metrics, riskAdjusted: null, reason: '같은 기간의 일별 무위험 수익률이 누락됐습니다.' };
  if (days < 2) return { ...metrics, riskAdjusted: null, reason: '위험 대비 성과를 비교할 일간 수익률이 2개 미만입니다.' };
  const deviation = Math.sqrt(sumSquares / (days - 1));
  if (!finite(deviation) || deviation <= Number.EPSILON)
    return { ...metrics, riskAdjusted: null, reason: '일별 초과수익률의 표준편차가 0이거나 계산할 수 없습니다.' };
  return { ...metrics, riskAdjusted: mean / deviation, reason: null };
}
