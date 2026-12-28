# 시세 수집과 품질 확인

[수집 목차](data/README.md) · [KIS 구독·대체 조회·호가](data/kis/quotes.md) · [분봉과 일봉](data/kis/history.md) · [잔고와 주문 대사](data/kis/account.md)

시세는 운용 데스크와 종목 상세의 관측 자료다. 주문 전 가격·구매력·보유량 검사는 기존 주문 경로에서 다시 한다. 장중 구독이 늘어나도 장전 GPT 판단 횟수와 실전 승인 규칙은 그대로다.

## 수집 흐름

```mermaid
flowchart LR
  L[서버 리더] --> Q[시세 수집 루프]
  L --> T[주문 대사와 매매 판단]
  Q --> S{구독 가능한 채널}
  S -->|국내·미국 종목 및 국내 지수| W[KIS WebSocket]
  W --> V[종목·거래소·시각 확인]
  S -->|미국 지수| P[REST 순환 조회]
  W -->|미수신·거절·한도 초과| P
  V --> B[시세 묶음 저장]
  P --> B
  B --> H[(시세 이력과 종목별 최신 값)]
  H --> D[오너 웹과 Windows 화면 갱신]
  W -->|선택 종목 호가| O[호가 단기 캐시]
  O --> D
```

| 대상 | 우선 경로 | 미수신 시 처리 |
|---|---|---|
| 코스피·코스닥 | H0UPCNT0 | 지수 조회와 장후 종가 확인 |
| 국내·미국 주식 | H0STCNT0·HDFSCNT0 | 종목별 순환 조회 |
| 선택 종목 호가 | H0STASP0·HDFSASP0 | 국내 호가·미국 1호가 조회, 빈 응답과 오류는 재시도 간격 확대 |
| 나스닥 종합·다우·S&P 500 | FHKST03030100 조회 | 장중 목표 간격 15초, 주문·API 부하와 재시도에 따라 늘어날 수 있음 |

[KIS 국내 구독 예제](https://github.com/koreainvestment/open-trading-api/blob/main/examples_user/domestic_stock/domestic_stock_functions_ws.py), [해외 구독 예제](https://github.com/koreainvestment/open-trading-api/blob/main/examples_user/overseas_stock/overseas_stock_functions_ws.py), [공식 API 목록](https://apiportal.koreainvestment.com/apiservice-apiservice)을 기준으로 한다. 미국 지수는 별도 실시간 구독을 확인하지 못했다. 분봉 시각을 현재 지수의 원본 시각으로 대입하지 않는다.

## 판독 방법

- **시장 탐색 → 시장·후보**에서 웹은 **전체 시세 및 확정 종가**를 펼치고 Windows는 **상세 닫기**로 돌아와 **시장 시세**를 확인한다. 최근 30초 수신 수는 원본 시각 기준으로 최근 데이터가 확인된 등록 대상 수다. 구독 승인 응답만 받은 종목은 포함하지 않는다. 호가 등록은 별도다.
- 시세 37자리와 상세 호가 최대 4자리를 한 연결에서 공유한다. 국내 지수, 열린 상세, 당일 미결 주문, 보유, 고정 종목, 최근 후보, 관심·관찰 순이다. 한도 밖 대상도 대체 조회 목록에 남긴다.
- 대체 조회는 기존 KIS 호출 제한기를 공유하고 한 번에 한 요청만 진행한다. 원본 시각 기준 30초 안에 체결이 확인되면 조회를 건너뛴다. 거래가 드문 종목도 최근 수신 수에서 빠질 수 있다. 화면의 장중 구독 표시는 원본·수신 시각 모두 5분 미만이며 해당 거래일 정규장인 경우에만 켜진다.
- 데이터가 없는 구간은 임의로 채우지 않는다. 거래소 기준일과 한국 수신 시각을 구분하고, 미국 분봉은 미 동부와 한국 시각을 대조한다. 지수 등락률은 가격과 같은 관측값을 쓴다. 장중에는 이전 확정 종가를 따로 유지한다.
- 모의 계좌의 전체 순자산 자료가 없으면 홈의 보유 자산 합계는 참고용이다. 순자산 및 순입출금 기록 없이 계좌 수익률을 확정하지 않는다.

## 검증 범위

v0.3.0 점검 기록에는 2026-12-26 휴장 중 모의 서버의 미국 주식 체결·호가, 국내 주식 체결, 국내 두 지수 구독 승인과 미국 분봉·주요 지수 조회가 남아 있다. 당시 미국 호가에는 매수·매도 가격이 없었다. 해당 기록만으로 현재 장중 수신 품질을 판단할 수 없다. [기존 점검 #118](https://github.com/juhyunk0820/kis-ai-trading/issues/118)

`node --test test/kis-stream.test.ts test/quote-plan.test.ts test/market-tape.test.ts`로 [구독 키와 재연결](../test/kis-stream.test.ts), [조회 우선순위](../test/quote-plan.test.ts), [표시 상태](../test/market-tape.test.ts)를 확인한다. 실제 점검은 같은 시장의 정규장에서 원본과 수신 시각, 구독 수신 수, 대체 조회와 호가 상태를 함께 비교한다.
