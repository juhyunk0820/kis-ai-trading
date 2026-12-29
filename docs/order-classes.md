# 주문 분류와 위임 한도

[매매와 주문](trading/README.md) · [실제 제어 화면과 접수·체결 흐름](trading/execution.md) · [규칙 전략 채택](trading/rules.md)

기준은 하나다. 종목·방향·수량·가격을 마지막으로 정한 주체가 AI나 규칙이면 자율 주문, 오너면 지시 주문이다. AX 대화에서 나온 주문은 자율 주문이 될 수 없다. 설계 배경은 2026-12-08 설계 문서 "AX 총괄 AI와 주문 체계 재설계"에 있다.

| 분류 | 해당 주문 (`candidates.origin`) | 확인 | 모의 계좌 | 실전 계좌 | 서버 규칙 |
| --- | --- | --- | --- | --- | --- |
| 자율 | 장전 AI 판단 (`strategy`), 자동 방식으로 채택한 전략 (`strategy`, source `adopted`) | 없음. 위임 한도가 범위를 정한다 | 한도 안이면 전송 | `settings.autonomous_live`가 켜져 있고 한도 안이면 전송. 꺼져 있으면 건별 승인(`/api/approve`) | 국내 전략 매수의 DART 위험 공시, [장전 AI 신규 매수의 성적 제한](trading/ai-gate.md), 위임 한도, 자율 주문 일시중지(`settings.running`) |
| 지시 | AX 대화 (`owner_chat`), 직접 채택한 시그널 (`signal`), 확인한 제안 | 오너가 조건을 확인 | 정규장에 검사 통과 후 전송 가능. 자율 일시중지 중에도 가능 | 대화 주문은 카드 안 비밀번호, 시그널은 `/api/approve` | 정규장, 호가, 주문가능 수량, 비상 정지(`settings.halted`) |
| 제안 | 위임 범위 밖 주문 또는 채택 전략 알림·예산 초과 (`order_proposals`) | 오너가 확인하면 지시 주문 | 확인 전 전송 안 함 | 확인 전 전송 안 함 | 거래일이 지나면 확인할 수 없다 |

오너 확인은 `live_approvals`에 기록하고(모의 계좌의 제안 확인도 같다), 전송된 주문의 `orders.owner_approved_at`으로 남는다. 화면과 API는 `orderClass`(`autonomous`/`directed`)로 표시한다.

## 위임 한도 (`trading_mandate`)

| 항목 | 의미 | 비우면 |
| --- | --- | --- |
| `markets` | 자율 주문을 맡긴 시장 | 매수·매도 모두 제안이 된다 |
| `kr_order_max`, `us_order_max` | 1건 최대 매수 금액 (KRW, USD) | 제한 없음 |
| `kr_daily_buy_max`, `us_daily_buy_max` | 그날 자율 매수 합계 한도. 오너가 확인한 주문은 셈하지 않는다 | 제한 없음 |
| `max_weight_pct` | 당일 평가액에 아직 반영되지 않은 매수 체결분과 유효 잔량, 이번 매수 금액을 더해 순자산으로 나눈다. 평가·환율·수량 대사에 공백이 있으면 제안으로 보낸다 | 제한 없음 |
| `daily_loss_pct` | 한국 시간 전날의 마지막 순자산과 오늘의 최신 순자산으로 계산한다. 어느 한쪽을 확인하지 못하거나 손실이 기준에 닿으면 자율 매수를 보류한다. 입출금은 보정하지 않는다 | 제한 없음 |

매도는 위임 시장만 확인한다. 노출을 늘리지 않기 때문이다. 실전 자율 운용은 위임한 각 시장의 1건·하루 금액과 하루 손실 한도가 모두 있어야 켤 수 있고, 켜져 있는 동안에는 이 값을 비울 수 없다. 실전 계좌의 한도 변경과 자율 운용 켜기·끄기는 오너 비밀번호가 필요하고 `activity`에 남는다. 실전 활성화를 켜거나 끄면 자율 운용도 꺼진다.

## 정지와 재개 (v0.9.1)

비상 정지는 지시·자율 주문의 새 전송을 함께 막는다. 정지 전에 개시한 주문은 대사를 계속하고, 응답이 끊기면 자동 재전송하지 않는다. 이전 주문 카드·예약으로 다시 제출할 수 없다. 비상 정지 해제 후에는 지시 주문을 새로 요청할 수 있다. 자율 주문은 따로 재개해야 한다. 정지와 일시중지는 이전 앱에서도 가능하다. 해제·재개·제안 승인에는 확인 창을 열 때 받은 `settingsVersion` 문자열을 `expectedVersion`으로 보내야 한다. 버전이 다르면 현재 상태를 다시 확인한다.

모의 계좌에서 증권사 순자산을 받지 못한 경우, 화면의 자산 합계는 주문 한도 계산용 순자산을 대신할 수 없다. 비중 또는 손실 한도를 설정했다면 필요한 평가가 확인될 때까지 자율 매수를 보류한다. 비중 검사는 지시 주문과 식별된 외부 매수도 포함한다. 누적 체결대금이 없을 때는 해당 매수 지정가까지 예약한다. 최근 매수 체결분과 체결 전후의 잔고 증가가 맞지 않으면 해당 종목은 대사를 기다린다. 같은 기간 매도나 입출고로 수량이 줄어든 경우에도 보류될 수 있다.

## API

- `POST /api/mandate` `{expectedVersion, markets, orderMax:{KR,US}, dailyBuyMax:{KR,US}, maxWeightPct, dailyLossPct, password?}`
- `POST /api/autonomous-live` `{enabled, password}` (실전 전용)
- `POST /api/proposals` `{candidateId, decision:'accept'|'dismiss', expectedVersion?, password?}`
- `POST /api/control` `{action:'pause'|'resume'|'halt'|'unhalt', expectedVersion?, password?}`
- `POST /api/chat-actions/:id/confirm` `{selected?, password?}`: 실전 주문 카드는 `passwordRequired`가 참이고 비밀번호가 있어야 승인된다.
- `/api/snapshot`에 `halted`, `autonomousLive`, `mandate`, 후보별 `orderClass`·`proposal`, 주문별 `orderClass`가 추가됐다.

## 채택 전략 주문 (실행 라우터)

채택한 전략의 매매 의도는 `src/intent-router.ts`가 거래일에 주문 후보로 바꾼다. 자동 방식은 자율 주문(origin `strategy`, source `adopted`)이라 위임 한도 안에서 건별 승인 없이 나가고, 한도를 넘으면 다른 자율 주문처럼 제안이 된다. 알림 방식은 처음부터 제안(code `alert`)이고, 전략 예산이나 동시 보유 종목 수를 넘는 자동 매수도 제안(code `budget`)이 된다. 제안을 확인하면 지시 주문이다. 매도는 그 전략이 산 수량만 판다.
