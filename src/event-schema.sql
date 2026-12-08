-- 이벤트 기록(app_events): 앱에서 일어난 일을 한 줄씩 남긴다. AX 알림 피드와 보고서 AI가 이것만 읽는다.
-- 주문·제안·운용 제어·위임 한도·시그널·전략 정지·보고서·주간 리뷰는 아래 트리거가 기록하므로, 어느 경로로 바뀌어도 빠지지 않는다.
-- 새 기능은 recordEvent(src/events.ts)로 직접 쓴다. kind는 '영역.동작' 형식(예: strategy.demoted, data.backfill.progress).
CREATE TABLE IF NOT EXISTS app_events (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL CHECK (kind ~ '^[a-z]+(\.[a-z_]+)+$' AND length(kind) <= 60),
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'notice', 'warning', 'critical')),
  market text CHECK (market IN ('KR', 'US')),
  subject text CHECK (length(subject) <= 120),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  body text NOT NULL DEFAULT '' CHECK (length(body) <= 2000),
  data jsonb NOT NULL DEFAULT '{}',
  dedupe text UNIQUE CHECK (length(dedupe) <= 200)
);
CREATE INDEX IF NOT EXISTS app_events_at ON app_events (at DESC, id DESC);
CREATE INDEX IF NOT EXISTS app_events_kind ON app_events (kind, at DESC);

-- 주문 출처: origin 'strategy'는 장전 AI 판단(preopen)과 채택 전략(adopted)을 함께 뜻하므로, 어느 쪽인지와 전략을 따로 남긴다.
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS source text CHECK (source IN ('preopen', 'adopted'));
ALTER TABLE candidates ADD COLUMN IF NOT EXISTS strategy_id bigint REFERENCES strategies(id);
UPDATE candidates SET source = 'preopen' WHERE origin = 'strategy' AND source IS NULL AND strategy_id IS NULL;

