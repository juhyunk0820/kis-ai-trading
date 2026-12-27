import {bindScope,ontologyEnabled,type Reader} from './ontology.ts';
import {bigrams} from './knowledge.ts';
import type {Target} from './graph-target.ts';

export type Doc={edition:string;root:string;title:string;symbol:string;source:string;revision:number;
  knownAt:string;locator:string|null;excerpt:string;relation:string;linkAt:string};
type Row=Omit<Doc,'knownAt'|'linkAt'>&{knownAt:Date;linkAt:Date};

// Only source editions may be independent evidence. Derived chats, reports and
// journals cannot amplify an article, even when their keyword scores are high.
const admissible=`e.known_at<=$2 AND (e.kind='news' OR e.recorded_at<=$2)
  AND e.kind IN ('news','disclosure','financial')
  AND NOT EXISTS (SELECT FROM ontology_editions later
    WHERE later.document_key=e.document_key AND later.known_at<=$2
      AND (later.known_at,later.revision)>(e.known_at,e.revision))`;
const listing=`m.market=$1 AND m.known_from<=$2 AND EXISTS (
  SELECT FROM ontology_codes l WHERE l.listing_id=m.listing_id AND l.market=m.market AND l.symbol=m.symbol
    AND l.known_from<=$2 AND (l.known_to IS NULL OR l.known_to>$2)
    AND l.valid_from<=$2 AND (l.valid_to IS NULL OR l.valid_to>$2))`;
const fields=`'edition:'||e.id AS edition,e.document_key AS root,e.source_ref AS source,e.revision,
  e.known_at AS "knownAt",e.title,
  CASE WHEN e.kind='news' THEN left(e.body,480) ELSE '' END AS excerpt`;

// Exact anchors never need the lexical index or embeddings. Keep each stock's
// own link but one occurrence per source, including when a name is repeated.
const anchored=`SELECT hits.* FROM unnest($3::text[]) target(symbol)
  CROSS JOIN LATERAL (
    SELECT `+fields+`,m.symbol,m.locator,m.relation,m.known_from AS "linkAt"
    FROM ontology_mentions m JOIN ontology_permitted_editions e ON e.id=m.edition_id
    WHERE m.symbol=target.symbol AND `+listing+` AND `+admissible+`
      AND NOT EXISTS(SELECT FROM ontology_mentions first_link
        WHERE first_link.edition_id=m.edition_id AND first_link.listing_id=m.listing_id
          AND first_link.known_from<=$2 AND (first_link.known_from,first_link.locator)<(m.known_from,m.locator))
    ORDER BY (('edition:'||e.id)=ANY($4::text[]) OR e.document_key=ANY($4::text[])) DESC,
      e.known_at DESC,e.source_ref LIMIT 6
  ) hits ORDER BY (hits.edition=ANY($4::text[]) OR hits.root=ANY($4::text[])) DESC,
    hits."knownAt" DESC,hits.source,hits.symbol LIMIT 24`;

// RRF is computed on eligible chunks only. Recheck the original edition hash
// instead of displaying text from the KB cache. A free text match alone proves
// no stock link. An unlinked article remains a market-level finding.
function discovery(semantic:boolean,brief:boolean){
  const vector=semantic?`UNION ALL SELECT * FROM (
    SELECT k.id,k.doc_id,row_number() OVER (ORDER BY k.embedding OPERATOR(public.<=>) $4::public.vector,k.id) AS rank
    FROM kb_chunks k JOIN eligible d ON d.source=k.doc_id
    WHERE k.embedding IS NOT NULL AND k.embedded_at<=$2 ORDER BY rank LIMIT 30
  ) vec`:'';
  const candidates=brief||semantic?'':`AND EXISTS (
    SELECT FROM kb_chunks k WHERE k.doc_id=d.id AND k.terms @@ to_tsquery('simple',$3))`;
  const eligible=`WITH eligible AS MATERIALIZED (
    SELECT `+fields+`,coalesce(m.symbol,'') AS symbol,m.locator,coalesce(m.relation,'search') AS relation,
      coalesce(m.known_from,d.indexed_at) AS "linkAt"
    FROM kb_docs d JOIN ontology_permitted_editions e ON e.source_ref=d.id AND e.kb_hash=d.hash
    LEFT JOIN LATERAL (SELECT m.symbol,m.locator,m.relation,m.known_from FROM ontology_mentions m
      WHERE m.edition_id=e.id AND `+listing+` ORDER BY m.symbol,m.known_from,m.locator LIMIT 1) m ON true
    WHERE d.kind=e.kind AND d.market IN ($1,'WORLD') AND d.known_at<=$2 AND d.indexed_at<=$2
      AND (m.symbol IS NOT NULL OR e.kind='news') AND `+admissible+' '+candidates+`
  )`;
  if(brief)return eligible+` SELECT * FROM eligible ORDER BY "knownAt" DESC,source LIMIT 6`;
  return eligible+`, ranked AS (
    SELECT * FROM (
      SELECT k.id,k.doc_id,row_number() OVER (ORDER BY ts_rank(k.terms,to_tsquery('simple',$3)) DESC,d."knownAt" DESC,k.id) AS rank
      FROM kb_chunks k JOIN eligible d ON d.source=k.doc_id
      WHERE $3<>'' AND k.terms @@ to_tsquery('simple',$3) ORDER BY rank LIMIT 30
    ) lexical `+vector+`
  ), scores AS (
    SELECT id,doc_id,sum(1.0/(60+rank)) AS score FROM ranked GROUP BY id,doc_id
  ) SELECT d.* FROM eligible d JOIN (SELECT doc_id,max(score) AS best FROM scores GROUP BY doc_id) s
    ON s.doc_id=d.source ORDER BY s.best DESC,d."knownAt" DESC,d.source LIMIT 6`;
}

export async function graphDocs(c:Reader,t:Target,cutoff:Date,vector?:number[],priority:string[]=[]):Promise<Doc[]>{
  if(!ontologyEnabled()||!Number.isFinite(+cutoff)||!Number.isFinite(+t.at)||t.symbols.length>5)return [];
  const at=new Date(Math.min(+cutoff,+t.at,Date.now()));
  await bindScope(c);
  const symbols=[...new Set(t.symbols)];
  let sql=anchored;
  const args:unknown[]=[t.market,at];
  if(symbols.length)args.push(symbols,priority);
  else{
    const terms=bigrams(t.question.slice(0,600)).map(v=>v.replace(/[^\p{L}\p{N}]/gu,'')).filter(Boolean).slice(0,60);
    // Caller may supply a previously authorised query vector. Never acquire keys or call a provider.
    const valid=vector?.length===1536&&vector.every(n=>Number.isFinite(n)&&Math.abs(n)<=1e10)&&vector.some(n=>Math.abs(n)>1e-7);
    const semantic=!!valid&&!!(await c.query(`SELECT FROM pg_attribute
      WHERE attrelid='kb_chunks'::regclass AND attname='embedding' AND NOT attisdropped`)).rowCount;
    const brief=!terms.length&&!semantic&&t.purpose==='market_brief';
    if(!terms.length&&!semantic&&!brief)return [];
    sql=discovery(semantic,brief);
    if(!brief)args.push(terms.join(' | '));
    if(semantic)args.push(JSON.stringify(vector));
  }
  const {rows}=await c.query<Row>(sql,args);
  return rows.map(d=>({...d,knownAt:d.knownAt.toISOString(),linkAt:d.linkAt.toISOString()}));
}
