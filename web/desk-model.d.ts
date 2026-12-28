import type { Focus } from "./desk-core.js";

export type OrderBalance = {
  status: string;
  detail: string;
  asOf: string | null;
  startedAt: string | null;
  quantity: number | null;
  valueKrw: number | null;
  observedAt: string | null;
  observedFilled: number | null;
};
export type DeskRow = Focus & {
  key: string;
  symbol: string;
  name: string;
  origin: string;
  status: string;
  tone: "mint" | "warn" | "blue" | "muted";
  side?: "buy" | "sell";
  proposed: number | null;
  allowed: number | null;
  quantity: number | null;
  filled: number | null;
  price: number | null;
  receipt: boolean | null;
  reason: string;
  updatedAt: string | null;
  balance: OrderBalance | null;
  kind: string;
};
export type CheckItem = {
  title: string;
  detail: string;
  action: "order" | "account" | "market" | "aiops" | "evaluation";
  orderId?: string;
  market?: Focus["market"];
  at?: string;
};
// Server snapshots and /semantic/decisions entries can come from different app versions.
export function deskRows(snapshot: object, market: Focus["market"], day: string, entries?: readonly object[]): DeskRow[];
export function orderBalance(snapshot: object, order: object): OrderBalance;
export function checkItems(snapshot: object): CheckItem[];
export function execution(o:object):{status:string;tone:string;reason:string};
export function receiptReview(snapshot: {mode:string;canManageStrategy?:boolean},
  order: {status:string;receipt?:boolean}):{canLink:boolean;hint:string}|null;
