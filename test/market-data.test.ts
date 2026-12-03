import test from 'node:test';
import assert from 'node:assert/strict';
import { accountView } from '../src/market-data.ts';
import type { AccountBalances } from '../src/kis/types.ts';
const account:AccountBalances={mode:'paper',receivedAt:'2026-12-03T01:00Z',totalNavKrw:null,exchangeRateUsdKrw:null,cash:{KRW:1000,USD:null},holdings:[{market:'US',exchange:'NASD',symbol:'AAPL',name:'Apple',currency:'USD',quantity:2,availableQuantity:2,averagePrice:100,price:120,marketValue:240}]};
test('missing USD and FX do not become zero or a plausible whole-account return',()=>{const v=accountView(account);assert.equal(v.cash,null);assert.equal(v.holdings[0].valueKrw,null);assert.equal(v.nav,null)});
test('uses only the broker-wide NAV and validated currency inputs',()=>{const v=accountView({...account,exchangeRateUsdKrw:1300,totalNavKrw:400000,cash:{KRW:1000,USD:5}});assert.equal(v.cash,7500);assert.equal(v.holdings[0].weightPct,78);});
