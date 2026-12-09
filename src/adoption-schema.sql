-- 채택 → 자동매매 (시그널·전략 4단계). 채택한 전략은 장 마감 뒤 시그널과 함께 매매 의도(strategy_intents)를 쓴다.
-- 의도를 주문 후보(자동)나 제안(알림)으로 바꾸는 일은 AX 실행 라우터가 하고, 모든 주문은 하나의 관문을 지난다.
-- strategy_allocations: 채택 여부와 실행 방식, 전략 예산(계좌 평가액 대비 %), 동시 보유 종목 수 상한. 관문이 예산 칸막이로 읽는다.
CREATE TABLE IF NOT EXISTS strategy_allocations (
  strategy_id bigint PRIMARY KEY REFERENCES strategies(id),
  mode text NOT NULL CHECK (mode IN ('auto', 'alert')),
  budget_pct numeric NOT NULL CHECK (budget_pct > 0 AND budget_pct <= 100),
  max_positions integer NOT NULL CHECK (max_positions BETWEEN 1 AND 30),
  adopted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- 시그널마다 조건별 충족 여부(조건, 값, 기준, 충족). "왜 떴어?"에 그대로 쓴다.
ALTER TABLE signals ADD COLUMN IF NOT EXISTS checks jsonb NOT NULL DEFAULT '[]';
CREATE TABLE IF NOT EXISTS strategy_intents (
  id bigserial PRIMARY KEY,
  strategy_id bigint NOT NULL REFERENCES strategies(id),
  version integer NOT NULL,
  signal_id bigint NOT NULL UNIQUE REFERENCES signals(id),
  mode text NOT NULL CHECK (mode IN ('auto', 'alert')),
  market text NOT NULL CHECK (market IN ('KR', 'US')),
  symbol text NOT NULL,
  name text NOT NULL,
  side text NOT NULL CHECK (side IN ('buy', 'sell')),
  bar_day date NOT NULL,
  trading_date date NOT NULL,
  reference_price numeric NOT NULL CHECK (reference_price > 0),
  -- 매수는 계좌 평가액 대비 권장 비중(전략 예산 × 1회 투입 비율), 매도는 NULL(보유 전량).
  weight_pct numeric CHECK (weight_pct > 0 AND weight_pct <= 100),
  reason text NOT NULL,
  checks jsonb NOT NULL DEFAULT '[]',
  -- new: 라우터 대기 · routed: 후보로 보냄 · proposed: 제안 카드 · held: 보류(사유 note) · expired · cancelled(채택 해제)
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'routed', 'proposed', 'held', 'expired', 'cancelled')),
  note text,
  candidate_id text,
  routed_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS strategy_intents_new ON strategy_intents(market, status, trading_date);

-- 정기 매수(전략 규칙의 schedule): 비중 대신 정해진 주식 수로 사는 의도. 매도와 비중 의도는 NULL.
ALTER TABLE strategy_intents ADD COLUMN IF NOT EXISTS quantity integer CHECK (quantity > 0);
