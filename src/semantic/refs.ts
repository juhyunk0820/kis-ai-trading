// 앱 데이터 이해 계층: 참조(ref). 앱 안의 한 건을 가리키는 짧은 문자열 `종류:id`.
// 화면·AX·외부 AI(MCP)가 같은 ref를 주고받는다. app_events.subject와 지식 저장소(kb_docs.id)가 이미 쓰던 형식과 같다.
// 종목만 `stock:시장:코드`(예: stock:KR:005930)로 시장을 함께 적는다.

export const refKinds = ['stock', 'signal', 'strategy', 'intent', 'candidate', 'proposal', 'order', 'journal', 'report', 'news', 'disclosure', 'chat', 'event'] as const;
export type RefKind = (typeof refKinds)[number];
export type Ref = { kind: RefKind; id: string; market?: 'KR' | 'US' };

const numeric = new Set<RefKind>(['signal', 'strategy', 'intent', 'journal', 'chat', 'event']);
const idPattern = /^[A-Za-z0-9._:-]{1,80}$/;
/** Stock codes as the universe stores them: 005930, AAPL, BRK-B, BF.B. */
export const symbolPattern = /^[A-Z0-9][A-Z0-9.-]{0,11}$/;

/** Reads `kind:id` (or `stock:KR:005930`). Returns null for anything else, so callers can answer with a sentence. */
export function parseRef(raw: unknown): Ref | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  const at = text.indexOf(':');
  if (at < 1) return null;
  const kind = text.slice(0, at) as RefKind;
  const id = text.slice(at + 1);
  if (!(refKinds as readonly string[]).includes(kind) || !idPattern.test(id)) return null;
  if (kind === 'stock') {
    const m = /^(KR|US):(.+)$/.exec(id);
    return m && symbolPattern.test(m[2]) ? { kind, id: m[2], market: m[1] as 'KR' | 'US' } : null;
  }
  if (numeric.has(kind) && !/^\d{1,18}$/.test(id)) return null;
  return { kind, id };
}

export function formatRef(ref: Ref): string {
  return ref.kind === 'stock' ? `stock:${ref.market}:${ref.id}` : `${ref.kind}:${ref.id}`;
}
export const ref = (kind: RefKind, id: string | number, market?: string) =>
  kind === 'stock' ? `stock:${market}:${id}` : `${kind}:${id}`;
