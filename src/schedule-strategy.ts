// 정기 매수 전략을 AX 대화에서 만들고 바로 운용하기: "매일 장이 열리면 삼성전자 1주 사줘" → 카드 한 장.
// 카드를 승인하면 화면에서 하는 일과 같은 순서로 처리한다: 전략 저장 → 백테스트 기록 → 시그널 켜기 → 자동매매 채택 → 다음 장의 매수 시그널.
// 주문 자체는 이 모듈이 내지 않는다. 채택한 전략의 매매 의도는 실행 라우터가 위임 한도·전략 예산 안에서 자율 주문 후보로 바꾼다.
import { db, transaction } from './db.ts';
import { scheduledDay, scheduleText, type Rules, type Schedule } from './backtest.ts';
import { adoptStrategy, isScheduled, modeNames, unadoptStrategy, type AdoptMode } from './adoption.ts';
import { AxActionError, registerActions, registerTools, type AxAction, type AxTool } from './ax-registry.ts';
import { generateSignals, limitAbove, nextSession, scheduleHeadroomPct } from './signals.ts';
import { createStrategy, LabError, listStrategies, readStrategy, runBacktest, updateStrategy } from './strategy-lab.ts';
import { marketClock } from './market-calendar.ts';
import type { Market } from './kis/types.ts';

type Input = { market: Market; symbol: string; every: Schedule['every']; shares?: number; amount?: number; budgetPct: number; mode?: AdoptMode };
const money = (n: number, market: Market) => n.toLocaleString('ko-KR', { maximumFractionDigits: market === 'US' ? 2 : 0 }) + (market === 'US' ? ' USD' : '원');
const tradingDaysPerMonth = { day: 21, week: 4.3, month: 1 } as const;

/** The first session the plan buys in, by the same rule generateSignals applies (previous stored bar, then each session after it). */
export function firstScheduled(market: Market, every: Schedule['every'], lastBar: string, now: Date): string | null {
  let previous = lastBar, at = now;
  for (let k = 0; k < 40; k++) {
    const s = nextSession(market, at);
    if (!s) return null;
    if (scheduledDay(every, previous, s.date)) return s.date;
    previous = s.date; at = new Date(Date.parse(s.close) + 60_000);
  }
  return null;
}

/** Everything the card needs, or the sentence saying why it cannot be made. Reads only. */
export async function planSchedule(i: Input, now = new Date()) {
  if ((i.shares == null) === (i.amount == null)) return '주식 수(shares)와 금액(amount) 중 하나만 정하세요.';
  const plan: Schedule = i.shares != null ? { every: i.every, shares: i.shares } : { every: i.every, amount: i.amount };
  const { rows: [inst] } = await db.query<{ name: string }>('SELECT name FROM instruments WHERE market=$1 AND symbol=$2', [i.market, i.symbol]);
  if (!inst) return (i.market === 'KR' ? '국내' : '미국') + ' 종목 마스터에 ' + i.symbol + '이(가) 없습니다. 종목 코드를 확인하세요.';
  const { rows: [bars] } = await db.query<{ n: number; close: number | null; day: string | null }>(
    `SELECT count(*)::int AS n,(array_agg(close::float8 ORDER BY day DESC))[1] AS close,max(day)::text AS day
     FROM daily_prices WHERE market=$1 AND symbol=$2 AND day >= current_date - 730`, [i.market, i.symbol]);
  if (bars.n < 60 || bars.close == null)
    return inst.name + '의 저장된 일봉이 ' + bars.n + '개라 매수 시그널을 만들 수 없습니다(60개 이상 필요). 과거 일봉을 채운 뒤 다시 요청하세요.';
  const limit = limitAbove(i.market, bars.close);
  const per = plan.shares != null ? plan.shares : Math.floor((plan.amount ?? 0) / limit);
  if (per < 1) return '정한 금액으로는 ' + inst.name + ' 한 주(최근 종가 ' + money(bars.close, i.market) + ')도 살 수 없습니다.';
  const { rows: [used] } = await db.query<{ used: number }>(
    `SELECT coalesce(sum(a.budget_pct),0)::float8 AS used FROM strategy_allocations a JOIN strategies s ON s.id=a.strategy_id WHERE s.market=$1`, [i.market]);
  if (used.used + i.budgetPct > 100)
    return '같은 시장의 채택 전략 예산 합이 100%를 넘습니다(이미 ' + used.used + '% 사용 중). 전략 예산을 ' + Math.max(0, 100 - used.used) + '% 이하로 정하세요.';
  const { rows: [v] } = await db.query<{ nav: number; fx: number | null }>(
    `SELECT nav::float8,fx::float8 FROM valuations WHERE as_of > now() - interval '3 days' AND nav > 0 ORDER BY as_of DESC LIMIT 1`);
  const fx = i.market === 'US' ? v?.fx ?? null : 1;
  const perBuy = per * limit;
  const budget = v && fx ? (v.nav * i.budgetPct) / 100 / fx : null;
  if (budget != null && budget < perBuy)
    return '전략 예산 ' + i.budgetPct + '%(약 ' + money(budget, i.market) + ')로는 한 번 매수분(약 ' + money(perBuy, i.market) + ')도 살 수 없습니다. 예산을 늘려 주세요.';
  const clock = marketClock(i.market, now);
  const first = firstScheduled(i.market, plan.every, bars.day!, now);
  if (!first) return '첫 매수일이 미확정이라 정기 매수 등록을 보류합니다. 거래소 공지와 달력을 확인한 뒤 다시 요청하세요.';
  return { plan, name: inst.name, close: bars.close, closeDay: bars.day!, limit, perBuy, budget, open: clock.phase === 'open' && first === clock.date, session: first,
    perMonth: perBuy * tradingDaysPerMonth[i.every] };
}

