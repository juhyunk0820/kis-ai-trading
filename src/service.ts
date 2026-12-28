import { db, transaction } from './db.ts';
import { credentials, mode } from './config.ts';
import { validPassword } from './auth.ts';
import { audit } from './snapshot.ts';
import { AxError, chat, makeReport } from './ax.ts';
import { currentBroker } from './worker.ts';
import { linkReceipt } from './execution.ts';
import { setOrderControl, restoreBlocked } from './order-control.ts';
import { marketClock } from './market-calendar.ts';
import { decideProposal, liveMandateGaps, MandateError, readMandate, saveMandate, validateMandate } from './mandate.ts';
export { startWorker } from './worker.ts';
export type ActionResult = { status: number; body: unknown };
const error = (status: number, message: string) => ({ status, body: { error: message } });
export async function runAction(
  path: string,
  input: Record<string, unknown>,
  changed: () => void,
  owner = true,
): Promise<ActionResult> {
  if (path === '/api/ax') {
    if (typeof input.question !== 'string' || !input.question.trim() || input.question.length > 3000)
      return error(400, '질문을 1~3,000자로 입력하세요.');
    try {
      return { status: 200, body: await chat(input.question.trim(), owner, input.threadId, input.requestId, input.context) };
    } catch (e) {
      if (e instanceof AxError) return error(e.status, e.message);
      throw e;
    } finally { changed(); }
  }
  if (path === '/api/report-times') {
    const t = input.times;
    if (!Array.isArray(t) || !t.every((x) => typeof x === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x)))
      return error(400, '한국 시간 HH:mm 형식으로 입력하세요.');
    const times = [...new Set(t)].sort();
    await db.query('UPDATE settings SET report_times=$1,settings_version=settings_version+1', [
      JSON.stringify(times),
    ]);
    await audit('reports.schedule', times.join(', '));
  } else if (path === '/api/report') {
    if (mode !== 'fixture' && !(await credentials()).openai) return error(409, 'OpenAI 키 등록 대기');
    const id = await makeReport();
    changed();
    return { status: 201, body: { id, ok: true } };
  } else if (path === '/api/control') {
    if (!owner) return error(403, '오너 로그인이 필요합니다.');
    const action=input.action;
    if(action!=='pause'&&action!=='resume'&&action!=='halt'&&action!=='unhalt')return error(400,'운용 명령을 확인하세요.');
    if(mode==='live'&&(action==='resume'||action==='unhalt')&&!await validPassword(input.password))
      return error(403,'실전 운용 재개와 비상 정지 해제에는 오너 비밀번호가 필요합니다.');
    const issue=await setOrderControl(action,input.expectedVersion,mode,mode);
    if(issue)return error(409,issue);
  } else if (path === '/api/mandate') {
    if (!owner) return error(403, '오너 로그인이 필요합니다.');
    if (mode === 'live' && !(await validPassword(input.password))) return error(403, '실전 위임 한도는 오너 비밀번호로 바꿉니다.');
    try {
      const saved = await saveMandate(input.expectedVersion, validateMandate(input));
      changed();
      return { status: 200, body: saved };
    } catch (e) {
      if (e instanceof MandateError) return error(e.status, e.message);
      throw e;
    }
  } else if (path === '/api/autonomous-live') {
    // 실전 자율 운용: live autonomous orders go out without per-order approval, inside the mandate.
    if (!owner) return error(403, '오너 로그인이 필요합니다.');
    if (mode !== 'live') return error(409, '별도로 배포된 실전 환경에서만 가능합니다.');
    if (typeof input.enabled !== 'boolean' || !(await validPassword(input.password)))
      return error(403, '오너의 비밀번호 재확인이 필요합니다.');
    const problem = await transaction(async (c) => {
      const s = (await c.query('SELECT live_enabled FROM settings FOR UPDATE')).rows[0];
      if (input.enabled) {
        if((await c.query('SELECT FROM recovery_guard WHERE released_at IS NULL')).rowCount)return restoreBlocked;
        if (!s.live_enabled) return '실전 거래를 먼저 활성화하세요.';
        const gaps = liveMandateGaps(await readMandate(c));
        if (gaps.length) return '실전 자율 운용 전에 위임 한도를 정하세요: ' + gaps.join(', ');
      }
      await c.query('UPDATE settings SET autonomous_live=$1,settings_version=settings_version+1', [input.enabled]);
      await c.query('INSERT INTO activity(action,detail) VALUES($1,$2)', [input.enabled ? 'autonomous.live.on' : 'autonomous.live.off', '오너 확인']);
      return null;
    });
    if (problem) return error(409, problem);
  } else if (path === '/api/proposals') {
    // 한도를 넘은 자율 주문: the owner accepts it (then it is a directed order) or dismisses it.
    if (!owner) return error(403, '오너 로그인이 필요합니다.');
    if (typeof input.candidateId !== 'string' || !['accept', 'dismiss'].includes(String(input.decision)))
      return error(400, '제안과 결정을 확인하세요.');
    const accept = input.decision === 'accept';
    if (accept && mode === 'live' && !(await validPassword(input.password))) return error(403, '실전 주문은 오너 비밀번호로 확인합니다.');
    const problem = await decideProposal(input.candidateId, accept, new Date(), '설정 화면',{expectedVersion:input.expectedVersion});
    if (problem) return error(409, problem);
  } else if (path === '/api/live-enable' || path === '/api/live-disable') {
    if(!owner)return error(403,'오너 로그인이 필요합니다.');
    if (mode !== 'live') return error(409, '별도로 배포된 실전 환경에서만 가능합니다.');
    const enabled = path === '/api/live-enable';
    if(enabled&&(await db.query('SELECT FROM recovery_guard WHERE released_at IS NULL')).rowCount)return error(409,restoreBlocked);
    if (!(await validPassword(input.password)) || (enabled && input.confirm !== true))
      return error(403, '오너의 비밀번호 재확인이 필요합니다.');
    if (enabled) {
      const k = await credentials();
      if (!k.kis || !k.openai) return error(409, '실전 KIS 및 OpenAI 자격 등록 대기');
    }
    await transaction(async (c) => {
      await c.query('UPDATE settings SET running=false,live_enabled=$1,autonomous_live=false,settings_version=settings_version+1', [
        enabled,
      ]);
      await c.query('DELETE FROM live_approvals');
      await c.query('INSERT INTO activity(action,detail) VALUES($1,$2)', [
        enabled ? 'live.enable' : 'live.disable',
        '오너 확인',
      ]);
    });
  } else if (path === '/api/approve') {
    if(!owner)return error(403,'오너 로그인이 필요합니다.');
    if (mode !== 'live') return error(409, '실전 후보 전용 승인입니다.');
    if (!(await validPassword(input.password))) return error(403, '오너 비밀번호를 확인하세요.');
    const {
      rows: [candidate],
    } = await db.query(
      `SELECT c.market,c.trading_date::text AS day,s.live_enabled,(c.origin='strategy' AND c.side='buy' AND c.ai_gate='stopped') AS gated
       FROM candidates c CROSS JOIN settings s WHERE c.id=$1 AND NOT s.halted
       AND NOT EXISTS(SELECT FROM recovery_retired_candidates WHERE candidate_id=c.id)`,
      [input.candidateId],
    );
    if (!candidate || !candidate.live_enabled) return error(409, '활성화된 실전 후보를 확인하세요.');
    // tradeSession never sends these; an approval would do nothing.
    if (candidate.gated) return error(409, 'AI 재량 매수 정지로 기록만 남긴 후보라 승인할 수 없습니다.');
    const session = marketClock(candidate.market, new Date());
    if (candidate.day !== session.date || !['pre', 'open'].includes(session.phase))
      return error(409, '이 후보의 승인 가능 시간이 지났습니다.');
    const result=await db.query(`INSERT INTO live_approvals(candidate_id,expires_at)
      SELECT $1,$2 FROM settings WHERE NOT halted AND live_enabled AND settings_version::text=$3 FOR SHARE
      ON CONFLICT(candidate_id) DO UPDATE SET approved_at=now(),expires_at=excluded.expires_at`,
      [input.candidateId, session.close,input.expectedVersion]);
    if(!result.rowCount)return error(409,'운용 설정이 바뀌었습니다. 현재 상태와 후보를 다시 확인하세요.');
    await audit('order.approved', String(input.candidateId));
  } else if (path === '/api/cashflow') {
    if (!owner) return error(403,'오너 로그인이 필요합니다.');
    if (mode === 'paper') return error(409,'AI 판단 평가의 일별 명세에서 수수료와 입출금 시점을 함께 확인하세요.');
    if (mode === 'fixture') return error(409, '합성 데이터에는 입출금을 기록할 수 없습니다.');
    if (
      typeof input.day !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(input.day) ||
      typeof input.netKrw !== 'number' ||
      !Number.isFinite(input.netKrw)
    )
      return error(400, '평가일과 입출금 순액을 확인하세요.');
    const found = await db.query(
      "SELECT 1 FROM valuations WHERE (as_of AT TIME ZONE 'Asia/Seoul')::date=$1::date LIMIT 1",
      [input.day],
    );
    if (!found.rowCount) return error(400, '해당 날짜의 계좌 평가가 없습니다.');
    await db.query(
      'INSERT INTO returns_ledger(day,external_krw) VALUES($1,$2) ON CONFLICT(day) DO UPDATE SET external_krw=excluded.external_krw,reviewed_at=now()',
      [input.day, input.netKrw],
    );
    await audit('cashflow.reviewed', input.day + ' ' + input.netKrw + ' KRW');
  } else if (path === '/api/reconcile') {
    if (typeof input.orderId !== 'string' || typeof input.brokerId !== 'string' || !input.brokerId.trim())
      return error(400, '내부 주문과 KIS 주문번호가 필요합니다.');
    const gw = currentBroker();
    if (!gw || mode === 'fixture') return error(409, 'KIS 연결 대기');
    if (!(await validPassword(input.password))) return error(403, '오너의 재확인이 필요합니다.');
    if (!(await linkReceipt(gw, input.orderId, input.brokerId.trim())))
      return error(409, 'KIS에 정확히 일치하는 주문이 없습니다.');
  } else return error(404, '등록되지 않은 기능입니다.');
  changed();
  return { status: 200, body: { ok: true } };
}
