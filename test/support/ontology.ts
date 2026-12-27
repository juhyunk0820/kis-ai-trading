import {randomUUID} from 'node:crypto';
import pg from 'pg';
const ns='onto_'+randomUUID().replaceAll('-','');
const url=process.env.TEST_EXTERNAL_DATABASE_URL;
if(url){
  const target=new URL(url);
  target.searchParams.set('options','-c search_path='+ns);
  process.env.DATABASE_URL=target.href;
}
process.env.APP_MODE='fixture';
export const skip=!url;
export async function inDatabase(fn:(db:pg.Pool)=>Promise<void>){
  if(!url)throw Error('Missing isolated database');
  const admin=new pg.Pool({connectionString:url});
  const {db,initDb}=await import('../../src/db.ts');
  try{
    await admin.query('CREATE SCHEMA '+ns);
    await initDb();
    const {bindScope}=await import('../../src/ontology.ts');
    await bindScope(db,true);
    await fn(db);
  }finally{
    await db.end();await admin.query('DROP SCHEMA '+ns+' CASCADE');await admin.end();
  }
}
