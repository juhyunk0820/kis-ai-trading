import {inDatabase,skip} from './support/ontology.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {seedShadow} from './support/shadow-fixture.ts';
import {scheduled,coverageReview} from '../src/comparison-coverage.ts';

test('휴장, 미확정, 장중과 미국 조기 마감은 서로 구분한다',()=>{
  const day=(period:string,t:string)=>scheduled('US',new Date(t),{period,market:'US'});
  assert.deepEqual(day('2026-11-26','2026-11-27T18:00Z').days,[]);
  assert.deepEqual(day('2026-11-27','2026-11-27T17:59Z').days,[]);
  assert.deepEqual(day('2026-11-27','2026-11-27T18:00Z').days,['2026-11-27']);
  assert.deepEqual(scheduled('KR',new Date('2027-11-19T12:00Z'),{market:'KR',period:'2027-11-18'}).unknown,['2027-11-18']);
});
test('실행과 원본이 모두 없는 1일도 19/20회에 포함하고 누락 지수 및 20일 만기를 경고한다',{skip},()=>inDatabase(async db=>{
  const now=new Date('2026-12-08T22:00Z');
  const days=scheduled('US',now).days;
  assert.equal(days.length,20);
  for(const d of days.toReversed())if(d!==days[1])await seedShadow(db,'US',d);
  const review=await coverageReview(db,now);
  assert.equal(review[1].value,'19 / 20회');
  assert.equal(review[1].state,'warning');
  assert(review[1].note.includes(days[1]+' 실행·원본 미확인'));
  const close=await coverageReview(db,now,{period:days[0],market:'US'});
  assert.equal(close[0].value,'1 / 1회');
  assert.equal(close[1].value,'0 / 3건');
  assert.match(close[1].note,/NVDA 20일/);
  assert.equal((await db.query('SELECT * FROM comparison_sources')).rowCount,0);
}));
