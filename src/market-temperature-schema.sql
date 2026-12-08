-- 시장 온도계 (시그널·전략 5단계): 종목 전체의 하루치 시장 폭을 저장된 일봉에서 계산해 둔다. 온도는 이 표와 지수 일봉으로 만든다.
CREATE TABLE IF NOT EXISTS market_breadth (
  market text NOT NULL CHECK (market IN ('KR', 'US')),
  day date NOT NULL,
  measured integer NOT NULL,              -- 그날 종가와 전날 종가가 모두 있는 종목 수
  up integer NOT NULL, down integer NOT NULL,
  base20 integer NOT NULL, above20 integer NOT NULL,   -- 20일 이동평균을 낼 수 있는 종목 / 그 위에 있는 종목
  base60 integer NOT NULL, above60 integer NOT NULL,
  highs integer NOT NULL, lows integer NOT NULL,       -- 직전 59일 최고가 돌파 / 최저가 이탈 (60일 신고가·신저가)
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (market, day)
);
