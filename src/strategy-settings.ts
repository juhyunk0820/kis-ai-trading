import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import type { Market } from './kis/types.ts';
import { validateStrategyExtras, StrategyError, type StrategyExtras } from './strategy-rules.ts';
export { StrategyError } from './strategy-rules.ts';

export const factorKeys = ['liquidity','size','financial','trend','stability','news'] as const;
export type FactorMap<T> = Record<typeof factorKeys[number],T>;
export type Scoring = {weights:FactorMap<number>;lookback:number;newsDays:number};
export const defaultScoring:Scoring = {
  weights:{liquidity:30,size:15,financial:15,trend:15,stability:15,news:10},
  lookback:20,newsDays:7,
};

export type StrategyDraft = StrategyExtras & {
  limit: number;
  ranking: 'abs_change' | 'gainers' | 'losers' | 'volume' | 'weighted';
  scoring?:Scoring;
  preferHeld: boolean;
  maxAgeDays: number;
  minChangePct: number | null;
  maxChangePct: number | null;
  minVolume: number | null;
  prompt: string;
};
export type StrategyRecord = {
  market: Market;
  version: number;
  updatedAt: string | null;
  settings: StrategyDraft;
};
export function validateMarket(value: unknown): Market {
  if (value !== 'KR' && value !== 'US') throw new StrategyError(400, '국내 또는 미국 시장을 선택하세요.');
  return value;
}
const fields = [
  'limit',
  'ranking',
  'preferHeld',
  'maxAgeDays',
  'minChangePct',
  'maxChangePct',
  'minVolume',
  'prompt',
];
function integer(raw: unknown, min: number, max: number): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= min && raw <= max;
}
function percent(raw: unknown): raw is number | null {
  return raw === null || (typeof raw === 'number' && Number.isFinite(raw) && raw >= -100);
}
function scoringSettings(raw:unknown):Scoring {
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!['weights','lookback','newsDays'].includes(k)))
    throw new StrategyError(400,'종합 점수 설정을 확인하세요.');
  const {weights,lookback,newsDays}=raw as Scoring;
  if(!integer(lookback,5,60)||!integer(newsDays,1,30))
    throw new StrategyError(400,'가격 분석은 5~60거래일, 뉴스는 1~30일을 선택하세요.');
  if(!weights||typeof weights!=='object'||Array.isArray(weights)||Object.keys(weights).length!==factorKeys.length||
    !factorKeys.every(k=>Object.hasOwn(weights,k)&&integer(weights[k],0,100))||!factorKeys.some(k=>weights[k]>0))
    throw new StrategyError(400,'6개 가중치를 0~100 정수로 입력하고 한 항목 이상을 활성화하세요.');
  return {weights:Object.fromEntries(factorKeys.map(k=>[k,weights[k]])) as FactorMap<number>,lookback,newsDays};
}
export function validateStrategyDraft(raw: unknown): StrategyDraft {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    !Object.keys(raw).every((k) => [...fields, 'ruleMatch', 'rules', 'considerations','scoring'].includes(k)) ||
    !fields.every((k) => Object.hasOwn(raw, k))
  ) {
    throw new StrategyError(400, '전략 설정의 필드를 확인하세요.');
  }
  const { limit, ranking, preferHeld, maxAgeDays, minChangePct, maxChangePct, minVolume, prompt } =
    raw as Record<string, unknown>;
  if (!integer(limit, 1, 200)) throw new StrategyError(400, '후보 수는 1~200의 정수여야 합니다.');
  if (ranking !== 'abs_change' && ranking !== 'gainers' && ranking !== 'losers' && ranking !== 'volume' && ranking !== 'weighted')
    throw new StrategyError(400, '지원하는 후보 정렬 기준을 선택하세요.');
  if (typeof preferHeld !== 'boolean') throw new StrategyError(400, '보유 종목 우선 여부를 확인하세요.');
  if (!integer(maxAgeDays, 1, 30))
    throw new StrategyError(400, '최근 종가 허용 일수는 1~30의 정수여야 합니다.');
  if (
    !percent(minChangePct) ||
    !percent(maxChangePct) ||
    (minChangePct !== null && maxChangePct !== null && minChangePct > maxChangePct)
  )
    throw new StrategyError(400, '등락률은 -100% 이상이며 최솟값은 최댓값 이하여야 합니다.');
  if (minVolume !== null && !integer(minVolume, 0, Number.MAX_SAFE_INTEGER))
    throw new StrategyError(400, '최소 거래량은 0 이상의 정수로 입력하세요.');
  if (
    typeof prompt !== 'string' ||
    !prompt.trim() ||
    prompt.length > 4000 ||
    prompt.includes('\0') ||
    !prompt.isWellFormed()
  )
    throw new StrategyError(400, '매매 프롬프트를 1~4,000자로 입력하세요.');
  return {
    limit,
    ranking,
    ...(ranking==='weighted'||Object.hasOwn(raw,'scoring')?{scoring:scoringSettings((raw as StrategyDraft).scoring)}:{}),
    preferHeld,
    maxAgeDays,
    minChangePct,
    maxChangePct,
    minVolume,
    prompt,
    ...validateStrategyExtras(raw as Record<string, unknown>),
  };
}

export async function getStrategy(
  rawMarket: unknown,
  client: Pick<PoolClient, 'query'> = db,
  day?: string,
): Promise<StrategyRecord> {
  const market = validateMarket(rawMarket);
  // A retry uses the revision pinned before the first model call for this trading day.
  const result = await client.query(
    `SELECT r.market,r.version,r.updated_at,r.settings FROM strategy_revisions r
     WHERE r.market=$1 AND ($2::date IS NULL OR r.version=coalesce((
       SELECT strategy_version FROM strategy_sessions WHERE market=$1 AND trading_date=$2
     ),r.version)) ORDER BY r.version DESC LIMIT 1`,
    [market, day ?? null],
  );
  const row = result.rows[0];
  if (!row) throw new StrategyError(503, '저장된 전략 설정을 조회할 수 없습니다.');
  return {
    market,
    version: row.version,
    updatedAt: row.updated_at?.toISOString() ?? null,
    settings: validateStrategyDraft(row.settings),
  };
}

export async function saveStrategy(
  rawMarket: unknown,
  expectedVersion: unknown,
  raw: unknown,
): Promise<StrategyRecord> {
  const market = validateMarket(rawMarket);
  if (!integer(expectedVersion, 1, 2147483647)) throw new StrategyError(400, '현재 전략 버전을 확인하세요.');
  const settings = validateStrategyDraft(raw);
  return transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(4172560,$1)', [market === 'KR' ? 1 : 2]);
    const prior = await getStrategy(market, client);
    if (prior.version !== expectedVersion)
      throw new StrategyError(409, '다른 화면에서 전략이 변경됐습니다. 최신 설정을 다시 불러오세요.');
    if (JSON.stringify(prior.settings) === JSON.stringify(settings)) return prior;
    const version = prior.version + 1;
    const { rows } = await client.query(
      'INSERT INTO strategy_revisions(market,version,settings,updated_at) VALUES($1,$2,$3,clock_timestamp()) RETURNING updated_at',
      [market, version, JSON.stringify(settings)],
    );
    await client.query('INSERT INTO activity(action,detail) VALUES($1,$2)', [
      'strategy.saved',
      market + ' v' + version,
    ]);
    return { market, version, settings, updatedAt: rows[0].updated_at.toISOString() };
  });
}
