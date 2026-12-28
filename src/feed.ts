import { db } from './db.ts';
import { KisClient, type IndexSymbol } from './kis/client.ts';
import { ExecutionEvidenceQueue } from './kis/accounting.ts';
import { recordPaperBalance, recordPaperHistory } from './kis/accounting-store.ts';
import { loadSectorCodes, loadUniverse } from './kis/universe.ts';
import { marketClock } from './market-calendar.ts';
import { tapeSymbols } from './market-tape.ts';
import { quoteKey, quotePlan, QuotePolls, selectedQuotes, type QuotePlan, type QuoteUniverse } from './quote-plan.ts';
export { indexPollInterval } from './quote-plan.ts';
import type { Instrument, Market, Quote } from './kis/types.ts';
import {
  type QualityQuote,
  recordQuoteBatch,
  recordBalance,
  recordQuote,
  saveSectorCodes,
  saveUniverse,
  saveHistory,
  scanItems,
  setState,
} from './market-data.ts';



export class MarketFeed {
  // A separate buffer keeps optional accounting writes out of the order loop.
  private accounting=new ExecutionEvidenceQueue();
  client: KisClient;
  next = new Map<string, number>();
  sockets: AbortController | null = null;
  basket = '';
  changed: () => void;
  buffer: QualityQuote[] = [];
  flushing: Promise<void> | null = null;
  flushTimer: NodeJS.Timeout | undefined;
  enqueue(q: QualityQuote) {
    if (this.buffer.length >= 8192) {
      this.sockets?.abort();
      void setState('stream-gap', {
        ok: false,
        message: '수집 지연으로 구독 재연결',
        asOf: new Date().toISOString(),
      }).catch(() => {});
      return;
    }
    this.buffer.push(q);
    if (!this.flushTimer && !this.flushing)
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined;
        void this.flush();
      }, 100);
  }
  async flush() {
    if (this.flushing) {
      await this.flushing;
      return;
    }
    this.flushing = (async () => {
      while (this.buffer.length) {
        const batch = this.buffer.splice(0, 2048);
        try {
          await recordQuoteBatch(batch);
          this.changed();
        } catch {
          this.sockets?.abort();
          // Replaying a batch is safe on the quote primary key. Bound the queue
          // even if more ticks arrived during the write and retry without a new tick.
          this.buffer=[...batch,...this.buffer].slice(-8192);
          await setState('stream-gap', {
            ok: false,
            message: '시세 저장 실패',
            asOf: new Date().toISOString(),
          }).catch(() => {});
          break;
        }
      }
    })();
    try {
      await this.flushing;
    } finally {
      this.flushing = null;
      if(!this.closed&&this.buffer.length&&!this.flushTimer){
        this.flushTimer=setTimeout(()=>{
          this.flushTimer=undefined;
          void this.flush();
        },2000);
      }
    }
  }
  constructor(client: KisClient, changed: () => void) {
    this.client = client;
    this.changed = changed;
    if(client.http.mode==='paper')client.onPaperHistory=(history,observedAt)=>{
      this.accounting.add(history,observedAt);
    };
  }
  async task(name: string, interval: number, work: () => Promise<void>, retry=60_000) {
    if ((this.next.get(name) ?? 0) > Date.now()) return;
    this.next.set(name, Date.now() + interval);
    try {
      await work();
      await setState(name, { ok: true });
    } catch {
      this.next.set(name, Date.now() + Math.min(interval, retry));
      await setState(name, { ok: false, message: '공급자 응답 또는 자료 확인 대기' });
    }
  }
  async tick(now: Date) {
    await this.task('account', 60_000, async () => {
      const startedAt=new Date().toISOString();
      const {balances,evidence}=await this.client.balanceHistory();
      await recordBalance(balances,db,startedAt);
      if(balances.mode==='paper'){
        await this.task('accounting-balance',0,async()=>{
          await recordPaperBalance(db,this.client,evidence,balances.receivedAt);
        }).catch(()=>{});
      }
    });
    if(this.accounting.pending)await this.task('accounting-executions',60_000,async()=>{
      await this.accounting.drain((history,at)=>recordPaperHistory(db,this.client,[history],at));
    }).catch(()=>{});
    for (const market of ['KR', 'US'] as const) {
      const clock = marketClock(market, now);
      await setState('session-' + market, clock);
      await this.task('universe-' + market, 24 * 3600_000, async () =>
        saveUniverse(await loadUniverse(market)),
      );
      if (market === 'KR')
        await this.task('sector-codes', 24 * 3600_000, async () => saveSectorCodes(await loadSectorCodes()));
      if (clock.phase !== 'open') {
        // The ticker strip's stocks keep fresh daily closes regardless of the rotating universe scan.
        await this.task('tape-history-' + market, 6 * 3600_000, async () => {
          for (const t of tapeSymbols.filter((t) => t.market === market && t.kind === 'stock'))
            await saveHistory({ market, exchange: t.exchange!, symbol: t.symbol, name: t.label },
              await this.client.daily(market, t.symbol, t.exchange!), new Date());
        });
        for (const item of await scanItems(market, 4)) {
          try {
            await saveHistory(item, await this.client.daily(market, item.symbol, item.exchange), new Date());
          } catch {
            await db.query(
              "UPDATE instruments SET scanned_at=now()-interval '17 hours' WHERE market=$1 AND symbol=$2",
              [market, item.symbol],
            );
          }
        }
      }
    }
    this.changed();
  }
  // The leader owns a single bounded quote loop. It never awaits the transaction
  // loop, and queues at most one REST request on the shared throttled KIS client.
  private closed=false;
  private timer?:NodeJS.Timeout;
  private cycle?:Promise<void>;
  private streamRun?:Promise<void>;
  private polls=new QuotePolls();
  private phase:'closed'|'connecting'|'connected'|'disconnected'|'error'='closed';
  private denied=new Set<string>();
  private lastTickAt:string|null=null;
  private nextReport=0;
  private refreshAt=0;
  private recheck='';
  private nextPoll=0;
  private plan?:QuotePlan;
  start(){
    if(this.closed||this.timer||this.cycle)return;
    const run=()=>{
      if(this.closed)return;
      this.cycle=this.collect(new Date()).catch(async()=>{
        await setState('quote-feed',{phase:'error',ok:false,message:'시세 수집 재시도 대기'}).catch(()=>{});
      }).finally(()=>{
        if(!this.closed)this.timer=setTimeout(run,1000);
      });
    };
    run();
  }
  async collect(now:Date){
    const selected=selectedQuotes(+now);
    const clocks=(['KR','US'] as const).map(m=>marketClock(m,now));
    const active=clocks.some(c=>c.phase==='open');
    const fingerprint=clocks.map(c=>c.date+c.phase).join('/')+(active?selected.map(quoteKey).join(','):'');
    if(!this.plan||+now>=this.refreshAt||this.recheck!==fingerprint){
      const groups=active?await readQuoteUniverse():{holdings:[],orders:[],candidates:[],watch:[]};
      if(this.closed)return;
      this.plan=quotePlan(now,groups,selected);
      this.refreshAt=+now+(active?15_000:60_000);
      if(this.recheck!==fingerprint)this.nextReport=0;
      this.recheck=fingerprint;
      this.polls.sync(this.plan,+now);
      this.subscribe(this.plan);
    }
    const plan=this.plan;
    if(+now>=this.nextReport){
      const receiving=plan.stream.filter(i=>this.polls.recent(quoteKey(i),+now)).length;
      await setState('quote-feed',{phase:this.phase,requested:plan.stream.length,receiving,
        activeMarkets:plan.activeMarkets,overflow:plan.overflow,denied:this.denied.size,
        polling:[...plan.targets.values()].filter(t=>t.open&&!this.polls.recent(t.key,+now)).length,
        lastTickAt:this.lastTickAt});
      this.nextReport=+now+(active?10_000:30_000);
      this.changed();
    }
    if(this.closed||+now<this.nextPoll)return;
    const target=this.polls.next(plan,+now);
    if(!target)return;
    this.nextPoll=+now+2000;
    const {item,key}=target;
    const isIndex=item.exchange==='INDEX';
    let success=false;
    try {
      if(isIndex){
        const ix=await this.client.index(item.symbol as IndexSymbol);
        if(this.closed)return;
        if(this.polls.recent(key,Date.now())){success=true;return;}
        await db.query(
          'INSERT INTO quotes(market,symbol,name,price,currency,quality,as_of,source_day,daily_change_pct) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING',
          [item.market,item.symbol,item.name,ix.value,'POINT','지수 조회 · '+(ix.tradingDate??'기준일 미제공'),
           ix.receivedAt,ix.tradingDate,ix.changePercent]);
      }else{
        const quote=await this.client.quote(item.market,item.symbol,item.exchange);
        // A tick can arrive during an HTTP round trip. Never cover it with an undated snapshot.
        if(this.closed)return;
        if(this.polls.recent(key,Date.now())){success=true;return;}
        await recordQuote({...quote,name:item.name,quality:this.client.http.mode==='paper'?'모의 조회 · 지연 가능':'최근 조회'});
      }
      success=true;
      this.changed();
    }catch{
      // Preserve the last valid observation. A provider outage must not stop the socket.
    }finally{
      this.polls.completed(target,Date.now(),success);
      if(isIndex&&!this.closed)await setState('index-'+item.symbol,success?{ok:true}:{ok:false,message:'지수 조회 대기'});
    }
  }
  private subscribe(plan:QuotePlan){
    const key=plan.stream.map(i=>quoteKey(i)+':'+i.exchange).sort().join(',');
    if(this.basket===key&&this.sockets&&!this.sockets.signal.aborted)return;
    this.sockets?.abort();
    this.basket=key;
    this.denied.clear();
    this.lastTickAt=null;
    this.nextReport=0;
    if(!plan.stream.length){this.sockets=null;this.phase='closed';return;}
    const abort=new AbortController();
    this.sockets=abort;
    this.phase='connecting';
    this.streamRun=this.client.stream(plan.stream,(q:Quote)=>{
      if(abort.signal.aborted||this.closed)return;
      const t=plan.targets.get(quoteKey(q));
      if(!t||!t.open)return;
      this.lastTickAt=q.receivedAt;
      this.polls.received(q,Date.parse(q.sourceTime??q.receivedAt));
      this.enqueue({...q,name:t.item.name});
    },abort.signal,event=>{
      if(abort.signal.aborted||this.closed)return;
      if(event.state==='denied')this.denied.add(event.trId+':'+event.key);
      else if(event.state!=='subscribed'){
        this.phase=event.state;
        if(event.state==='connecting')this.denied.clear();
        this.nextReport=0;
      }
    }).catch(()=>{}).finally(()=>{
      if(this.sockets!==abort||this.closed)return;
      this.sockets=null;
      this.basket='';
      this.phase='disconnected';
      this.refreshAt=0;
      this.nextReport=0;
    });
  }
  async stop(){
    this.closed=true;
    clearTimeout(this.timer);
    this.sockets?.abort();
    clearTimeout(this.flushTimer);
    await Promise.allSettled([this.cycle,this.streamRun]);
    await this.flush();
  }
}

