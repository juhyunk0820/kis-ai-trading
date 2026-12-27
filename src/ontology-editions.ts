import type {Reader} from './ontology.ts';
import {bindScope,privateRef} from './ontology.ts';
import {companyMentions,pickCompanyNews} from './company-news.ts';

type Source = {source_ref:string;kind:string;market:string|null;symbol:string|null;title:string;body:string;known_at:Date;content_hash:string};
type Company = {market:string;symbol:string;name:string;listing_id:string};

function mentions(batch:Source[],companies:Company[]){
  const matches=new Map<string,{listing_id:string;market:string;symbol:string;relation:string;locator:string}[]>();
  const articles=batch.filter(s=>!s.symbol).map(s=>({id:s.source_ref,title:s.title,summary:s.body,url:'',date:s.known_at}));
  for(const market of ['KR','US']){
    const list=companies.filter(c=>c.market===market);
    const counts=articles.length?companyMentions(articles,list):new Map();
    const selected=list.filter(c=>counts.has(c.symbol));
    const targets=new Map(list.map(c=>[c.symbol,c]));
    for(const doc of batch){
      if(doc.market && doc.market!=='WORLD' && doc.market!==market)continue;
      const records=matches.get(doc.source_ref)??[];
      matches.set(doc.source_ref,records);
      if(doc.symbol){
        const item=targets.get(doc.symbol);
        if(item) records.push({listing_id:item.listing_id,market,symbol:doc.symbol,relation:'direct',locator:'symbol'});
        continue;
      }
      const article=articles.find(a=>a.id===doc.source_ref)!;
      for(const symbol of pickCompanyNews([article],selected,false)[0]?.symbols??[]){
        const item=targets.get(symbol)!;
        const add=(locator:string)=>records.push({market,listing_id:item.listing_id,symbol,locator,relation:'mention'});
        // Use the same issuer boundary tests as the news feed, then record positions within this edition.
        const text=doc.kind==='report'?doc.title+'\n'+doc.body:doc.body;
        const offsets=new Set<number>();
        for(const word of [symbol,item.name]){
          if(!word.trim())continue;
          let from=0;
          while(offsets.size<100){
            const p=text.indexOf(word,from);
            if(p===-1)break;
            offsets.add(p);from=p+word.length;
          }
        }
        for(const p of offsets)add('text@'+p);
        if(!offsets.size)add('text');
      }
    }
  }
  return matches;
}

// Called inside the isolated connection worker's transaction. Never on the order path.
export async function syncEditions(c:Reader){
  await bindScope(c);
  if(!(await c.query('SELECT pg_try_advisory_xact_lock(4172561,6302) AS ok')).rows[0].ok)return 0;
  await c.query(`UPDATE ontology_editions e SET revoked_at=clock_timestamp()
    WHERE e.revoked_at IS NULL AND NOT EXISTS (
      SELECT 1 FROM ontology_sources s WHERE s.source_ref=e.source_ref AND s.allowed
      AND s.document_key=e.document_key AND e.content_hash=s.content_hash)`);
  const batch=(await c.query<Source>(`SELECT source_ref,kind,market,symbol,title,left(body,60000) AS body,known_at,content_hash
    FROM ontology_sources s WHERE s.allowed AND s.known_at <= clock_timestamp()
    AND NOT EXISTS(SELECT 1 FROM ontology_editions e WHERE e.source_ref=s.source_ref
      AND e.document_key=s.document_key AND e.content_hash=s.content_hash AND e.revoked_at IS NULL)
    ORDER BY known_at DESC,source_ref LIMIT 100`)).rows;
  if(!batch.length)return 0;
  const list=(await c.query<Company>(`SELECT c.market,c.symbol,i.name,c.listing_id
    FROM ontology_codes c JOIN instruments i USING(market,symbol)
    WHERE c.known_to IS NULL AND i.active`)).rows;
  const linked=mentions(batch,list);
  const payload=batch.map(s=>({ref:s.source_ref,hash:s.content_hash,links:linked.get(s.source_ref)??[]}));
  const {rows}=await c.query(`WITH items AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS t(ref text,hash text,links jsonb)
    ), inserted AS (
      INSERT INTO ontology_editions(source_ref,kind,document_key,revision,content_hash,kb_hash,known_at)
      SELECT s.source_ref,s.kind,s.document_key,
        coalesce((SELECT max(e.revision) FROM ontology_editions e WHERE e.document_key=s.document_key),0)
        + row_number() OVER(PARTITION BY s.document_key ORDER BY s.known_at,s.source_ref),
        s.content_hash,s.kb_hash,s.known_at
      FROM ontology_sources s JOIN items i ON s.source_ref=i.ref AND s.content_hash=i.hash WHERE s.allowed
      RETURNING id,source_ref
    ), added AS (
      INSERT INTO ontology_mentions(edition_id,listing_id,market,symbol,locator,relation)
      SELECT e.id,m.listing_id,m.market,m.symbol,m.locator,m.relation
      FROM inserted e JOIN items i ON i.ref=e.source_ref
      CROSS JOIN LATERAL jsonb_to_recordset(i.links) AS m(listing_id uuid,market text,symbol text,locator text,relation text)
      ON CONFLICT DO NOTHING
    ) SELECT count(*)::int AS total FROM inserted`,[JSON.stringify(payload)]);
  return rows[0].total as number;
}

