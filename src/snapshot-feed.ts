// 화면 변경 알림. 서버 작업 루프는 차례마다 "바뀌었을 수 있음"을 알리는데, 그때마다 열린 화면이 전체 스냅샷을 다시 받으면
// 바뀐 것이 없어도 DB 조회와 전송이 반복된다. 그래서 루프의 알림은 스냅샷 내용(과 새 알림 이벤트)이 실제로 달라졌을 때만 화면에 보낸다.
// 화면이 같은 순간에 여러 개 요청해도 스냅샷은 한 번만 계산해 나눠 쓴다.
import { createHash } from 'node:crypto';
import { db } from './db.ts';
import { snapshot } from './snapshot.ts';

type Snap = Awaited<ReturnType<typeof snapshot>>;
const shareMs = 1000;
let shared: { at: number; value: Promise<Snap> } | null = null;

/** The snapshot, computed once for requests that arrive within a second of each other. */
export function sharedSnapshot(): Promise<Snap> {
  const now = Date.now();
  if (shared && now - shared.at < shareMs) return shared.value;
  const value = snapshot();
  shared = { at: now, value };
  value.catch(() => { if (shared?.value === value) shared = null; });
  return value;
}
/** Forget the shared snapshot, so the next request reads the database again (after the owner changed something). */
export function dropSharedSnapshot() { shared = null; }

/**
 * What screens can see, minus fields that change on every worker turn without meaning anything new
 * (each worker_state row's updatedAt). The 30-second checkpoint refresh on screens still picks those up.
 */
export function fingerprint(s: Snap, lastEvent: string | null): string {
  const stable = { ...s, state: (s.state as { key: string; value: unknown }[]).map(({ key, value }) => ({ key, value })) };
  return createHash('sha256').update(JSON.stringify(stable)).update('|' + (lastEvent ?? '')).digest('hex');
}

let last: string | null = null;
/** True when the screens' view changed since the last call that returned true (or on the first call). */
export async function snapshotChanged(): Promise<boolean> {
  dropSharedSnapshot();
  const [s, ev] = await Promise.all([sharedSnapshot(), db.query('SELECT max(id)::text AS id FROM app_events')]);
  const next = fingerprint(s, ev.rows[0]?.id ?? null);
  if (next === last) return false;
  last = next;
  return true;
}
/** Screens disconnected: the next check notifies whatever it finds. */
export function resetFingerprint() { last = null; }
