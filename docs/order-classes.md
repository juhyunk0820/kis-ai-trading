# 주문 분류와 위임 한도

기준은 하나다. 종목·방향·수량·가격을 마지막으로 정한 주체가 AI나 규칙이면 자율 주문, 오너면 지시 주문이다. AX 대화에서 나온 주문은 자율 주문이 될 수 없다. 설계 배경은 2026-12-08 설계 문서 "AX 총괄 AI와 주문 체계 재설계"에 있다.

| 분류 | 해당 주문 (`candidates.origin`) | 확인 | 모의 계좌 | 실전 계좌 | 서버 규칙 |
| --- | --- | --- | --- | --- | --- |
| 자율 | 장전 AI 판단 (`strategy`), 자동 방식으로 채택한 전략 (`strategy`, source `adopted`) | 없음. 위임 한도가 범위를 정한다 | 한도 안이면 전송 | `settings.autonomous_live`가 켜져 있고 한도 안이면 전송. 꺼져 있으면 건별 승인(`/api/approve`) | DART 위험 공시, AI 재량 게이트, 위임 한도, 자율 주문 일시중지(`settings.running`) |
| 지시 | AX 대화 (`owner_chat`), 채택한 시그널 (`signal`), 확인한 제안 | 카드에서 한 번 | 확인 즉시 전송 | 대화 주문은 카드 안 비밀번호, 시그널은 `/api/approve` | 정규장, 호가, 주문가능 수량, 비상 정지(`settings.halted`) |
| 제안 | 위임 한도를 넘은 자율 주문 (`order_proposals`) | 오너가 확인하면 지시 주문 | 전송 안 함 | 전송 안 함 | 거래일이 지나면 확인할 수 없다 |

오너 확인은 `live_approvals`에 기록하고(모의 계좌의 제안 확인도 같다), 전송된 주문의 `orders.owner_approved_at`으로 남는다. 화면과 API는 `orderClass`(`autonomous`/`directed`)로 표시한다.

## 위임 한도 (`trading_mandate`)

| 항목 | 의미 | 비우면 |
| --- | --- | --- |
| `markets` | 자율 주문을 맡긴 시장 | 매수·매도 모두 제안이 된다 |
| `kr_order_max`, `us_order_max` | 1건 최대 매수 금액 (KRW, USD) | 제한 없음 |
| `kr_daily_buy_max`, `us_daily_buy_max` | 그날 자율 매수 합계 한도. 오너가 확인한 주문은 셈하지 않는다 | 제한 없음 |
| `max_weight_pct` | 매수 후 종목 평가액 / 순자산. 최근 3일 평가가 없거나 환율이 없으면 제안으로 보낸다 | 제한 없음 |
| `daily_loss_pct` | 최근 평가가 한국 시간 전날 마지막 평가보다 이만큼 내려가면 그날 자율 매수를 멈춘다. 입출금은 보정하지 않는다 | 제한 없음 |

매도는 위임 시장만 확인한다. 노출을 늘리지 않기 때문이다. 실전 자율 운용은 위임한 각 시장의 1건·하루 금액과 하루 손실 한도가 모두 있어야 켤 수 있고, 켜져 있는 동안에는 이 값을 비울 수 없다. 실전 계좌의 한도 변경과 자율 운용 켜기·끄기는 오너 비밀번호가 필요하고 `activity`에 남는다. 실전 활성화를 켜거나 끄면 자율 운용도 꺼진다.

## API

- `POST /api/mandate` `{expectedVersion, markets, orderMax:{KR,US}, dailyBuyMax:{KR,US}, maxWeightPct, dailyLossPct, password?}`
- `POST /api/autonomous-live` `{enabled, password}` (실전 전용)
- `POST /api/proposals` `{candidateId, decision:'accept'|'dismiss', password?}`
- `POST /api/control` `{action:'pause'|'resume'|'halt'|'unhalt'}`
- `POST /api/chat-actions/:id/confirm` `{selected?, password?}`: 실전 주문 카드는 `passwordRequired`가 참이고 비밀번호가 있어야 승인된다.
- `/api/snapshot`에 `halted`, `autonomousLive`, `mandate`, 후보별 `orderClass`·`proposal`, 주문별 `orderClass`가 추가됐다.

## 채택 전략 주문 (실행 라우터)

채택한 전략의 매매 의도는 `src/intent-router.ts`가 거래일에 주문 후보로 바꾼다. 자동 방식은 자율 주문(origin `strategy`, source `adopted`)이라 위임 한도 안에서 건별 승인 없이 나가고, 한도를 넘으면 다른 자율 주문처럼 제안이 된다. 알림 방식은 처음부터 제안(code `alert`)이고, 전략 예산이나 동시 보유 종목 수를 넘는 자동 매수도 제안(code `budget`)이 된다. 제안을 확인하면 지시 주문이다. 매도는 그 전략이 산 수량만 판다.
