CREATE TABLE IF NOT EXISTS device (
  id      TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
  net     TEXT NOT NULL,       -- 같은 인터넷인지 가리는 표 (주소를 되돌릴 수 없는 값)
  auto    INTEGER NOT NULL,    -- 자동 수집이 켜져 있는가
  partner INTEGER NOT NULL,    -- Travelpayouts 토큰이 있는가
  joined  INTEGER NOT NULL,
  seen    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS batch (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  device TEXT NOT NULL,
  at     INTEGER NOT NULL,
  body   TEXT NOT NULL         -- 본문이 든 KV 이름
);
CREATE TABLE IF NOT EXISTS site (k TEXT PRIMARY KEY, v TEXT NOT NULL);
-- 수집 도구(크롬 확장)를 단 PC. 주인이 허용해야 올릴 수 있다.
CREATE TABLE IF NOT EXISTS member (
  id     TEXT PRIMARY KEY,     -- 그 PC 가 만든 열쇠의 지문. 열쇠 자체는 보관하지 않는다
  name   TEXT NOT NULL,
  net    TEXT NOT NULL,
  ok     INTEGER NOT NULL,     -- 0 기다림 · 1 허용 · 2 거절
  joined INTEGER NOT NULL
);
