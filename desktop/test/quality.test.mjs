import test from "node:test";
import assert from "node:assert/strict";
import {trial,budgetInput,parseStudy,dollars,seconds} from "../src/quality-text.ts";

test("유료 비교 승인에는 현재 모델·다른 후보·명시적 USD 한도를 함께 고정한다",()=>{
  assert.deepEqual(trial("ax","a"," b ","0.05"),{models:["a","b"],scope:"ax",maxUsd:0.05,maxCalls:56});
  assert.equal(trial("report","a","b","1").maxCalls,12);
  assert.deepEqual(trial("smoke","","b","1"),{models:["b"],scope:"smoke",maxUsd:1,maxCalls:1});
  for(const cap of ["","0","1e4","0.0000001","-1","1000001"])assert.equal(trial("ax","a","b",cap),null);
  for(const candidate of ["","a","x y","/"])assert.equal(trial("report","a",candidate,"2"),null);
});

test("운영 경고와 실험 차단 정책을 구분하고 오입력은 해제로 바꾸지 않는다",()=>{
  assert.deepEqual(budgetInput("","80",false,false),{limitUsd:null,warnPct:80,policy:"warn"});
  assert.equal(budgetInput("","80",true,false),null);
  assert.equal(budgetInput("1","80",false,true).policy,"block");
  for(const limit of ["0","-1","0.00000000001","abc"])assert.equal(budgetInput(limit,"80",false,false),null);
  assert.equal(budgetInput("2","100",false,false),null);
  assert.equal(dollars(0),"$0");assert.equal(dollars(null),"미확정");assert.equal(dollars(10),"$10");
  assert.equal(dollars(1e-10),"$0.0000000001");assert.equal(seconds(-1000),"-1.00초");
});

test("직접 측정은 6회가 담긴 v1 파일만 미리보기에 넘긴다",()=>{
  const data={version:1,study:"KIS AX paired review",attempts:[1,2,3,4,5,6],startedAt:"test",pairs:[],summary:[],meanHumanDifferenceMs:null};
  assert.deepEqual(parseStudy(JSON.stringify(data)),data);
  for(const input of ["bad","{}",JSON.stringify({...data,extra:""}),JSON.stringify({...data,attempts:[1]})])assert.throws(()=>parseStudy(input));
});
