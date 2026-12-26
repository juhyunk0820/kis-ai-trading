import { db } from './db.ts';
import { mode } from './config.ts';
import { KisClient, type IndexSymbol } from './kis/client.ts';
import { loadSectorCodes, loadUniverse } from './kis/universe.ts';
import { marketClock } from './market-calendar.ts';
import { tapeSymbols } from './market-tape.ts';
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

const indices: Record<IndexSymbol, string> = {
  KOSPI: '코스피',
  KOSDAQ: '코스닥',
  NASDAQ: '나스닥 종합',
  DOW: '다우 산업평균',
  SP500: 'S&P 500',
};

export function indexPollInterval(market: Market, now: Date) {
  const session = marketClock(market, now);
  if (session.phase === 'open') return 30_000;
  // A pre-open snapshot must not defer the first regular-session refresh for 15 minutes.
  if (session.phase === 'pre' && session.open) return Math.min(900_000, Date.parse(session.open) - +now);
  return 900_000;
}

export class MarketFeed {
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
    }
  }
  constructor(client: KisClient, changed: () => void) {
    this.client = client;
    this.changed = changed;
  }
  async task(name: string, interval: number, work: () => Promise<void>) {
    if ((this.next.get(name) ?? 0) > Date.now()) return;
    this.next.set(name, Date.now() + interval);
    try {
      await work();
      await setState(name, { ok: true });
    } catch {
      this.next.set(name, Date.now() + Math.min(interval, 60_000));
      await setState(name, { ok: false, message: '공급자 응답 또는 자료 확인 대기' });
    }
  }
  async tick(now: Date) {
    await this.task('account', 60_000, async () => {
      await recordBalance(await this.client.balances());
    });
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
    const symbols = Object.keys(indices) as IndexSymbol[];
    for (const symbol of symbols) {
      const market = symbol === 'KOSPI' || symbol === 'KOSDAQ' ? 'KR' : 'US';
      await this.task('index-' + symbol, indexPollInterval(market, new Date()), async () => {
        const ix = await this.client.index(symbol);
        await db.query(
          'INSERT INTO quotes(market,symbol,name,price,currency,quality,as_of,source_day,daily_change_pct) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING',
          [
            market,
            symbol,
            indices[symbol],
            ix.value,
            'POINT',
            '지수 조회 · ' + (ix.tradingDate ?? '기준일 미제공'),
            ix.receivedAt,
            ix.tradingDate,
            ix.changePercent,
          ],
        );
      });
    }
    await this.task('subscriptions', 60_000, async () => this.subscribe(now));
    this.changed();
  }
  async subscribe(now: Date) {
    const basket = new Map<string, Instrument>();
    const holdings =
      (await db.query('SELECT holdings FROM valuations ORDER BY as_of DESC LIMIT 1')).rows[0]?.holdings ?? [];
    const candidates = (
      await db.query(
        "SELECT market,exchange,symbol,name FROM candidates WHERE created_at>now()-interval '2 days' ORDER BY created_at DESC",
      )
    ).rows;
    const watch = (
      await db.query(
        'SELECT market,exchange,symbol,name FROM (SELECT *,row_number() OVER(PARTITION BY market ORDER BY scanned_at DESC NULLS LAST,symbol) n FROM instruments WHERE active) t WHERE n<=12 ORDER BY n,market',
      )
    ).rows;
    const tape = tapeSymbols.filter((t) => t.kind === 'stock')
      .map((t) => ({ market: t.market, exchange: t.exchange!, symbol: t.symbol, name: t.label }));
    for (const i of [...holdings, ...tape, ...candidates, ...watch])
      if (marketClock(i.market as Market, now).phase === 'open') basket.set(i.market + ':' + i.symbol, i);
    if (mode === 'live' && marketClock('KR', now).phase === 'open') {
      for (const symbol of ['KOSPI', 'KOSDAQ'] as const)
        basket.set('KR:' + symbol, { market: 'KR', exchange: 'INDEX', symbol, name: indices[symbol] });
    }
    const items = [...basket.values()]
      .sort((a, b) => Number(b.exchange === 'INDEX') - Number(a.exchange === 'INDEX'))
      .slice(0, 41);
    const poll = items.filter((i) => mode === 'paper' && i.market === 'US');
    for (const i of poll) {
      try {
        await recordQuote({
          ...(await this.client.quote(i.market, i.symbol, i.exchange)),
          name: i.name,
          quality: '모의 조회 · 지연 가능',
        });
      } catch {
        /* Retry on next subscription refresh. */
      }
    }
    const subscribed = items.filter((i) => !poll.includes(i));
    const key = subscribed
      .map((i) => i.market + i.symbol)
      .sort()
      .join(',');
    if (this.basket === key && this.sockets) return;
    this.sockets?.abort();
    this.basket = key;
    if (!subscribed.length) {
      this.sockets = null;
      return;
    }
    const abort = new AbortController();
    this.sockets = abort;
    void this.client
      .stream(
        subscribed,
        (q: Quote) => {
          const item = basket.get(q.market + ':' + q.symbol);
          this.enqueue({
            ...q,
            name: item?.name,
            quality: item?.exchange === 'INDEX' ? '지수 구독' : undefined,
          });
        },
        abort.signal,
      )
      .catch(() => {})
      .finally(() => {
        if (this.sockets === abort) {
          this.sockets = null;
          this.basket = '';
          void setState('stream', { ok: false, message: '구독 종료 · 다음 주기 재연결' }).catch(() => {});
        }
      });
    for (const item of subscribed.filter((i) => i.exchange !== 'INDEX')) {
      if (abort.signal.aborted) break;
      try {
        await recordQuote({
          ...(await this.client.quote(item.market, item.symbol, item.exchange)),
          name: item.name,
        });
      } catch {
        /* Other subscribed symbols continue independently. */
      }
    }
  }
  async stop() {
    this.sockets?.abort();
    clearTimeout(this.flushTimer);
    await this.flush();
  }
}
