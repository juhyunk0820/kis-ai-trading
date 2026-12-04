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
