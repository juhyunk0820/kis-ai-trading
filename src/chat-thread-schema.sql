CREATE TABLE IF NOT EXISTS chat_threads (
  id text PRIMARY KEY,
  title text NOT NULL,
  last_message_id bigint NOT NULL DEFAULT 0
);
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS thread_id text REFERENCES chat_threads(id);
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS request_id text;
INSERT INTO chat_threads(id,title) VALUES ('previous-messages','이전 대화') ON CONFLICT DO NOTHING;
UPDATE chat_messages SET thread_id='previous-messages' WHERE thread_id IS NULL;
UPDATE chat_threads SET last_message_id=(SELECT max(id) FROM chat_messages WHERE thread_id='previous-messages')
WHERE id='previous-messages' AND last_message_id < (SELECT max(id) FROM chat_messages WHERE thread_id='previous-messages');
ALTER TABLE chat_messages ALTER COLUMN thread_id SET NOT NULL;
ALTER TABLE chat_messages ALTER COLUMN thread_id SET DEFAULT 'previous-messages';
CREATE UNIQUE INDEX IF NOT EXISTS chat_thread_requests ON chat_messages(thread_id,request_id);
CREATE INDEX IF NOT EXISTS chat_thread_messages ON chat_messages(thread_id,id DESC);
CREATE INDEX IF NOT EXISTS chat_threads_recent ON chat_threads(last_message_id DESC);
