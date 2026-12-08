ALTER TABLE instruments ADD COLUMN IF NOT EXISTS english_name text;
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'strategy'
  CHECK(origin IN ('strategy','owner_chat'));
CREATE TABLE IF NOT EXISTS chat_actions (
  message_id bigint PRIMARY KEY REFERENCES chat_messages(id),
  account_mode text NOT NULL CHECK(account_mode IN ('fixture','paper','live')),
  payload jsonb NOT NULL,
  title text NOT NULL, description text NOT NULL, confirm_label text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','done','cancelled','failed')),
  result text,
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS chat_action_items (
  message_id bigint NOT NULL REFERENCES chat_actions(message_id),
  seq integer NOT NULL CHECK(seq>0),
  title text NOT NULL,
  description text NOT NULL,
  payload jsonb,
  state text NOT NULL CHECK(state IN ('pending','invalid','approved','processing','done','skipped','failed')),
  result text,
  report_basis text,
  report_sources jsonb,
  report_commentary text,
  report_retry_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(message_id,seq)
);
-- 실전 카드 승인 때 오너 비밀번호를 확인한 시각. 실전 지시 주문은 이 기록이 있는 카드에서만 전송한다
-- (비밀번호 확인이 생기기 전에 승인된 묶음 카드는 다시 시작해도 실전으로 보내지 않는다).
ALTER TABLE chat_actions ADD COLUMN IF NOT EXISTS password_confirmed_at timestamptz;