-- 기록은 본 작업을 절대 막지 않는다: 실패하면 경고만 남기고 넘어간다.
CREATE OR REPLACE FUNCTION app_event_put(p_kind text, p_severity text, p_market text, p_subject text, p_title text, p_body text, p_data jsonb, p_dedupe text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO app_events(kind, severity, market, subject, title, body, data, dedupe)
  VALUES (p_kind, p_severity, p_market, p_subject, left(p_title, 200), left(coalesce(p_body, ''), 2000), coalesce(p_data, '{}'), p_dedupe)
  ON CONFLICT (dedupe) DO NOTHING;
EXCEPTION WHEN others THEN
  RAISE WARNING 'app_events: % (%)', SQLERRM, p_kind;
END $$;

CREATE OR REPLACE FUNCTION app_event_order() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
  who text;
  label text;
  kind text;
  sev text := 'info';
  verb text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status AND NEW.filled IS NOT DISTINCT FROM OLD.filled THEN RETURN NULL; END IF;
  SELECT x.name, x.origin, x.source, s.name AS strategy INTO c
    FROM candidates x LEFT JOIN strategies s ON s.id = x.strategy_id WHERE x.id = NEW.candidate_id;
  who := CASE
    WHEN NEW.owner_approved_at IS NOT NULL OR c.origin IN ('owner_chat', 'signal') THEN '지시'
    WHEN c.origin = 'strategy' THEN '자율'
    ELSE '외부' END;
  label := coalesce(c.name, NEW.symbol) || ' ' || NEW.quantity || '주 ' || CASE NEW.side WHEN 'buy' THEN '매수' ELSE '매도' END;
  CASE NEW.status
    WHEN 'open' THEN kind := 'order.sent'; verb := '접수';
    WHEN 'partial' THEN kind := 'order.partial'; verb := '일부 체결 ' || NEW.filled || '/' || NEW.quantity || '주';
    WHEN 'filled' THEN kind := 'order.filled'; verb := '체결';
    WHEN 'rejected' THEN kind := 'order.rejected'; verb := '거절'; sev := 'warning';
    WHEN 'not_sent' THEN kind := 'order.not_sent'; verb := '미전송'; sev := 'notice';
    WHEN 'uncertain' THEN kind := 'order.uncertain'; verb := '접수 여부 확인 필요'; sev := 'critical';
    WHEN 'cancelled' THEN kind := 'order.cancelled'; verb := '취소';
    ELSE RETURN NULL;
  END CASE;
  PERFORM app_event_put(kind, sev, NEW.market, 'order:' || NEW.id,
    '[' || who || '] ' || label || ' ' || verb,
    concat_ws(' · ', CASE c.source WHEN 'preopen' THEN '장전 AI 판단' WHEN 'adopted' THEN coalesce(c.strategy, '채택 전략') END,
      CASE c.origin WHEN 'owner_chat' THEN 'AX 대화' WHEN 'signal' THEN '시그널 채택' END,
      '지정가 ' || NEW.price::text),
    jsonb_build_object('order', NEW.id, 'candidate', NEW.candidate_id, 'symbol', NEW.symbol, 'side', NEW.side,
      'quantity', NEW.quantity, 'filled', NEW.filled, 'status', NEW.status, 'class', who, 'source', c.source),
    'order:' || NEW.id || ':' || NEW.status || ':' || NEW.filled);
  RETURN NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'app_events trigger %: %', TG_NAME, SQLERRM;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER app_event_order AFTER INSERT OR UPDATE OF status, filled ON orders
  FOR EACH ROW EXECUTE FUNCTION app_event_order();

CREATE OR REPLACE FUNCTION app_event_proposal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NULL; END IF;
  SELECT name, symbol, market, side, quantity, price INTO c FROM candidates WHERE id = NEW.candidate_id;
  IF TG_OP = 'INSERT' THEN
    PERFORM app_event_put('proposal.created', 'notice', c.market, 'candidate:' || NEW.candidate_id,
      '[제안] ' || coalesce(c.name, c.symbol) || ' ' || c.quantity || '주 ' || CASE c.side WHEN 'buy' THEN '매수' ELSE '매도' END
        || CASE NEW.code WHEN 'alert' THEN ' · 채택 전략 알림' WHEN 'budget' THEN ' · 전략 예산 초과' ELSE ' · 위임 한도 초과' END,
      NEW.reason, jsonb_build_object('candidate', NEW.candidate_id, 'code', NEW.code), 'proposal:' || NEW.candidate_id);
  ELSIF NEW.status IN ('accepted', 'dismissed') THEN
    PERFORM app_event_put('proposal.' || NEW.status, 'info', c.market, 'candidate:' || NEW.candidate_id,
      '[제안] ' || coalesce(c.name, c.symbol) || CASE NEW.status WHEN 'accepted' THEN ' 확인 · 지시 주문으로 전송' ELSE ' 보내지 않음' END,
      '', jsonb_build_object('candidate', NEW.candidate_id, 'code', NEW.code), 'proposal:' || NEW.candidate_id || ':' || NEW.status);
  END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'app_events trigger %: %', TG_NAME, SQLERRM;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER app_event_proposal AFTER INSERT OR UPDATE OF status ON order_proposals
  FOR EACH ROW EXECUTE FUNCTION app_event_proposal();

CREATE OR REPLACE FUNCTION app_event_settings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.halted IS DISTINCT FROM OLD.halted THEN
    PERFORM app_event_put(CASE WHEN NEW.halted THEN 'control.halted' ELSE 'control.unhalted' END, CASE WHEN NEW.halted THEN 'critical' ELSE 'notice' END,
      NULL, 'settings', CASE WHEN NEW.halted THEN '비상 정지 · 모든 신규 주문 멈춤' ELSE '비상 정지 해제' END, '', '{}', NULL);
  END IF;
  IF NEW.running IS DISTINCT FROM OLD.running THEN
    PERFORM app_event_put(CASE WHEN NEW.running THEN 'control.resumed' ELSE 'control.paused' END, 'notice',
      NULL, 'settings', CASE WHEN NEW.running THEN '자율 주문 재개' ELSE '자율 주문 일시중지' END, '', '{}', NULL);
  END IF;
  IF NEW.autonomous_live IS DISTINCT FROM OLD.autonomous_live THEN
    PERFORM app_event_put('control.autonomous_live', 'warning', NULL, 'settings',
      CASE WHEN NEW.autonomous_live THEN '실전 자율 운용 켜짐' ELSE '실전 자율 운용 꺼짐' END, '', jsonb_build_object('on', NEW.autonomous_live), NULL);
  END IF;
  IF NEW.live_enabled IS DISTINCT FROM OLD.live_enabled THEN
    PERFORM app_event_put('control.live', 'warning', NULL, 'settings',
      CASE WHEN NEW.live_enabled THEN '실전 거래 활성화' ELSE '실전 거래 비활성화' END, '', jsonb_build_object('on', NEW.live_enabled), NULL);
  END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'app_events trigger %: %', TG_NAME, SQLERRM;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER app_event_settings AFTER UPDATE ON settings
  FOR EACH ROW EXECUTE FUNCTION app_event_settings();

CREATE OR REPLACE FUNCTION app_event_mandate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.version IS NOT DISTINCT FROM OLD.version THEN RETURN NULL; END IF;
  PERFORM app_event_put('mandate.changed', 'notice', NULL, 'mandate', '운용 위임 한도 v' || NEW.version || ' 저장', '',
    jsonb_build_object('version', NEW.version), 'mandate:' || NEW.version);
  RETURN NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'app_events trigger %: %', TG_NAME, SQLERRM;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER app_event_mandate AFTER UPDATE ON trading_mandate
  FOR EACH ROW EXECUTE FUNCTION app_event_mandate();

CREATE OR REPLACE FUNCTION app_event_signal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s text;
BEGIN
  SELECT name INTO s FROM strategies WHERE id = NEW.strategy_id;
  PERFORM app_event_put('signal.created', 'info', NEW.market, 'signal:' || NEW.id,
    '[시그널] ' || NEW.name || ' ' || CASE NEW.side WHEN 'buy' THEN '매수' ELSE '매도' END || ' · ' || coalesce(s, '전략 ' || NEW.strategy_id),
    NEW.reason, jsonb_build_object('signal', NEW.id, 'strategy', NEW.strategy_id, 'symbol', NEW.symbol, 'side', NEW.side), 'signal:' || NEW.id);
  RETURN NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'app_events trigger %: %', TG_NAME, SQLERRM;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER app_event_signal AFTER INSERT ON signals
  FOR EACH ROW EXECUTE FUNCTION app_event_signal();

CREATE OR REPLACE FUNCTION app_event_strategy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NULL; END IF;
  IF NEW.status = 'paused' THEN
    PERFORM app_event_put('strategy.paused', 'warning', NEW.market, 'strategy:' || NEW.id, '[전략] ' || NEW.name || ' 일시정지',
      coalesce(NEW.paused_reason, ''), jsonb_build_object('strategy', NEW.id), NULL);
  ELSIF NEW.status = 'signal' THEN
    PERFORM app_event_put('strategy.started', 'info', NEW.market, 'strategy:' || NEW.id, '[전략] ' || NEW.name || ' 시그널 켜짐', '',
      jsonb_build_object('strategy', NEW.id), NULL);
  END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'app_events trigger %: %', TG_NAME, SQLERRM;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER app_event_strategy AFTER UPDATE OF status ON strategies
  FOR EACH ROW EXECUTE FUNCTION app_event_strategy();

CREATE OR REPLACE FUNCTION app_event_report() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM app_event_put('report.published', 'info', NULL, 'report:' || NEW.id, '[보고서] ' || NEW.title, '',
    jsonb_build_object('report', NEW.id, 'kind', NEW.kind), 'report:' || NEW.id);
  RETURN NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'app_events trigger %: %', TG_NAME, SQLERRM;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER app_event_report AFTER INSERT ON reports
  FOR EACH ROW EXECUTE FUNCTION app_event_report();

CREATE OR REPLACE FUNCTION app_event_review() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
BEGIN
  SELECT name, market INTO s FROM strategies WHERE id = NEW.strategy_id;
  PERFORM app_event_put('review.proposed', 'notice', s.market, 'strategy:' || NEW.strategy_id,
    '[주간 리뷰] ' || coalesce(s.name, '전략 ' || NEW.strategy_id) || ' 수정안', left(NEW.rationale, 400),
    jsonb_build_object('proposal', NEW.id, 'strategy', NEW.strategy_id), 'review:' || NEW.id);
  RETURN NULL;
EXCEPTION WHEN others THEN
  RAISE WARNING 'app_events trigger %: %', TG_NAME, SQLERRM;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER app_event_review AFTER INSERT ON strategy_proposals
  FOR EACH ROW EXECUTE FUNCTION app_event_review();
