import { randomInt } from 'node:crypto';
import type pg from 'pg';
import { validPassword } from './auth.ts';
import { mode, production } from './config.ts';
import { atomic } from './db.ts';
import { recordExternal } from './external-orders.ts';
import type { BrokerGateway, BrokerOrder, Holding, Market } from './kis/types.ts';
import { marketClock } from './market-calendar.ts';
import { recordBalance } from './market-data.ts';
import { bindScope, type Reader } from './ontology.ts';

export async function requireIsolatedTarget(c:Reader) {
  const {database,schema} = (await c.query('SELECT current_database() AS database, current_schema() AS schema')).rows[0];
  const isolated = /^recovery_[a-z0-9_]{1,48}$/;
  // Tests use separate schemas on one disposable PostgreSQL server.
  if (schema==='public' ? !isolated.test(database) :
      production || !process.env.TEST_EXTERNAL_DATABASE_URL || !isolated.test(schema))
    throw Error('별도의 격리 DB(recovery_...)를 지정하세요.');
}

/** In the restore transaction, with only application triggers suspended. */
export async function lockRestoredAccount(c:Reader, scope:string, snapshotAt:string) {
  const updated = await c.query(`UPDATE settings SET running=false,halted=true,live_enabled=false,
    autonomous_live=false,last_halt_at=clock_timestamp(),settings_version=settings_version+$1`,[randomInt(1,2**42)]);
  if (updated.rowCount!==1) throw Error('복구 대상의 운용 설정이 없습니다.');
  await c.query(`
    INSERT INTO recovery_retired_candidates SELECT id FROM candidates;
    UPDATE chat_actions SET password_confirmed_at=NULL WHERE password_confirmed_at IS NOT NULL;
    UPDATE chat_actions SET status='cancelled',result='복구 이전 요청',updated_at=now() WHERE status IN ('pending','processing');
    UPDATE chat_action_items SET state='skipped',result='복구 이전 요청' WHERE state IN ('pending','approved','processing');
    UPDATE ax_experiment_grants SET status='cancelled' WHERE status='approved';
    UPDATE order_proposals SET status='dismissed',decided_at=now() WHERE status IN ('pending','accepted');
    UPDATE strategy_proposals SET status='stale',decided_at=now() WHERE status='pending';
    UPDATE strategy_intents SET status='cancelled',note='복구 이전 요청' WHERE status IN ('new','routed','proposed','held');
    UPDATE signals SET status='expired' WHERE status='open';
    UPDATE strategies SET status='paused',updated_at=now() WHERE status='signal';
    UPDATE report_policy SET enabled=false,version=version+1;
    INSERT INTO activity(action,detail) VALUES('recovery.locked','복구 이전 후보와 승인 무효화 · 전략 및 보고서 중지');
  `);
  const guard = await c.query(`INSERT INTO recovery_guard(source_scope,snapshot_at) VALUES($1,$2) RETURNING generation`,
    [scope,snapshotAt]);
  return guard.rows[0].generation as string;
}

