import type { Currency, Market } from './kis/types.ts';

export type AssetItem = {
  id: string;
  kind: 'stock' | 'cash';
  label: string;
  market: Market | null;
  symbol: string | null;
  quantity: number | null;
  amount: number | null;
  weightPct: number | null;
};

export type AssetGroup = {
  label: string;
  currency: Currency;
  total: number | null;
  items: AssetItem[];
};

export type AssetAllocation = {
  scope: 'combined' | 'byCurrency' | 'unavailable';
  groups: AssetGroup[];
  notice: string | null;
};
