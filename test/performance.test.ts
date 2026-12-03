import test from 'node:test';
import assert from 'node:assert/strict';
import {portfolioHistory} from '../src/performance.ts';
test('capital deposits do not create performance and unreviewed periods remain unknown',()=>{
  const v=[{day:'a',valueKrw:100},{day:'b',valueKrw:220},{day:'c',valueKrw:200}];
  const result=portfolioHistory(v,new Map([['b',110]]),false);
  assert.equal(result[0],0);assert.ok(Math.abs(result[1]!-10)<0.000001);assert.equal(result[2],null);
});
