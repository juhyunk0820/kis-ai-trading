// 앱 데이터 이해 계층: 결과 정리(shaper). 기존 조회 도구의 결과 줄마다 ref와 연결(links)을 붙인다.
// 값은 바꾸지 않고 더하기만 한다. 그래서 AI가 "이 주문의 후보는?"을 다시 찾지 않고 ref로 바로 이어 조회할 수 있다.
import { setResultShaper } from '../ax-registry.ts';
import { parseRef, ref } from './refs.ts';

type Row = Record<string, any>;
const isRow = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);
const stock = (r: Row) => (r.market && r.symbol ? ref('stock', r.symbol, r.market) : null);
const clean = (list: (string | null | undefined | false)[]) => [...new Set(list.filter((x): x is string => typeof x === 'string'))];

/** Per tool: how to name each row and what it links to. */
const rules: Record<string, { rows: (result: any) => unknown; tag: (r: Row) => { ref?: string | null; links: (string | null | undefined | false)[] } }> = {
  orders_recent: { rows: (x) => x, tag: (r) => ({ ref: ref('order', r.id), links: [stock(r)] }) },
  candidates_recent: { rows: (x) => x, tag: (r) => ({ ref: ref('candidate', r.id), links: [stock(r), r.proposalStatus && ref('proposal', r.id)] }) },
  proposals_pending: { rows: (x) => x, tag: (r) => ({ ref: ref('proposal', r.candidateId), links: [ref('candidate', r.candidateId), stock(r)] }) },
  reports_recent: { rows: (x) => x, tag: (r) => ({ ref: ref('report', r.id), links: [] }) },
  report_read: { rows: (x) => (isRow(x) && x.id ? [x] : []), tag: (r) => ({ ref: ref('report', r.id), links: [] }) },
  events_recent: { rows: (x) => x, tag: (r) => ({ ref: ref('event', r.id), links: [parseRef(r.subject) ? r.subject : null] }) },
  strategy_intents: { rows: (x) => x?.intents, tag: (r) => ({ ref: ref('intent', r.id),
    links: [r.signalId && ref('signal', r.signalId), r.strategyId && ref('strategy', r.strategyId), r.candidateId && ref('candidate', r.candidateId), stock(r)] }) },
  strategies_mine: { rows: (x) => x, tag: (r) => ({ ref: ref('strategy', r.id), links: [] }) },
  portfolio_latest: { rows: (x) => x?.holdings, tag: (r) => ({ ref: stock(r), links: [] }) },
};
export const shapedTools = Object.keys(rules);

export function shapeResult(tool: string, result: unknown): unknown {
  const rule = rules[tool];
  if (!rule || !result || (isRow(result) && 'error' in result)) return result;
  const rows = rule.rows(result);
  if (!Array.isArray(rows)) return result;
  for (const r of rows) {
    if (!isRow(r) || 'ref' in r) continue;
    const t = rule.tag(r);
    if (t.ref) r.ref = t.ref;
    const links = clean(t.links);
    if (links.length) r.links = links;
  }
  return result;
}
setResultShaper(shapeResult);
