import test from 'node:test';
import assert from 'node:assert/strict';
import {parseChatCommand as parse} from '../src/chat-command.ts';

test('Korean action commands distinguish trade instructions from quotes and questions', () => {
  assert.deepEqual(parse('SK하이닉스 1주만 매수해봐'),{kind:'order',market:null,term:'SK하이닉스',quantity:1,side:'buy',price:null,currency:null});
  assert.deepEqual(parse('미국 AAPL 2주 230.50달러에 매도해줘'),{kind:'order',market:'US',term:'AAPL',quantity:2,side:'sell',price:230.5,currency:'USD'});
  for(const text of ['SK하이닉스 1주 매수할까?', '“SK하이닉스 1주 매수해봐”','자동주문 재개하지 마','내 계좌 수익률이 궁금해']) assert.equal(parse(text),null);
  assert.equal(parse('국내 후보 수를 10개로 변경해줘')?.kind,'strategy');
  assert.equal(parse('자동주문 일시중지해줘')?.kind,'pause');
  assert.equal(parse('포트폴리오 평가서 작성해줘')?.kind,'report');
});

test('the two owner messages recognize quantity, ticker and direction before the analysis model', () => {
  assert.deepEqual(parse('삼성전자(005930) 5개만 매수해봐.'),{
    kind:'order',term:'삼성전자',symbol:'005930',quantity:5,side:'buy',market:null,price:null,currency:null});
  assert.deepEqual(parse('하이닉스 1주 매수해봐.'),{
    kind:'order',term:'하이닉스',quantity:1,side:'buy',market:null,price:null,currency:null});
  assert.deepEqual(parse('미국 Apple Inc. (aapl)을 2개를 230.50달러에 매도 주문해 주세요.'),{
    kind:'order',term:'Apple Inc.',symbol:'AAPL',quantity:2,side:'sell',market:'US',price:230.5,currency:'USD'});
  assert.deepEqual(parse('국내 삼성전자 （005930） 1,000주만을 190,000원에 사줘'),{
    kind:'order',term:'삼성전자',symbol:'005930',quantity:1000,side:'buy',market:'KR',price:190000,currency:'KRW'});
});

test('incomplete direct requests ask for order details and never fall through to the analysis model', () => {
  for (const input of ['삼성전자 매수해봐','삼성전자 다섯 개 매수해줘','삼성전자 0주 매수해줘','하이닉스 1.2개 매도해줘',
    '하이닉스 2147483648주 매수해줘','삼성전자 1주 12,34원에 매수해줘','삼성전자 1주 0원에 매수해줘']) {
    assert.deepEqual(parse(input),{kind:'order_help'},input);
  }
  for (const input of ['삼성전자 분기 매출을 조사해줘','삼성전자(005930) 5개 매수해도 돼?',
    '가격이 오르면 하이닉스 1주 매수해줘','예를 들어 삼성전자 5개 매수해봐','삼성전자 1주 매수하지 마',
    '"삼성전자(005930) 5개만 매수해봐"라고 보냈어','하이닉스 1주 매도하는 방법을 알려줘']) {
    assert.equal(parse(input),null,input);
  }
});

test('recurring buy requests go to the supervisor as strategies, not one-time orders', () => {
  for (const input of ['매일 장이 열리면 삼성전자 주식을 1주 매수하는 전략을 실행해봐','매일 장이 열리면 삼성전자 1주 매수해줘',
    '장이 열리면 매일 삼성전자 주식 1주 매수','매주 삼성전자 1주 매수해줘','매월 애플 2주씩 사줘','날마다 삼성전자 1주 사줘','삼성전자 매일 1주 매수해줘','매주 1주씩 애플 매수해줘']) {
    assert.equal(parse(input),null,input);
  }
  assert.deepEqual(parse('삼성전자 1주 매수해줘'),{kind:'order',term:'삼성전자',quantity:1,side:'buy',market:null,price:null,currency:null});
});

test('control words that contain 매 are not mistaken for recurring buys', () => {
  assert.deepEqual(parse('자동 매매 일시중지'),{kind:'pause'});
  assert.deepEqual(parse('자동매매 일시중지해줘'),{kind:'pause'});
});
