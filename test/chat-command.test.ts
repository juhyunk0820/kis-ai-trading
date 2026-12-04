import test from 'node:test';
import assert from 'node:assert/strict';
import {parseChatCommand as parse} from '../src/chat-command.ts';

test('Korean action commands distinguish trade instructions from quotes and questions', () => {
  assert.deepEqual(parse('SK하이닉스 1주만 매수해봐'),{kind:'order',market:null,term:'SK하이닉스',quantity:1,side:'buy',price:null,currency:null});
  assert.deepEqual(parse('미국 AAPL 2주 230.50달러에 매도해줘'),{kind:'order',market:'US',term:'AAPL',quantity:2,side:'sell',price:230.5,currency:'USD'});
  for(const text of ['SK하이닉스 1주 매수할까?', '“SK하이닉스 1주 매수해봐”','SK하이닉스 0주 매수해줘','자동주문 재개하지 마','내 계좌 수익률이 궁금해']) assert.equal(parse(text),null);
  assert.equal(parse('국내 후보 수를 10개로 변경해줘')?.kind,'strategy');
  assert.equal(parse('자동주문 일시중지해줘')?.kind,'pause');
  assert.equal(parse('포트폴리오 평가서 작성해줘')?.kind,'report');
});