// A stock code can be re-used. Resolve a mention only while that exact listing owns the code.
const listingAt=(cutoff:string)=>`EXISTS (SELECT FROM ontology_codes oc
  WHERE oc.listing_id=m.listing_id AND oc.symbol=m.symbol AND oc.market=m.market
    AND oc.known_from<=${cutoff} AND (oc.known_to IS NULL OR oc.known_to>${cutoff})
    AND oc.valid_from<=${cutoff} AND (oc.valid_to IS NULL OR oc.valid_to>${cutoff}))`;

export function ontologyMatchSql(docAlias:string,symbolParam:string,marketParam:string,asOfParam:string){
  const cutoff=`least(now(),`.concat(asOfParam,'::timestamptz)');
  return `EXISTS(SELECT 1 FROM ontology_mentions m JOIN ontology_permitted_editions e ON e.id=m.edition_id
    WHERE e.source_ref=${docAlias}.id AND e.kb_hash=${docAlias}.hash
      AND m.symbol=${symbolParam} AND m.known_from<=${cutoff} AND e.known_at<=${cutoff}
      AND ${listingAt(cutoff)}
      AND (${marketParam}::text=m.market OR (${marketParam}::text IS NULL AND NOT EXISTS (
        SELECT 1 FROM instruments a WHERE a.symbol=m.symbol AND a.market<>m.market)))
      AND NOT EXISTS (SELECT 1 FROM ontology_editions newer WHERE newer.document_key=e.document_key
        AND newer.known_at<=${cutoff} AND (newer.known_at,newer.revision)>(e.known_at,e.revision)))`;
}

export async function readEdition(c:Reader,id:string,asOf:Date){
  if(!privateRef('edition:'+id)||!Number.isFinite(+asOf))return null;
  await bindScope(c);
  const {rows}=await c.query(`SELECT 'edition:'||e.id AS ref,e.source_ref AS "sourceRef",e.kind,e.revision,
    e.known_at AS "knownAt",e.recorded_at AS "recordedAt",e.title,
    CASE WHEN e.kind='news' THEN left(e.body,480) END AS excerpt,
    coalesce((SELECT jsonb_agg(jsonb_build_object('market',m.market,'symbol',m.symbol,'locator',m.locator,'relation',m.relation)
      ORDER BY market,symbol,locator) FROM ontology_mentions m WHERE m.edition_id=e.id
      AND m.known_from<=least($2,clock_timestamp()) AND ${listingAt('least($2,clock_timestamp())')}),'[]'::jsonb) AS mentions
    FROM ontology_permitted_editions e WHERE id=$1 AND e.known_at<=least($2,clock_timestamp())
      AND (e.kind='news' OR e.recorded_at<=least($2,clock_timestamp()))`,[id,asOf]);
  return rows[0]??null;
}
