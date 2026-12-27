import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {KisClient} from '../src/kis/client.ts';

const connection=process.env.TEST_EXTERNAL_DATABASE_URL;
test('dispatch · halt at KIS boundary, stale confirmations and unknown receipts', {skip:!connection,timeout:60000}, async t=>{
  process.env.APP_MODE='fixture';
  const schema='test_dispatch_'+randomUUID().replaceAll('-','');
  const pool=new pg.Pool({connectionString:connection});
  const c=await pool.connect();
  const day='2026-12-03';
  const now=()=>new Date(day+'T01:00:00Z');
  let posts=0;
  // Exercise the KIS HTTP adapter against a stub token exchange and a stub order endpoint.
  function broker(auth:()=>Promise<void>,response:()=>Promise<void>=async()=>{}){
    const client=new KisClient('paper',{appKey:'demo',appSecret:'demo',account:'00000000',product:'01'},{
      intervalMs:0,fetch:async url=>{
        if(String(url).endsWith('/oauth2/tokenP')){
          await auth();
          return Response.json({access_token:'stub',expires_in:3600});
        }
        assert.ok(String(url).endsWith('/order-cash')||String(url).endsWith('/overseas-stock/v1/trading/order'));
        posts++;
        await response();
        return Response.json({rt_cd:'0',output:{ODNO:String(3000+posts)}});
      },
    });
    client.buyableQuantity=async()=>10;
    client.quote=async (market,symbol)=>({market,symbol,kind:'snapshot',price:50000,currency:'KRW',sourceTime:null,receivedAt:now().toISOString()});
    return client;
  }
  try{
    await c.query('CREATE SCHEMA '+schema);
    await c.query('SET search_path TO '+schema);
    const url=new URL(connection!);
    url.searchParams.set('options','-c search_path='+schema);
    process.env.DATABASE_URL=url.href;
    const {db,initDb}=await import('../src/db.ts');
    try{
      await initDb();
      const {sendIntent}=await import('../src/execution.ts');
      const {runAction}=await import('../src/service.ts');
      const control=async(action:string,expectedVersion?:string,owner=true)=>
        (await runAction('/api/control',{action,expectedVersion},()=>{},owner)).status;
      const settings=async()=>(await c.query('SELECT halted,running,settings_version::text AS version FROM settings')).rows[0];
      const status=async(id:string)=>(await c.query('SELECT status FROM orders WHERE candidate_id=$1',[id])).rows[0]?.status;
      const intent=async(id:string,symbol:string,origin='strategy')=>{
        await c.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,origin)
          VALUES($1,'KR',$2,$2,'KRX',$3,'buy',1,50000,'fixture',$4)`,[id,symbol,day,origin]);
        return {id,market:'KR' as const,symbol,exchange:'KRX',side:'buy' as const,price:50000,quantity:1,tradingDate:day};
      };
      await t.test('halt during authentication blocks the POST after reservation commit',async()=>{
        await c.query('UPDATE settings SET running=true');
        const o=await intent('late','005930');
        const before=posts;
        const gw=broker(async()=>{
          assert.equal(await status(o.id),'sending');
          assert.equal(await control('halt'),200);
        });
        assert.equal(await sendIntent(gw,'paper',o,now),'blocked');
        assert.equal(posts,before);
        assert.equal(await status(o.id),'not_sent');
        assert.equal(await control('unhalt',(await settings()).version),200);
        assert.equal((await settings()).running,false);
        assert.equal(await control('resume',(await settings()).version),200);
        assert.equal(await sendIntent(gw,'paper',o,now),'blocked');
        assert.equal(posts,before);
      });
      await t.test('release must match the confirmation snapshot, even after another halt',async()=>{
        assert.equal(await control('halt'),200);
        const old=(await settings()).version;
        assert.equal(await control('unhalt'),409);
        assert.equal(await control('resume',old),409);
        assert.equal(await control('unhalt',old),200);
        const released=(await settings()).version;
        assert.equal(await control('halt'),200);
        assert.equal(await control('unhalt',old),409);
        assert.equal((await settings()).halted,true);
        assert.equal(await control('unhalt',(await settings()).version),200);
        assert.equal(await control('resume',released),409);
        assert.equal(await control('resume',(await settings()).version,false),403);
        assert.equal(await control('resume',(await settings()).version),200);
      });
      await t.test('a halt and release during authentication cannot revive a directed reservation',async()=>{
        await c.query('UPDATE settings SET halted=false,running=false');
        const o=await intent('directed','000660','owner_chat');
        const before=posts;
        const gw=broker(async()=>{
          assert.equal(await control('halt'),200);
          assert.equal(await control('unhalt',(await settings()).version),200);
        });
        assert.equal(await sendIntent(gw,'paper',o,now),'blocked');
        assert.equal(posts,before);
      });
      await t.test('a halt and release during preflight require a new request',async()=>{
        await c.query('UPDATE settings SET halted=false,running=true');
        const o=await intent('preflight','011070','owner_chat');
        const before=posts;
        const gw=broker(async()=>{});
        gw.buyableQuantity=async()=>{
          assert.equal(await control('halt'),200);
          assert.equal(await control('unhalt',(await settings()).version),200);
          return 1;
        };
        assert.equal(await sendIntent(gw,'paper',o,now),'blocked');
        assert.equal(posts,before);
      });
      await t.test('a prior unknown order holds that instrument and leaves other symbols available',async()=>{
        await c.query('UPDATE settings SET halted=false,running=true');
        await c.query(`INSERT INTO orders(id,market,symbol,exchange,side,quantity,price,status,trading_date)
          VALUES('old','KR','020150','KRX','sell',2,50000,'unknown','2026-12-02')`);
        const gw=broker(async()=>{});
        const before=posts;
        assert.equal(await sendIntent(gw,'paper',await intent('same','020150'),now),'blocked');
        assert.equal(await sendIntent(gw,'paper',await intent('other','012330'),now),'submitted');
        assert.equal(posts,before+1);
      });
      await t.test('owner checks cannot unlock a restored account and retired candidates are never submitted',async()=>{
        await control('halt');
        const o=await intent('retired','005490');
        await c.query('INSERT INTO recovery_guard(source_scope,snapshot_at) VALUES(gen_random_uuid(),now())');
        await c.query('INSERT INTO recovery_retired_candidates VALUES($1)',[o.id]);
        assert.equal(await control('unhalt',(await settings()).version),409);
        assert.equal(await control('resume',(await settings()).version),409);
        assert.equal((await settings()).halted,true);
        await c.query('UPDATE recovery_guard SET released_at=clock_timestamp()');
        assert.equal(await control('unhalt',(await settings()).version),200);
        assert.equal(await control('resume',(await settings()).version),200);
        const before=posts;
        assert.equal(await sendIntent(broker(async()=>{}),'paper',o,now),'blocked');
        assert.equal(posts,before);
      });
      await t.test('two workers see the same candidate and only one reaches KIS',async()=>{
        const o=await intent('race','055550');
        const before=posts;
        const gw=broker(async()=>{});
        const result=await Promise.all([sendIntent(gw,'paper',o,now),sendIntent(gw,'paper',o,now)]);
        assert.deepEqual(result.sort(),['blocked','submitted']);
        assert.equal(posts,before+1);
      });
      await t.test('a tighter mandate during token refresh stops the reserved buy',async()=>{
        await c.query('UPDATE settings SET halted=false,running=true');
        const o=await intent('limit','005380');
        const before=posts;
        const gw=broker(async()=>{await c.query('UPDATE trading_mandate SET kr_order_max=10000,version=version+1');});
        try{
          assert.equal(await sendIntent(gw,'paper',o,now),'mandate');
          assert.equal(await status(o.id),'not_sent');
          assert.equal(posts,before);
        }finally{await c.query('UPDATE trading_mandate SET kr_order_max=NULL,version=version+1');}
      });
      await t.test('US paper dispatch checks the halt after authentication and counts its own reservation once',async()=>{
        const us=()=>new Date(day+'T14:40:00Z');
        const run=async(id:string,symbol:string,auth:()=>Promise<void>)=>{
          await c.query(`INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,origin)
            VALUES($1,'US',$3,$3,'NASD',$2,'buy',1,100,'fixture','strategy')`,[id,day,symbol]);
          const gw=broker(auth);
          gw.quote=async(market,symbol)=>({market,symbol,currency:'USD',kind:'snapshot',price:100,
            receivedAt:us().toISOString(),sourceTime:null});
          return await sendIntent(gw,'paper',{id,market:'US',symbol,exchange:'NASD',side:'buy',price:100,quantity:1,tradingDate:day},us);
        };
        const before=posts;
        assert.equal(await run('us-stop','NVDA',async()=>{assert.equal(await control('halt'),200);}), 'blocked');
        assert.equal(await status('us-stop'),'not_sent');
        assert.equal(posts,before);
        assert.equal(await control('unhalt',(await settings()).version),200);
        assert.equal(await control('resume',(await settings()).version),200);
        await c.query(`UPDATE trading_mandate SET max_weight_pct=10,us_daily_buy_max=100;
          INSERT INTO valuations(as_of,nav,holdings,fx) VALUES('2026-12-03T14:39Z',1000000,'[]',1000)`);
        try{
          assert.equal(await run('us-ok','AAPL',async()=>{}),'submitted');
          assert.equal(posts,before+1);
        }finally{await c.query('UPDATE trading_mandate SET max_weight_pct=NULL,us_daily_buy_max=NULL');}
      });
      await t.test('started POST does not block halt and a lost receipt cannot trigger another POST',async()=>{
        await c.query('UPDATE settings SET halted=false,running=true');
        const o=await intent('lost','035420');
        const before=posts;
        const issued=Promise.withResolvers<void>(), reply=Promise.withResolvers<void>();
        const gw=broker(async()=>{},async()=>{
          issued.resolve();await reply.promise;
          throw new TypeError('simulated disconnect');
        });
        const pending=sendIntent(gw,'paper',o,now);
        await issued.promise;
        const fallback=setTimeout(()=>reply.resolve(),5000);
        try{
          assert.equal(await control('halt'),200);
          assert.equal(await status(o.id),'sending');
        }finally{clearTimeout(fallback);reply.resolve();}
        assert.equal(await pending,'uncertain');
        assert.equal(await status(o.id),'uncertain');
        assert.equal(await control('unhalt',(await settings()).version),200);
        assert.equal(await control('resume',(await settings()).version),200);
        assert.equal(await sendIntent(gw,'paper',o,now),'blocked');
        assert.equal(posts,before+1);
      });
    }finally{await db.end();}
  }finally{
    await c.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');
    c.release();await pool.end();
  }
});
