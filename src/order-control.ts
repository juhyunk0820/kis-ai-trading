import {credentials, type Mode} from './config.ts';
import {transaction} from './db.ts';

type Control='halt'|'unhalt'|'pause'|'resume';
export const restoreBlocked='복원 후 계좌 대사와 오너의 재개 승인을 먼저 완료하세요.';

/** The API and AX call this after owner verification. A stop must work from an old client.
 * A release must match the settings seen when confirmation opened, not the latest UI refresh. */
export async function setOrderControl(action:Control, version:unknown, account:Mode, detail:string) {
  const enable=action==='unhalt'||action==='resume';
  const conflict='운용 설정이 변경됐습니다. 최신 앱에서 현재 상태를 확인하고 다시 요청하세요.';
  if(enable&&(typeof version!=='string'||!/^\d{1,19}$/.test(version)))return conflict;
  if(action==='resume'&&account!=='fixture'){
    const keys=await credentials();
    if(!keys.kis||!keys.openai)return 'KIS 및 OpenAI 자격 등록 대기';
  }
  return transaction(async c=>{
    const {rows:[s]}=await c.query(`SELECT halted,live_enabled,settings_version::text AS version,
        EXISTS(SELECT FROM recovery_guard WHERE released_at IS NULL) AS recovering
      FROM settings FOR UPDATE`);
    if(enable&&s.recovering)return restoreBlocked;
    if(enable&&s.version!==version)return conflict;
    if(action==='resume'&&s.halted)return '비상 정지를 먼저 해제하세요.';
    if(action==='resume'&&account==='live'&&!s.live_enabled)return '오너의 실전 활성화가 필요합니다.';
    if(action==='unhalt'&&!s.halted)return conflict;
    if(action==='halt'||action==='unhalt'){
      // Releasing directed orders never resumes autonomous trading. Invalidate old confirmations
      // on both edges, including requests created during the halt.
      await c.query(`UPDATE settings SET halted=$1,running=false,last_halt_at=clock_timestamp(),
        settings_version=settings_version+1`,[action==='halt']);
    }else{
      await c.query('UPDATE settings SET running=$1,settings_version=settings_version+1',[action==='resume']);
    }
    await c.query('INSERT INTO activity(action,detail) VALUES($1,$2)',['worker.'+action,detail]);
    return null;
  });
}
