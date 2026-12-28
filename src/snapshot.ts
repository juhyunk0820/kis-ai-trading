import { db, transaction } from './db.ts';
import { mode, credentials } from './config.ts';
import { portfolioHistory } from './performance.ts';
import { dailySchedule, scheduleText } from './report-schedule.ts';
import { reportListFields } from './report-store.ts';
import { readAutomationStatus } from './automation-status.ts';
import { assetAllocation } from './asset-allocation.ts';
import { formatFeedStatus, marketTape } from './market-tape.ts';
import { readMandate } from './mandate.ts';
import { readFileSync } from 'node:fs';
const release = JSON.parse(readFileSync(new URL('../web/releases.json', import.meta.url), 'utf8')) as {
  version:string; notices:{version:string; date:string; title:string; changes:string[]; summary?:string; tags?:string[]; changeTags?:string[]}[];
};
export async function snapshot() {
  const s = await transaction(async (c) => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const q = async (sql: string) => (await c.query(sql)).rows;
    const [v] = await q('SELECT * FROM valuations ORDER BY as_of DESC LIMIT 1');
    const [settings] = await q('SELECT * FROM settings');
    const series = await q(`SELECT DISTINCT ON ((as_of AT TIME ZONE 'Asia/Seoul')::date) as_of AS at,
      ((as_of AT TIME ZONE 'Asia/Seoul')::date)::text AS day,nav::float8 AS "valueKrw" FROM valuations
      ORDER BY (as_of AT TIME ZONE 'Asia/Seoul')::date,as_of DESC`);
    const cashFlows = await q('SELECT day::text,external_krw::float8 AS cash FROM returns_ledger');
    const returns = portfolioHistory(
      series.map((v) => ({ day: v.day, valueKrw: v.valueKrw })),
      new Map(cashFlows.map((r) => [r.day, r.cash])),
      mode === 'fixture',
    );
    const history = series.map((v, i) => ({ ...v, returnPct: returns[i] })).slice(-365);
    const orders = await q(
      `SELECT o.id,o.symbol,o.side,o.market,o.exchange,o.quantity,o.filled,o.price::float8,o.filled_amount::float8 AS "filledAmount",
        (CASE WHEN o.side='sell' AND o.filled>0 THEN o.filled_amount-o.filled*o.cost_basis END)::float8 AS "realizedGross",
        coalesce(c.name,i.name) AS name,c.origin,c.source,s.name AS "strategyName",
        CASE WHEN c.origin='strategy' AND o.owner_approved_at IS NULL THEN 'autonomous' ELSE 'directed' END AS "orderClass",
        c.id AS "candidateId",o.trading_date::text AS "tradingDate",
        nullif(trim(o.broker_id),'') IS NOT NULL AS receipt,
        o.status,o.created_at AS "createdAt",o.updated_at AS "updatedAt"
        FROM orders o LEFT JOIN candidates c ON c.id=o.candidate_id
          AND (c.market,c.trading_date,c.exchange,c.symbol,c.side)=(o.market,o.trading_date,o.exchange,o.symbol,o.side)
          AND (c.quantity=0 OR c.quantity=o.quantity) AND (c.price IS NULL OR c.price=o.price)
        LEFT JOIN strategies s ON s.id=c.strategy_id
        LEFT JOIN instruments i ON i.market=o.market AND i.symbol=o.symbol
        ORDER BY o.created_at DESC LIMIT 200`,
    );
    const quotes = await q(
      'SELECT symbol,name,market,price::float8,currency,quality,as_of AS "asOf",source_time AS "sourceTime" FROM latest_quotes ORDER BY market,symbol',
    );
    const tape = await marketTape(c, v?.holdings ?? []);
    const candidates = (await c.query(
      `SELECT c.id,c.symbol,c.name,c.market,c.reason,c.side,c.quantity,c.price::float8,c.evidence,c.origin,c.source,c.strategy_id::text AS "strategyId",s.name AS "strategyName",c.strategy_version AS "strategyVersion",c.feedback_note AS "feedbackNote",c.ai_gate AS "aiGate",c.trading_date::text AS "tradingDate",
         CASE WHEN c.origin='strategy' AND NOT coalesce(a.expires_at>now(),false) THEN 'autonomous' ELSE 'directed' END AS "orderClass",
         CASE WHEN p.candidate_id IS NULL THEN NULL ELSE json_build_object('status',p.status,'code',p.code,'reason',p.reason,'createdAt',p.created_at) END AS proposal
       FROM candidates c LEFT JOIN live_approvals a ON a.candidate_id=c.id LEFT JOIN order_proposals p ON p.candidate_id=c.id
       LEFT JOIN strategies s ON s.id=c.strategy_id
       WHERE c.origin='strategy' OR $1='live' ORDER BY c.created_at DESC LIMIT 100`, [mode],
    )).rows;
    // Titles and status only: screens open a report's body through /api/archive/reports/:id, so the snapshot
    // that every open screen re-reads stays small.
    const reports = await q(
      `SELECT ${reportListFields} FROM reports ORDER BY as_of DESC,id LIMIT 30`,
    );
    const events = await q(
      `SELECT j.id::text,j.order_id AS "orderId",j.occurred_at AS "asOf",j.event,j.detail FROM journal j
       WHERE j.external_order_id IS NULL OR NOT EXISTS (
         SELECT 1 FROM external_order_observations x JOIN orders o
           ON o.market=x.market AND o.trading_date=x.trading_date AND kis_broker_key(o.broker_id)=kis_broker_key(x.broker_id)
           AND (o.branch IS NULL OR x.branch IS NULL OR kis_broker_key(o.branch)=kis_broker_key(x.branch))
           AND o.symbol=x.symbol AND o.side=x.side AND o.quantity=x.quantity AND o.filled>=x.filled
           AND (x.limit_price IS NULL OR o.price=x.limit_price)
         WHERE x.id=j.external_order_id
       ) ORDER BY j.occurred_at DESC,j.id DESC LIMIT 100`,
    );
    const state = await q('SELECT key,value,updated_at AS "updatedAt" FROM worker_state ORDER BY key');
    const automation = await readAutomationStatus(c, {running:settings.running, liveEnabled:settings.live_enabled,
      autonomousLive:settings.autonomous_live, halted:settings.halted, mode}, state,undefined,v?.account_details);
    const mandate = await readMandate(c);
    const reportDelays = await q(`SELECT j.kind,j.period_date::text AS day,j.last_error AS message
      FROM daily_report_jobs j LEFT JOIN reports r ON r.id=j.id CROSS JOIN report_policy p
      WHERE p.enabled AND (p.resume_after IS NULL OR j.scheduled_for>p.resume_after) AND j.last_error IS NOT NULL AND (r.id IS NULL OR r.analysis_status='pending')
      ORDER BY j.scheduled_for DESC,j.kind LIMIT 3`);
    const cash = v?.cash_krw == null ? null : Number(v.cash_krw);
    const nav = v?.nav == null ? null : Number(v.nav);
    const allocation = assetAllocation(v ? {holdings:v.holdings, account_details:v.account_details, fx:v.fx, cash_krw:v.cash_krw} : null);
    const news = await q(
      `SELECT id,market,title,summary,source_url AS url,as_of AS "asOf" FROM research
         WHERE id NOT LIKE 'SBH-%' ORDER BY as_of DESC LIMIT 60`,
    );
    return {
      mode,
      release,
      news,
      accountDetails: v?.account_details ?? {},
      assetAllocation: allocation,
      asOf: v?.as_of ?? null,
      navKrw: nav,
      /** The home value card: the account's net asset value, or the won total of the asset table when the broker gave none. */
      homeValue: homeValue(nav, allocation),
      cashKrw: cash,
      returnPct: returns.at(-1) ?? null,
      valuationNote: v?.note ?? '계좌 자료 대기',
      holdings: v?.holdings ?? [],
      orders,
      quotes,
      tape: { ...tape, feedStatus: formatFeedStatus(state.find(r => r.key === 'quote-feed')) },
      candidates,
      reports,
      history,
      journal: events,
      state,
      automation,
      running: settings.running,
      liveEnabled: settings.live_enabled,
      halted: settings.halted,
      settingsVersion: String(settings.settings_version),
      autonomousLive: settings.autonomous_live,
      mandate,
      reportTimes: settings.report_times,
      /** 대화로 만든 요일별 보고서 일정 (AX 카드로 추가·삭제). */
      reportPlans: (await q('SELECT id::text,time,weekdays::int[] AS weekdays,title FROM report_schedules ORDER BY time,id'))
        .map((p) => ({ id: p.id as string, text: scheduleText(p as { time: string; weekdays: number[]; title: string }) })),
      scheduledReportsEnabled: (await q('SELECT enabled FROM report_policy WHERE singleton'))[0].enabled as boolean,
      dailySchedule,
      reportDelays,
    };
  });
  const secrets = await credentials();
  return {
    ...s,
    ready: mode === 'fixture' || !!secrets.kis,
    axReady: mode === 'fixture' || !!secrets.openai,
  };
}
export async function audit(action: string, detail: string) {
  await db.query('INSERT INTO activity(action,detail) VALUES($1,$2)', [action, detail]);
}

export function homeValue(nav: number | null, allocation: ReturnType<typeof assetAllocation> | null):
  { krw: number | null; basis: 'nav' | 'assets' | null } {
  if (nav != null) return { krw: nav, basis: 'nav' };
  const krw = allocation?.scope === 'combined' ? allocation.groups.find((g) => g.currency === 'KRW')?.total ?? null : null;
  return krw == null ? { krw: null, basis: null } : { krw, basis: 'assets' };
}
