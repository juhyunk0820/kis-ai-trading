import type {Reader} from './ontology.ts';

export async function syncIdentities(c:Reader) {
  return (await c.query<{written:number}>('SELECT ontology_sync_identities() AS written')).rows[0].written;
}
type Listing = {
  id:string;market:string;symbol:string;exchange:string;name:string;aliases:string[];
  issuer:{id:string;provider:string;externalId:string;name:string}|null;
  sector:{scheme:string;code:string;name:string|null}|null;
};
const directory = `SELECT o.listing_id::text id,o.market,o.symbol,o.exchange,o.name,o.aliases,
   CASE WHEN u.id IS NOT NULL THEN jsonb_build_object('id',u.id,'provider',u.provider,
     'externalId',u.external_id,'name',o.issuer_name) END issuer,
   CASE WHEN o.sector_code IS NOT NULL THEN jsonb_build_object('scheme',o.sector_scheme,
     'code',o.sector_code,'name',o.sector_name) END sector
  FROM ontology_codes o LEFT JOIN ontology_issuers u ON u.id=o.issuer_id
  WHERE o.market=$1 AND o.known_from<=$3 AND (o.known_to IS NULL OR o.known_to>$3)
    AND o.valid_from<=$3 AND (o.valid_to IS NULL OR o.valid_to>$3)`;
export async function lookupListing(c:Reader,market:string,symbol:string,asOf:Date):Promise<Listing|null>{
  const result=await c.query<Listing>(directory+' AND o.symbol=$2',[market,symbol,asOf]);
  return result.rows.length===1?result.rows[0]:null;
}
// Display ambiguous matches together. This resolver is never used to authorize an order.
export async function matchListings(c:Reader,market:string,term:string,asOf:Date){
  return (await c.query<Listing>(directory+` AND EXISTS(SELECT FROM unnest(o.aliases) a
    WHERE lower(regexp_replace(a,'[[:space:]]+','','g'))=lower($2))
    ORDER BY o.symbol LIMIT 10`,[market,term.replace(/\s+/gu,''),asOf])).rows;
}
