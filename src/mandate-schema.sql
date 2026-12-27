-- 주문 분류: 자율 주문(AI·규칙이 정함, 위임 한도 안에서 건별 승인 없이 전송)과 지시 주문(오너가 정함, 한 번 확인 후 전송).
-- halted = 비상 정지: 모든 신규 주문을 막는다. running = 자율 주문 허용(지시 주문에는 영향 없음).
ALTER TABLE settings ADD COLUMN IF NOT EXISTS halted boolean NOT NULL DEFAULT false;
-- Fence earlier reservations and approvals across a halt and subsequent release.
ALTER TABLE settings ADD COLUMN IF NOT EXISTS last_halt_at timestamptz;
-- 실전 계좌에서 자율 주문을 건별 승인 없이 보낼지. 오너 비밀번호로만 켜고, 실전 활성화가 바뀌면 꺼진다.
ALTER TABLE settings ADD COLUMN IF NOT EXISTS autonomous_live boolean NOT NULL DEFAULT false;

-- 운용 위임 한도. NULL은 제한 없음. 금액은 시장 통화(KR=KRW, US=USD).
CREATE TABLE IF NOT EXISTS trading_mandate (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  version bigint NOT NULL DEFAULT 1,
  markets text[] NOT NULL DEFAULT '{KR,US}' CHECK(markets <@ '{KR,US}'::text[]),
  kr_order_max numeric CHECK(kr_order_max > 0),
  us_order_max numeric CHECK(us_order_max > 0),
  kr_daily_buy_max numeric CHECK(kr_daily_buy_max > 0),
  us_daily_buy_max numeric CHECK(us_daily_buy_max > 0),
  max_weight_pct numeric CHECK(max_weight_pct > 0 AND max_weight_pct <= 100),
  daily_loss_pct numeric CHECK(daily_loss_pct > 0 AND daily_loss_pct <= 100),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO trading_mandate(singleton) VALUES(true) ON CONFLICT DO NOTHING;

-- 한도를 넘은 자율 주문은 버리지 않고 제안으로 남긴다. 오너가 확인하면 지시 주문(live_approvals 기록)이 된다.
CREATE TABLE IF NOT EXISTS order_proposals (
  candidate_id text PRIMARY KEY REFERENCES candidates(id),
  code text NOT NULL CHECK(code IN ('market','order','daily','weight','loss','alert','budget')),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
-- alert = 알림 방식으로 채택한 전략의 신호, budget = 전략 예산·동시 보유 한도를 넘은 채택 전략 매수 (src/intent-router.ts).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'order_proposals'::regclass AND conname = 'order_proposals_code_check'
                 AND pg_get_constraintdef(oid) LIKE '%budget%') THEN
    ALTER TABLE order_proposals DROP CONSTRAINT IF EXISTS order_proposals_code_check;
    ALTER TABLE order_proposals ADD CONSTRAINT order_proposals_code_check CHECK (code IN ('market','order','daily','weight','loss','alert','budget'));
  END IF;
END $$;
