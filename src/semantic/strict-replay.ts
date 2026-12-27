import {allowedNews} from '../news-permission.ts';
import type { Pool } from 'pg';
import { ref, type Ref } from './refs.ts';

type Reader = Pick<Pool, 'query'>;
type Anchor = {
  ref:string; market:'KR'|'US'; symbol:string; side:string; reason:string | null;
  at:string | Date | null; cutoff:string | Date | null; barDay:string | null;
  close:number | null;
};

// A linked order is just an index into a decision. Never read its current status,
// fills, a revised candidate quantity, or the time a legacy record was restored.
async function anchor(r:Ref, reader:Reader):Promise<Anchor | undefined> {
  if (r.kind === 'signal') {
    return (await reader.query<Anchor>(`SELECT 'signal:'||id AS ref,market,symbol,side,reason,
      created_at AS at,created_at AS cutoff,bar_day::text AS "barDay", reference_price::float8 AS close
      FROM signals WHERE id=$1`, [r.id])).rows[0];
  }
  const candidate = r.kind === 'order' ? '(SELECT candidate_id FROM orders WHERE id=$1)' : '$1';
  return (await reader.query<Anchor>(`SELECT 'candidate:'||c.id AS ref,c.market,c.symbol,
      CASE WHEN c.source='preopen' THEN i.item->>'side' ELSE g.side END AS side,
      CASE WHEN c.source='preopen' THEN i.item->>'reason' ELSE g.reason END AS reason,
      CASE WHEN c.source='preopen' THEN (e.event->>'decidedAt')::timestamptz ELSE g.created_at END AS at,
      CASE WHEN c.source='preopen' THEN (e.event->>'selectedAt')::timestamptz ELSE g.created_at END AS cutoff,
      CASE WHEN c.source='preopen' THEN i.item->>'closeDay' ELSE g.bar_day::text END AS "barDay",
      CASE WHEN c.source='preopen' THEN (i.item->>'close')::float8 ELSE g.reference_price::float8 END AS close
    FROM candidates c LEFT JOIN signals g ON g.id=c.signal_id AND g.symbol=c.symbol AND g.market=c.market
    LEFT JOIN evaluation_runs e ON e.market=c.market AND e.trading_date=c.trading_date AND c.source='preopen'
    LEFT JOIN LATERAL jsonb_array_elements(e.event->'inputs') i(item)
      ON i.item->>'candidateId'=c.id AND i.item->>'symbol'=c.symbol AND i.item->>'side'=c.side
    WHERE c.id=${candidate} AND c.origin IN ('strategy','signal')
      AND (c.source IS DISTINCT FROM 'preopen' OR i.item IS NOT NULL)`,[r.id])).rows[0];
}

export async function replayAtDecision(r:Ref, reader:Reader) {
  const a=await anchor(r,reader);
  if (!a?.at || !a.cutoff || !(+new Date(a.cutoff)<=+new Date(a.at) && +new Date(a.at)<=Date.now()))
    return {error:'원판단 시각이나 당시 입력을 확인할 수 없어 재현하지 않았습니다.'};
  const cutoff=new Date(a.cutoff).toISOString();
  const decision={ref:a.ref,market:a.market,symbol:a.symbol,side:a.side,reason:a.reason,
    at:new Date(a.at).toISOString(),stock:ref('stock',a.symbol,a.market),cutoff};
  const args=[a.market,a.symbol,cutoff];
  const closes=(await reader.query(`SELECT DISTINCT ON (p.day) p.day::text,close::float8,
      'daily:'||market||':'||symbol||':'||day AS ref,observed_at AS "knownAt",revision
    FROM price_revisions p WHERE market=$1 AND symbol=$2 AND kind='stock'
      AND observed_at<=$3 AND session_close<=$3 AND day<=$4::date
    ORDER BY p.day DESC,revision DESC LIMIT 5`,[...args,a.barDay])).rows;
  // A DART correction overwrites title and severity without a new fetched_at.
  // Only the immutable receipt, day and initial collection time are admissible.
  const disclosures=(await reader.query(`SELECT 'disclosure:'||receipt_no AS ref,
      received_date::text AS day,fetched_at AS "knownAt" FROM disclosures
    WHERE market=$1 AND symbol=$2 AND received_date<=($3::timestamptz AT TIME ZONE 'Asia/Seoul')::date
      AND fetched_at<=$3 ORDER BY received_date DESC,receipt_no DESC LIMIT 5`,args)).rows;
  // Choose the edition that was known then before applying today's usage grant.
  const news=(await reader.query(`SELECT 'news:'||id AS ref,title,as_of AS "asOf",
      greatest(as_of,received_at,source_updated_at) AS "knownAt" FROM (
      SELECT DISTINCT ON (edition) * FROM (
        SELECT id,title,as_of,received_at,source_updated_at,(${allowedNews}) AS model_allowed,
          CASE WHEN id LIKE 'SBH-%' THEN coalesce(source_url,id) ELSE id END AS edition
        FROM research r WHERE market IN ($1,'WORLD') AND as_of<=$2 AND received_at<=$2
          AND (source_updated_at IS NULL OR source_updated_at<=$2)
      ) visible ORDER BY edition,source_updated_at DESC NULLS LAST,received_at DESC,id DESC
    ) dated WHERE model_allowed ORDER BY as_of DESC,id DESC LIMIT 5`,[a.market,cutoff])).rows;
  return {decision,knownThen:{
    reference:a.barDay && a.close!=null ? {ref:a.ref,day:a.barDay,close:a.close,knownAt:cutoff}:null,
    closes,disclosures,news,reports:[],events:[],scorecard:null},
    note:'원판단 입력의 기준 종가를 우선합니다. 수집 시각을 확인할 수 없는 자료와 공시 정정 본문은 제외했습니다. 빈 목록은 자료가 없었다는 증거가 아닙니다.'};
}