/** Saves, tests, switches on and adopts one 정기 매수 strategy, then makes the next session's buy signal. Inside the caller's transaction. */
export async function startSchedule(c: Parameters<typeof createStrategy>[0], i: Input, name: string, now = new Date()) {
  const plan: Schedule = i.shares != null ? { every: i.every, shares: i.shares } : { every: i.every, amount: i.amount };
  const rules: Rules = { version: 1, market: i.market, entry: {}, exit: {}, stopLossPct: null, takeProfitPct: null, maxHoldDays: null, positionPct: 100, schedule: plan };
  const text = scheduleText(plan, i.market);
  const s = await createStrategy(c, { name: (name + ' 정기 매수 · ' + text).slice(0, 80), market: i.market, rules, source: 'owner',
    prompt: name + '(' + i.symbol + ') ' + text + ' 매수. 팔지 않고 모읍니다. AX 대화에서 등록.' });
  // The result card is a record of how the plan would have done; for 정기 매수 its grade does not gate anything.
  try { await runBacktest(c, { strategyId: s.id, symbol: i.symbol, years: 3 }); } catch (e) { if (!(e instanceof LabError)) throw e; }
  await updateStrategy(c, s.id, { status: 'signal', signalSymbols: [i.symbol] });
  const allocation = await adoptStrategy(c, s.id, { mode: i.mode ?? 'auto', budgetPct: i.budgetPct, maxPositions: 1 });
  const signals = await generateSignals(c, i.market, now, s.id);
  const { rows: [intent] } = await c.query<{ tradingDate: string; quantity: number | null }>(
    `SELECT trading_date::text AS "tradingDate",quantity FROM strategy_intents WHERE strategy_id=$1 ORDER BY id DESC LIMIT 1`, [s.id]);
  return { strategy: await readStrategy(c, s.id), allocation, signals, intent: intent ?? null };
}

const startAction: AxAction<Input> = {
  name: 'strategy_schedule_start',
  description: '정기 매수 전략(예: 매일 장이 열리면 삼성전자 1주, 매주 10만원어치, 매월 첫 거래일 5주)을 만들고 바로 자동매매에 채택합니다. ' +
    '정해진 날 개장 때 전날 종가보다 ' + scheduleHeadroomPct + '% 높은 지정가로 사서 계속 모으고(매도 규칙 없음), 전략 예산(계좌 평가액 %)을 다 쓰면 멈추고 제안 카드로 남깁니다. ' +
    '자동(auto)은 위임 한도 안에서 건별 승인 없이 주문하고, 알림(alert)은 매번 제안 카드로 확인받습니다. ' +
    '오너가 반복·정기 매수를 "실행해", "해줘"처럼 요청하면 이 카드를 만든다. 예산을 말하지 않았으면 한 달 매수액의 서너 배가 들어가는 작은 %를 제안하고 카드에서 확인받는다.',
  input: { type: 'object', properties: {
    market: { type: 'string', enum: ['KR', 'US'] },
    symbol: { type: 'string', pattern: '^[0-9A-Z.]{1,12}$', description: '종목 코드. 국내 6자리(삼성전자 005930), 미국 티커' },
    every: { type: 'string', enum: ['day', 'week', 'month'], description: 'day=매 거래일, week=매주 첫 거래일, month=매월 첫 거래일' },
    shares: { type: 'integer', minimum: 1, maximum: 100000, description: '한 번에 살 주식 수. amount와 둘 중 하나만' },
    amount: { type: 'number', minimum: 1, maximum: 10000000000, description: '한 번에 살 금액(원 또는 USD). shares와 둘 중 하나만' },
    budgetPct: { type: 'number', minimum: 0.1, maximum: 100, description: '이 전략이 쓸 수 있는 총액, 계좌 평가액 대비 %' },
    mode: { type: 'string', enum: ['auto', 'alert'], description: '기본 auto' } },
    required: ['market', 'symbol', 'every', 'budgetPct'], additionalProperties: false },
  moneyMoving: true,
  draft: async (i) => {
    const p = await planSchedule(i);
    if (typeof p === 'string') return p;
    const mode = i.mode ?? 'auto';
    const when = p.open ? '지금 장이 열려 있어 오늘 바로 첫 매수를 내고, 다음 거래일부터는 개장 때 삽니다.'
      : '첫 매수는 ' + p.session + ' 개장 때입니다.';
    return { title: '정기 매수 · ' + p.name + ' ' + scheduleText(p.plan, i.market), confirmLabel: '승인 · 전략 만들고 실행', expiresSec: 300,
      description: p.name + '(' + i.symbol + ') ' + scheduleText(p.plan, i.market) + ' 매수합니다. 지정가는 전날 종가 +' + scheduleHeadroomPct +
        '%(최근 종가 ' + money(p.close, i.market) + ', ' + p.closeDay + ' 기준 ' + money(p.limit, i.market) + ')라 ' +
        '한 번에 ' + money(p.perBuy, i.market) + ' 이하, 한 달 약 ' + money(p.perMonth, i.market) + '입니다. ' +
        '팔지 않고 모읍니다. 전략 예산 계좌 평가액의 ' + i.budgetPct + '%' + (p.budget != null ? '(약 ' + money(p.budget, i.market) + ')' : '') +
        '를 다 쓰면 더 사지 않고 제안 카드로 남깁니다. ' +
        (mode === 'auto' ? '매번 건별 승인 없이 자율 주문으로 나가고, 위임 한도·자율 일시중지·비상 정지를 그대로 따릅니다. ' : '매번 제안 카드로 올라오고, 확인해야 주문이 나갑니다. ') +
        when + ' 전략 보관함에 저장되고 언제든 멈출 수 있습니다.' };
  },
  execute: async (i) => {
    try {
      const p = await planSchedule(i);
      if (typeof p === 'string') throw new AxActionError(p);
      const out = await transaction((c) => startSchedule(c, i, p.name));
      const first = out.intent ? out.intent.tradingDate + ' 장에 ' + (out.intent.quantity ?? '') + '주 매수 의도를 만들었습니다' : '다음 장 마감 뒤 첫 매수 시그널을 만듭니다';
      return '전략 "' + out.strategy.name + '"을 만들고 ' + modeNames[out.allocation!.mode] + '으로 채택했습니다(예산 ' + out.allocation!.budgetPct + '%). ' + first + '.';
    } catch (e) { if (e instanceof LabError) throw new AxActionError(e.message); throw e; }
  },
};