// Only the three read methods are accepted. The operator may never resolve an uncertain transmission
// by assuming that an empty outstanding list or missing history means it was cancelled.
type RecoveryReader = Pick<BrokerGateway,'executions'|'balances'> & {paperUsOutstanding():Promise<BrokerOrder[]|undefined>};
const key = (v:string|null) => v?.trim().replace(/^0+(?=\d)/,'') ?? '';
const terminal = new Set(['filled','cancelled','rejected']);
function inventory(holdings:Holding[]) {
  const bySymbol = new Map<string,number>();
  if (!Array.isArray(holdings)) throw Error('보유 잔고 누락');
  for (const h of holdings) {
    const id = h.market+':'+h.symbol;
    if (!['KR','US'].includes(h.market) || !h.symbol || !Number.isSafeInteger(h.quantity) ||
        h.quantity<=0 || bySymbol.has(id)) throw Error('잔고 식별·수량 미확정');
    bySymbol.set(id,h.quantity);
  }
  return bySymbol;
}
async function checkLedger(c:pg.PoolClient, gw:RecoveryReader, market:Market, baseline:Date, end:Date, expected:Map<string,number>) {
  // A fill may have arrived after the valuation but before the backup. Include any
  // older order updated in this interval and count only the cumulative difference.
  const start:string = (await c.query(`SELECT least($2::date,
    (SELECT min(trading_date) FROM orders WHERE market=$1 AND updated_at>$3),
    (SELECT min(trading_date) FROM external_order_observations WHERE market=$1 AND last_seen>$3))::text AS day`,
    [market,marketClock(market,baseline).date,baseline])).rows[0].day;
  const finish = marketClock(market,end).date;
  const from = start.replaceAll('-',''), to = finish.replaceAll('-','');
  const rows = await gw.executions({market,from,to});
  const local = (await c.query(`WITH saved AS (
      SELECT 'app' AS origin,id,trading_date::text AS day,broker_id,branch,symbol,side,quantity,filled,filled_amount,status,created_at
        FROM orders WHERE market=$1 AND trading_date>=$2 AND broker_id IS NOT NULL
      UNION ALL SELECT 'broker',id,trading_date::text,broker_id,branch,symbol,side,quantity,filled,filled_amount,status,first_seen
        FROM external_order_observations WHERE market=$1 AND trading_date>=$2)
    SELECT s.*,s.created_at<=$3 AS existed,(SELECT h.filled FROM report_order_states h
      WHERE h.origin=s.origin AND h.order_id=s.id AND h.observed_at<=$3
      ORDER BY h.observed_at DESC,h.sequence DESC LIMIT 1) AS prior FROM saved s`,[market,start,baseline])).rows;
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.market!==market || !/^\d{8}$/.test(r.tradingDate) || r.tradingDate<from || r.tradingDate>to ||
        !['buy','sell'].includes(r.side) || r.originalOrderId || (r.remainingQuantity!=null && r.remainingQuantity!==0) ||
        !terminal.has(r.status) || !key(r.brokerOrderId) || !Number.isSafeInteger(r.orderedQuantity) ||
        r.orderedQuantity<1 || !Number.isSafeInteger(r.filledQuantity) || r.filledQuantity<0 ||
        r.filledQuantity>r.orderedQuantity || (r.status==='filled')!==(r.filledQuantity===r.orderedQuantity) ||
        (r.status==='rejected' && r.filledQuantity!==0) || (r.filledQuantity>0 && !(Number(r.filledAmount)>0)))
      throw Error('복구 구간 주문의 수량·상태가 미확정입니다.');
    const day = r.tradingDate.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
    const id = day+':'+key(r.brokerOrderId);
    if (seen.has(id)) throw Error('복구 구간 주문 식별이 중복됩니다.');
    seen.add(id);
    const index = local.findIndex(o=>o.day===day && key(o.broker_id)===key(r.brokerOrderId));
    const prior = index<0 ? null : local[index];
    const previous = Number(prior?.prior ?? 0);
    if ((prior?.existed && prior.prior==null) || !Number.isSafeInteger(previous) || previous<0 || previous>r.filledQuantity)
      throw Error('잔고 시점의 누적 체결 수량이 미확정입니다.');
    const symbol = market+':'+r.symbol;
    expected.set(symbol,(expected.get(symbol) ?? 0)+(r.side==='buy'?1:-1)*(r.filledQuantity-previous));
    if (index<0) {
      // A later unlinked receipt is evidence, not permission to retransmit the backed-up candidate.
      await recordExternal(c,r,day);
      continue;
    }
    const [o] = local.splice(index,1);
    if (key(o.branch)!==key(r.branch) || o.symbol!==r.symbol || o.side!==r.side || o.status!==r.status ||
        Number(o.quantity)!==r.orderedQuantity || Number(o.filled)!==r.filledQuantity ||
        Number(o.filled_amount)!==Number(r.filledAmount)) throw Error('복구 구간의 저장된 주문과 증권사 원장이 다릅니다.');
  }
  if (local.length) throw Error('복구 구간의 증권사 원장에 주문이 누락되었습니다.');
  return {market,from,to,observed:rows.length};
}

