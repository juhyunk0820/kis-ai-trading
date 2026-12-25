import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import {basketBudget,matchedPower,powerPanel,type PowerScan} from '../src/us-power.ts';

const stamp='2026-12-03T14:00:00Z';
const sample={symbol:'XAAA',exchange:'NASD',price:100,quantity:3,afterExchangeQuantity:50,
  overseasQuantity:50,exchangeRate:1400,checkedAt:stamp,amountUsd:320};
const cash={cashKrw:420000,cashUsd:0,exchangeRate:1400};
const scan:PowerScan={...cash,day:'2026-12-03',items:[sample],total:1,checked:1,verified:1,buyable:1,
  checkedAt:stamp,status:'ready',budgetUsd:320,reason:''};
test('동일한 예산은 합산하지 않고 KIS의 명시적인 0달러와 금액 누락을 구분한다',()=>{
  assert.equal(basketBudget([sample,{...sample,amountUsd:311}]),311);
  assert.equal(basketBudget([{...sample,amountUsd:0}]),0);
  assert.equal(basketBudget([{...sample,amountUsd:null}]),300);
  assert.equal(basketBudget([{...sample,quantity:null}]),null);
  assert.equal(basketBudget([{...sample,quantity:0}]),0);
});
test('거래일·거래소·가격·시각이 어긋난 조회를 재사용하지 않고 미판단과 보류를 구분한다',()=>{
  const now=Date.parse(stamp);
  assert.equal(matchedPower(scan,scan.day,[sample],now)?.items[0].quantity,3);
  for(const change of [{symbol:'NEW'},{exchange:'NYSE'},{price:101}])
    assert.equal(matchedPower(scan,scan.day,[{...sample,...change}],now)?.items[0].quantity,null);
  assert.equal(matchedPower(scan,'2026-12-04',[sample],now),undefined);
  assert.equal(matchedPower(scan,scan.day,[sample],now+600000),undefined);
  assert.equal(matchedPower({...scan,status:'checking'},scan.day,[sample],now),undefined);
  assert.equal(powerPanel(scan,scan.day,undefined,new Date(now),cash).reviewed,false);
  assert.equal(powerPanel(scan,scan.day,undefined,new Date(now+600000),cash).budgetUsd,null);
});

const connection = process.env.TEST_EXTERNAL_DATABASE_URL;
test('미국 자동매매는 USD 0일 때 KIS 확인 수량과 공통 예산을 적용하고 주문 직전 재검증한다', {
  skip: !connection,
}, async () => {
  const pool = new pg.Pool({ connectionString: connection });
  const schema = 'test_us_power_' + randomUUID().replaceAll('-', '');
  try {
    await pool.query('CREATE SCHEMA ' + schema);
    const probe = spawnSync(process.execPath, [fileURLToPath(new URL('./support/us-buying-power.mjs', import.meta.url)), schema], {
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        APP_MODE: 'paper',
        DATABASE_URL: connection,
        PGOPTIONS: '-c search_path=' + schema,
        DATA_DIR: '/no-credentials-in-us-power-test',
      },
    });
    assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
  } finally {
    await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await pool.end();
  }
});
