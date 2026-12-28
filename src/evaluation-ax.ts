import type { AxTool } from './ax-registry.ts';
import { formula, horizons, summarize, type EvaluatedDecision } from './evaluation.ts';
import type { Kind, Market } from './evaluation-types.ts';
import type { currentEvaluation } from './evaluation-service.ts';

type Query = {
  market?: Market; symbol?: string; kind?: Kind; from?: string; to?: string;
  horizon?: '1'|'5'|'20'; sold_loss_after_drop?: boolean; offset?: number; revision?: string;
};
const dateField = { type:'string', pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$', description:'판단일 기준 거래소 현지 날짜 YYYY-MM-DD, 양 끝 포함' } as const;
function validDay(day: string) {
  const utc = new Date(day + 'T00:00:00Z');
  return Number.isFinite(+utc) && utc.toISOString().slice(0,10) === day;
}

function detail(d: EvaluatedDecision, index: number) {
  const l = d.levels[index];
  return {
    id:d.id, day:d.day, market:d.market, symbol:d.symbol, name:d.name.slice(0,60), kind:d.kind, side:d.side,
    reason:d.reason?.slice(0,180) ?? null, evidence:d.evidence.slice(0,3).map(e => e.slice(0,80)),
    model:d.model?.slice(0,80) ?? null, promptVersion:d.prompt?.slice(0,80) ?? null, strategyVersion:d.strategy,
    proposedQty:d.proposed, allowedQty:d.allowed, blocked:d.blocked?.slice(0,100) ?? null,
    decisionRef:d.decisionRef, executionState:d.executionState, executionIssue:d.executionIssue,
    observationRef:d.order?.observationRef??null, observedAt:d.order?.observedAt??null,
    orderStatus:d.order?.status ?? null,
    accepted:d.executionState==='unconfirmed'?null:d.order?.receipt ?? null,
    filledQty:d.executionState==='unconfirmed'?null:d.order?.filled ?? null,
    currency:d.market==='US'?'USD':'KRW', averageFill:d.avg, realizedBeforeCosts:d.realized,
    evaluatedOn:l.day, state:l.state, stockPct:l.stockPct, benchmark:d.benchmark, indexPct:l.indexPct,
    directionalExcessPp:l.relative, directionalFillPct:l.mark,
  };
}

export const evaluationToolName = 'evaluations_review';

export function evaluationTool(load: typeof currentEvaluation): AxTool<Query> {
  return {
    name:evaluationToolName, ownerOnly:true, ownerChatOnly:true,
    description:'장전 AI 매수·매도·보류의 근거와 판단일 포함 1·5·20거래일 성과, 체결과 매도 손익을 검증본에서 확인합니다. 매도 후 하락했으나 실현손실이 난 사례도 찾을 수 있습니다.',
    input:{type:'object',additionalProperties:false,properties:{
      market:{type:'string',enum:['KR','US']},
      symbol:{type:'string',pattern:'^[a-zA-Z0-9.-]{1,12}$',description:'종목 코드 또는 미국 티커'},
      kind:{type:'string',enum:['buy','sell','hold','market_hold','unselected','invalid'],description:'hold는 명시한 종목 보류, market_hold는 시장 보류'},
      from:dateField, to:dateField,
      horizon:{type:'string',enum:['1','5','20'],description:'판단일을 포함한 거래일 수. 기본 5'},
      sold_loss_after_drop:{type:'boolean',description:'매도 체결가보다 평가 종가가 낮고 비용 차감 전 실현손익이 음수인 사례만 조회'},
      offset:{type:'integer',minimum:0,maximum:1000000,description:'다음 쪽 조회 시 직전 응답의 nextOffset'},
      revision:{type:'string',pattern:'^[a-f0-9]{64}$',description:'후속 조회 시 직전 응답의 revision을 유지'},
    }},
    async run(q,ctx) {
      if (!ctx.owner || !ctx.ownerChat) return {error:'오너 대화에서만 조회할 수 있습니다.'};
      if ((q.from && !validDay(q.from)) || (q.to && !validDay(q.to)) || (q.from && q.to && q.from>q.to))
        return {error:'처음과 마지막 판단일을 확인하세요.'};
      if (q.offset && !q.revision) return {error:'다음 쪽에는 직전 평가본의 revision이 필요합니다.'};
      const data = await load().catch(() => null);
      if (!data || data.result.mode !== ctx.mode || data.result.formula!==formula)
        return {error:'이 계좌에서 확인할 수 있는 평가본이 없습니다. 성과와 주문 유무는 미확정입니다.'};
      const {revision,result,stale} = data;
      if (q.revision && q.revision!==revision) return {error:'평가본이 변경됐습니다. 이전 수치와 합치지 말고 첫 쪽부터 다시 조회하세요.'};
      const h = Number(q.horizon ?? '5') as 1|5|20;
      const index = horizons.indexOf(h);
      const scope = result.records.filter(r =>
        (!q.market || r.market===q.market) && (!q.symbol || r.symbol===q.symbol.toUpperCase()) &&
        (!q.kind || r.kind===q.kind) && (!q.from || r.day>=q.from) && (!q.to || r.day<=q.to));
      const automatic = scope.filter(r => !r.legacy && !r.order?.directed);
      const rows = q.sold_loss_after_drop ? automatic.filter(r =>
        r.kind==='sell' && r.realized!==null && r.realized<0 && (r.levels[index].mark ?? 0)>0) : automatic;
      const offset = q.offset ?? 0;
      const records = rows.slice(offset,offset+5).map(r => detail(r,index));
      // Keep a complete JSON response within the supervisor's 12k character limit.
      while (records.length>1 && JSON.stringify(records).length>9000) records.pop();
      const next = offset + records.length;
      return {
        revision, formula:result.formula, asOf:result.asOf, mode:result.mode, stale,
        sourceLabel:'AI 매매 판단 평가 · '+result.asOf+' · '+result.formula+' · '+revision.slice(0,12)+(stale?' · 이전 검증본':''),
        scope:'AI 자동 판단만 집계. 과거 불완전 기록과 오너 지시 제외. 거래소 현지 판단일 기준, 판단일 포함.',
        range:{first:rows.at(-1)?.day ?? null,last:rows[0]?.day ?? null}, horizon:h,
        excludedLegacy:scope.filter(d=>d.legacy).length, excludedDirected:scope.filter(d=>!d.legacy && d.order?.directed).length,
        ...(q.sold_loss_after_drop ? { salesWithoutBothMetrics:automatic.filter(d =>
          d.kind==='sell' && (d.realized===null || d.levels[index].mark===null)).length } : {}),
        total:rows.length, nextOffset:next<rows.length?next:null, summary:summarize(rows,h),
        interpretation:'mean·median은 지수 대비 방향별 초과 성과(%p), mark는 체결가 기준 방향 성과(%) 평균입니다. 매도 후 하락은 양수이며 비용 차감 전 실현손익과 다릅니다. 시장·종목 보류는 관찰만 합니다. 미선정은 보류가 아닙니다.',
        caveat:(stale?'최신 평가가 지연되어 이전 검증본을 사용합니다. ':'')+
          'null은 미확정 또는 해당 없음입니다. 표본과 누락 건수를 함께 밝히고, 일부 상세를 전체 성과로 해석하거나 주문 여부를 추정하지 마세요.',
        records,
      };
    },
  };
}
