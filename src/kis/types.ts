export type AccountMode = 'paper' | 'live';
export type Market = 'KR' | 'US';
export type Currency = 'KRW' | 'USD';
export type UsExchange = 'NASD' | 'NYSE' | 'AMEX';

export interface KisCredentials {
  appKey: string;
  appSecret: string;
  account: string;
  product: string;
}

export interface Holding {
  market: Market;
  exchange: string;
  symbol: string;
  name: string;
  currency: Currency;
  quantity: number;
  availableQuantity: number | null;
  averagePrice: number | null;
  price: number | null;
  marketValue: number | null;
}

export interface AccountBalances {
  mode: AccountMode;
  receivedAt: string;
  holdings: Holding[];
  /** Cash is reported per currency; an unknown balance is never converted to zero. */
  cash: Record<Currency, number | null>;
  exchangeRateUsdKrw: number | null;
  /** Only a reconciled, account-wide KRW net asset figure belongs here. */
  totalNavKrw: number | null;
  /** KIS execution-basis overseas securities valuation at the broker's daily FX rate. */
  overseasSecuritiesKrw?: number | null;
}

export interface Quote {
  market: Market;
  symbol: string;
  currency: Currency | 'POINT';
  price: number;
  /** The broker may omit the source timestamp from snapshot responses. */
  sourceTime: string | null;
  receivedAt: string;
  kind: 'snapshot' | 'trade' | 'index';
  /** Percentage from this index event, never borrowed from another observation. */
  changePercent?: number | null;
  /** Receive order for ticks that share the same local millisecond. */
  sequence?: number;
}

export interface OrderRequest {
  market: Market;
  symbol: string;
  exchange?: string;
  side: 'buy' | 'sell';
  quantity: number;
  /** A positive limit in the instrument's currency. */
  price: number;
}

export interface OrderReceipt {
  brokerOrderId: string;
  branch: string | null;
  brokerTime: string | null;
}

export interface ExecutionQuery {
  market: Market;
  /** Both dates are YYYYMMDD as trading dates, not UTC timestamps. */
  from: string;
  to: string;
}

export interface BrokerOrder {
  originalOrderId?: string;
  market: Market;
  symbol: string;
  tradingDate: string;
  brokerOrderId: string;
  branch: string | null;
  side: 'buy' | 'sell';
  orderedQuantity: number;
  limitPrice?: number | null;
  /** Cumulative quantities and amounts: applying repeated snapshots as new fills overcounts. */
  filledQuantity: number;
  filledAmount: number | null;
  averageFillPrice: number | null;
  remainingQuantity: number | null;
  status: 'open' | 'partial' | 'filled' | 'cancelled' | 'rejected' | 'unknown';
}

export interface DailyPrice {
  tradingDate: string;
  /** Opening, high and low prices; null when KIS omits them or sends a non-positive value. */
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volume: number | null;
}

export interface Instrument {
  englishName?: string;
  market: Market;
  exchange: string;
  symbol: string;
  name: string;
  /** Classification and size from the KIS master file, when the master carries them. */
  meta?: InstrumentMeta;
}

export interface InstrumentMeta {
  /** KRX index-sector codes (4 digits) for KR; null when blank. */
  sectorLarge: string | null;
  sectorMedium: string | null;
  sectorSmall: string | null;
  /** KIS overseas industry classification code for US; null for KR. */
  industryCode: string | null;
  /** Previous-day market capitalisation in KRW (KR master only). */
  marketCapKrw: number | null;
  listedShares: number | null;
  tradingHalted: boolean | null;
  administrative: boolean | null;
  /** KRX market warning: 00 none, 01 caution, 02 warning, 03 risk. */
  marketWarning: string | null;
}

export interface SectorCode {
  /** Leading market division digit of the KIS index-code master. */
  division: string;
  code: string;
  name: string;
}

export interface BrokerGateway {
  balances(): Promise<AccountBalances>;
  quote(market: Market, symbol: string, exchange?: string): Promise<Quote>;
  order(request: OrderRequest): Promise<OrderReceipt>;
  executions(query: ExecutionQuery): Promise<BrokerOrder[]>;
}