const stopAction: AxAction<{ strategyId: string }> = {
  name: 'strategy_stop',
  description: '전략의 자동매매 채택을 풀고 시그널을 끕니다(예: 정기 매수 그만). 처리 전 매매 의도는 취소되고, 이미 산 종목은 팔지 않습니다.',
  input: { type: 'object', properties: { strategyId: { type: 'string', pattern: '^[0-9]{1,18}$' } }, required: ['strategyId'], additionalProperties: false },
  moneyMoving: false,
  draft: async (i) => {
    const s = await readStrategy(db, i.strategyId).catch(() => null);
    if (!s) return '전략을 찾을 수 없습니다.';
    if (!s.allocation && s.status !== 'signal') return s.name + '은(는) 이미 꺼져 있습니다.';
    return { title: s.name + ' 멈추기', confirmLabel: '멈추기', expiresSec: 300,
      description: (s.allocation ? '자동매매 채택을 풀고 ' : '') + '시그널을 끕니다. 아직 주문이 되지 않은 매매 의도는 취소하고, 이미 보유한 종목은 그대로 둡니다. 증권사로 전송을 시작한 주문은 되돌리지 않습니다.' };
  },
  execute: async (i) => {
    const out = await transaction(async (c) => {
      const r = await unadoptStrategy(c, i.strategyId);
      const s = await readStrategy(c, i.strategyId);
      if (s.status === 'signal') await updateStrategy(c, i.strategyId, { status: 'paused' });
      return { ...r, name: s.name };
    });
    return out.name + ' 전략을 멈췄습니다.' + (out.cancelled ? ' 처리 전 매매 의도 ' + out.cancelled + '건을 취소했습니다.' : '');
  },
};
registerActions(startAction, stopAction);

const strategiesTool: AxTool<{ market?: Market }> = {
  name: 'strategies_mine',
  description: '전략 보관함의 전략 목록: id, 이름, 시장, 상태(draft·verified·signal·paused), 정기 매수 여부와 내용, 채택(실행 방식·예산), 최근 백테스트 등급. 전략을 채택·정지하거나 "내 전략 뭐 돌고 있어?"에 씁니다.',
  input: { type: 'object', properties: { market: { type: 'string', enum: ['KR', 'US'] } }, additionalProperties: false },
  ownerOnly: true,
  run: async (i) => (await listStrategies(db)).filter((s) => !i.market || s.market === i.market).slice(0, 40).map((s) => ({
    id: s.id, name: s.name, market: s.market, status: s.status, signalSymbols: s.signalSymbols, allocation: s.allocation, grade: s.grade ?? null,
    schedule: isScheduled(s.rules as Rules) ? scheduleText((s.rules as Rules).schedule!, s.market as Market) : null, pausedReason: s.pausedReason ?? null })),
};
registerTools(strategiesTool);