async function readQuoteUniverse():Promise<QuoteUniverse>{
  const holdings=(await db.query('SELECT holdings FROM valuations ORDER BY as_of DESC LIMIT 1')).rows[0]?.holdings??[];
  const orders=(await db.query<Instrument>(`SELECT o.market,o.exchange,o.symbol,coalesce(c.name,o.symbol) AS name
    FROM orders o LEFT JOIN candidates c ON c.id=o.candidate_id
    WHERE o.status IN ('sending','open','partial','uncertain','unknown')
      AND o.trading_date=(now() AT TIME ZONE CASE o.market WHEN 'KR' THEN 'Asia/Seoul' ELSE 'America/New_York' END)::date
    ORDER BY o.created_at DESC`)).rows;
  const candidates=(await db.query<Instrument>(`SELECT market,exchange,symbol,name FROM candidates
    WHERE created_at>now()-interval '2 days' ORDER BY created_at DESC LIMIT 80`)).rows;
  const watch=(await db.query<Instrument>(`SELECT market,exchange,symbol,name FROM (
    SELECT i.market,i.symbol,i.exchange,i.name,row_number() OVER(PARTITION BY i.market
      ORDER BY w.added_at DESC NULLS LAST,i.scanned_at DESC NULLS LAST,i.symbol) AS rank
    FROM instruments i LEFT JOIN watchlist w USING(market,symbol) WHERE i.active
  ) t WHERE rank<=12 ORDER BY rank,market`)).rows;
  return {holdings,orders,candidates,watch};
}