function offHours(time:Date) {
  for (const market of ['KR','US'] as const) {
    if (!['post','closed'].includes(marketClock(market,time).phase)) throw Error('양 시장의 장외 시간에만 복구를 확인할 수 있습니다.');
  }
}
export async function releaseRecoveredPaper(pool:pg.Pool, gw:RecoveryReader, generation:string, password:string,
  clock=()=>new Date()) {
  if (mode!=='paper' || !await validPassword(password)) throw Error('모의계좌 오너 비밀번호 확인이 필요합니다.');
  return atomic(pool,async raw=>{
    const c = raw as pg.PoolClient;
    await requireIsolatedTarget(c);
    const guard = (await c.query('SELECT * FROM recovery_guard WHERE released_at IS NULL FOR UPDATE')).rows[0];
    if (!guard || guard.generation!==generation) throw Error('미해제 상태의 복구 세대를 확인하세요.');
    if (guard.source_scope!==await bindScope(c)) throw Error('복구 계좌가 다릅니다.');
    if (!(await c.query('SELECT pg_try_advisory_xact_lock(4172510) AS ok')).rows[0].ok)
      throw Error('복구 대상의 워커를 먼저 중지하세요.');
    const at = clock();
    offHours(at);
    if (+guard.snapshot_at>+at) throw Error('백업 기준 시각을 확인하세요.');
    const base = (await c.query(`SELECT as_of,holdings,account_details FROM valuations ORDER BY as_of DESC LIMIT 1`)).rows[0];
    if (!base || +base.as_of>+guard.snapshot_at || base.account_details?.mode!=='paper') throw Error('복구 직전 모의 잔고가 없습니다.');
    const expected = inventory(base.holdings);
    const ledger = [];
    for (const market of ['KR','US'] as const) ledger.push(await checkLedger(c,gw,market,base.as_of,at,expected));
    if ((await gw.paperUsOutstanding())?.length!==0) throw Error('미국 미체결 주문을 확인하세요.');
    if ((await c.query(`SELECT 1 FROM orders WHERE status NOT IN ('not_sent','filled','rejected','cancelled')
      UNION ALL SELECT 1 FROM external_order_observations WHERE classification<>'external'
        OR status NOT IN ('filled','rejected','cancelled') LIMIT 1`)).rowCount)
      throw Error('미확정 주문이 있어 복구를 완료할 수 없습니다.');
    const balance = await gw.balances();
    const received = Date.parse(balance.receivedAt), checked = clock();
    offHours(checked);
    for (const {market,to} of ledger) {
      if (marketClock(market,checked).date.replaceAll('-','')!==to) throw Error('시장 현지 날짜가 변경되었습니다. 대사를 다시 실행하세요.');
    }
    if (balance.mode!=='paper' || !(received>=+at && received<=+checked) || !Number.isFinite(balance.cash.KRW))
      throw Error('복구 이후 계좌 잔고 확인이 필요합니다.');
    const current = inventory(balance.holdings);
    for (const id of new Set([...expected.keys(),...current.keys()]))
      if ((expected.get(id) ?? 0)!==(current.get(id) ?? 0)) throw Error('누적 체결 반영 수량과 증권사 잔고가 다릅니다.');
    await recordBalance(balance,c);
    if (guard.source_scope!==await bindScope(c)) throw Error('복구 계좌가 다릅니다.');
    const receipt = {ledger,baselineAt:base.as_of,balanceAt:balance.receivedAt};
    await c.query('UPDATE recovery_guard SET released_at=clock_timestamp(),receipt=$1',[JSON.stringify(receipt)]);
    await c.query(`INSERT INTO activity(action,detail) VALUES('recovery.released','오너 확인 및 모의 원장 대조 완료 · 정지 유지')`);
    return receipt;
  });
}
