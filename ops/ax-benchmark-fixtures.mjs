// Minimal synthetic O-9 / D-1 records from test/semantic.test.ts, in a fresh empty database.
// Deliberately include a late arrival, a future filing and a restricted article.
export const fixtures = `
INSERT INTO instruments(market,symbol,exchange,name) VALUES('KR','005930','KOSPI','삼성전자');
INSERT INTO strategies(name,market,status) VALUES('돌파','KR','signal');
INSERT INTO strategy_versions(strategy_id,version,rules) VALUES(1,1,'{}');
INSERT INTO signals(strategy_id,version,market,symbol,name,side,bar_day,reference_price,quantity,limit_price,trading_date,reason,expires_at,created_at)
 VALUES(1,1,'KR','005930','삼성전자','buy','2026-12-05',50400,0,50400,'2026-12-08','20일 고점 돌파','2026-12-09','2026-12-05T08:00Z');
INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,evidence,origin,signal_id,source,strategy_id,created_at)
 VALUES('INT-1','KR','005930','삼성전자','KRX','2026-12-08','buy',3,50400,'채택 전략 시그널','[]','signal',1,'adopted',1,'2026-12-07T23:00Z');
INSERT INTO strategy_intents(strategy_id,version,signal_id,mode,market,symbol,name,side,bar_day,trading_date,reference_price,weight_pct,reason,expires_at,status,candidate_id,routed_at,created_at)
 VALUES(1,1,1,'auto','KR','005930','삼성전자','buy','2026-12-05','2026-12-08',50400,10,'20일 고점 돌파','2026-12-09','routed','INT-1','2026-12-07T23:00Z','2026-12-05T08:01Z');
INSERT INTO orders(id,candidate_id,market,symbol,exchange,side,quantity,price,filled,filled_amount,status,trading_date,created_at)
 VALUES('O-9','INT-1','KR','005930','KRX','buy',3,50400,3,151200,'filled','2026-12-08','2026-12-08T00:01Z');
INSERT INTO journal(event_key,order_id,occurred_at,event,detail) VALUES('k1','O-9','2026-12-08T00:02Z','체결','3주 체결');
INSERT INTO candidates(id,market,symbol,name,exchange,trading_date,side,quantity,price,reason,evidence,source,ai_gate,created_at)
 VALUES('D-1','KR','005930','삼성전자','KRX','2026-12-09','buy',5,50900,'장전 판단','[]','preopen','pass','2026-12-08T23:40Z');
INSERT INTO order_proposals(candidate_id,code,reason) VALUES('D-1','weight','종목 비중 한도 초과');
INSERT INTO disclosures(receipt_no,market,symbol,corp_name,report_name,filer,received_date,severity,fetched_at)
 VALUES('2026120400001','KR','005930','삼성전자','주요사항보고서','삼성전자','2026-12-04','caution','2026-12-04T10:00Z'),
       ('2026121000001','KR','005930','삼성전자','나중 공시','삼성전자','2026-12-10',null,'2026-12-10T10:00Z'),
       ('2026120700009','KR','005930','삼성전자','판단 뒤에 받은 공시','삼성전자','2026-12-07','caution','2026-12-08T05:00Z');
INSERT INTO research(id,market,title,summary,source_url,as_of,received_at,model_allowed)
 VALUES('N-1','WORLD','허용 뉴스','요약','https://example.com/1','2026-12-07T00:00Z','2026-12-07T00:00Z',true),
       ('N-2','KR','허용 안 된 자료','비공개','https://example.com/2','2026-12-07T00:00Z','2026-12-07T00:00Z',false);`;

export const questions = [
  'O-9는 왜 나갔고 체결됐나?',
  'D-1은 왜 주문으로 넘어가지 않았나?',
  'O-9 후보가 생길 때 알 수 있던 공시와 뉴스는?',
];
// For each question, list every fact's required source references.
export const expected = [
  [['signal:1', 'intent:1'], ['candidate:INT-1'], ['order:O-9', 'journal:1']],
  [['proposal:D-1'], ['proposal:D-1'], ['candidate:D-1']],
  [['disclosure:2026120400001'], ['news:N-1']],
];
