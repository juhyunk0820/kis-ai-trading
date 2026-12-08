-- 오너가 AX 대화로 만든 정기 보고서 일정. 요일(ISO 1=월 … 7=일, 비우면 월~금)과 한국 시각, 다룰 범위.
CREATE TABLE IF NOT EXISTS report_schedules (
  id bigserial PRIMARY KEY,
  time text NOT NULL CHECK(time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  weekdays smallint[] NOT NULL DEFAULT '{}' CHECK(weekdays <@ '{1,2,3,4,5,6,7}'::smallint[]),
  focus text NOT NULL CHECK(focus IN ('portfolio','KR','US')),
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now()
);
