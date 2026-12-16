// SQLite 저장소 — Node 22+ 내장 node:sqlite 사용 (외부 의존성 없음).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ticketKey } from './deals.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DB_PATH = process.env.FDR_DB ?? resolve(ROOT, 'data', 'prices.db');

let db;

export function getDb() {
  if (db) return db;
  mkdirSync(dirname(DB_PATH), { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  // 수집이 도는 중에 대시보드나 다른 프로세스가 DB 를 읽으면 락이 겹친다.
  // busy_timeout 이 없으면 그 순간 SQLITE_BUSY 로 수집이 멈춘다(실제로 두 번 멈췄다).
  db.exec('PRAGMA busy_timeout = 15000');
  migrate(db);
  // 먼저 만들어진 표에는 1박 항공편 열이 없다.
  if (!db.prepare('PRAGMA table_info(live_fare)').all().some((x) => x.name === 'trip')) db.exec('ALTER TABLE live_fare ADD COLUMN trip TEXT');
  return db;
}

/** 마지막으로 본 뒤 DB 가 바뀌었는지. 다른 프로세스의 쓰기(data_version)와 이쪽의 쓰기(total_changes)를 함께 본다. */
export function dbVersion() {
  const d = getDb();
  return `${d.prepare('PRAGMA data_version').get().data_version}:${d.prepare('SELECT total_changes() AS n').get().n}`;
}

function migrate(d) {
  d.exec(`
    CREATE TABLE IF NOT EXISTS snapshot (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      captured_at   TEXT    NOT NULL,   -- 수집 시각 ISO8601
      captured_date TEXT    NOT NULL,   -- 수집 일자 YYYY-MM-DD (하루 1행으로 중복 제거)
      origin        TEXT    NOT NULL,
      destination   TEXT    NOT NULL,
      trip_type     TEXT    NOT NULL,   -- 'RT'(왕복) | 'OW'(편도)
      depart_date   TEXT    NOT NULL,
      return_date   TEXT,
      days_ahead    INTEGER NOT NULL,   -- 수집일 기준 출발까지 남은 일수
      stay_nights   INTEGER,
      price         INTEGER NOT NULL,   -- 1인 총액(세금 포함), 통화는 currency
      currency      TEXT    NOT NULL,
      carrier       TEXT,
      stops         INTEGER,
      duration_min  INTEGER,
      source        TEXT    NOT NULL,   -- amadeus:offers | amadeus:destinations | mock
      quarter       TEXT    NOT NULL    -- 수집일이 속한 분기 '2026Q3'
    );

    CREATE UNIQUE INDEX IF NOT EXISTS ux_snapshot_daily
      ON snapshot(captured_date, origin, destination, trip_type, depart_date, IFNULL(return_date,''));

    CREATE INDEX IF NOT EXISTS ix_snapshot_route    ON snapshot(destination, trip_type, captured_date);
    DROP INDEX IF EXISTS ix_snapshot_quarter;   -- 쓰는 조회가 없다

    DROP TABLE IF EXISTS fare_history;          -- 카드 할인가가 섞인 옛 기록
    DROP INDEX IF EXISTS ix_snapshot_ticket;

    -- 같은 표의 지난 '일반가'(모든 결제수단). 네이버 가격 그래프 + 우리가 매일 확인한 값.
    -- snapshot 의 값은 카드 할인가가 섞여 있어 여기에 넣지 않는다.
    CREATE TABLE IF NOT EXISTS general_history (
      origin      TEXT NOT NULL,
      destination TEXT NOT NULL,
      trip_type   TEXT NOT NULL,
      depart_date TEXT NOT NULL,
      return_date TEXT NOT NULL,          -- 편도는 ''
      date        TEXT NOT NULL,          -- 그 가격이 조회된 날
      price       INTEGER NOT NULL,
      PRIMARY KEY (origin, destination, trip_type, depart_date, return_date, date)
    ) WITHOUT ROWID;

    -- 네이버에서 실제로 검색해 확인한 값. 링크를 눌렀을 때 보이는 것과 같은 검색이다.
    CREATE TABLE IF NOT EXISTS live_fare (
      origin      TEXT NOT NULL,
      destination TEXT NOT NULL,
      trip_type   TEXT NOT NULL,
      depart_date TEXT NOT NULL,
      return_date TEXT NOT NULL,
      checked_at  TEXT NOT NULL,
      general     INTEGER,                -- 모든 결제수단 최저가. 파는 곳이 없거나 다녀올 수 없으면 NULL
      trip        TEXT,                   -- 1박일 때만: 고른 항공편의 시각 (JSON)
      PRIMARY KEY (origin, destination, trip_type, depart_date, return_date)
    ) WITHOUT ROWID;

    -- Travelpayouts Data API — 다른 나라 판매처의 최근 검색가. 대조용.
    CREATE TABLE IF NOT EXISTS partner_fare (
      origin      TEXT NOT NULL,
      destination TEXT NOT NULL,
      trip_type   TEXT NOT NULL,
      depart_date TEXT NOT NULL,
      return_date TEXT NOT NULL,
      date        TEXT NOT NULL,          -- 우리가 받은 날
      price       INTEGER NOT NULL,       -- 원
      airline     TEXT,
      transfers   INTEGER,
      PRIMARY KEY (origin, destination, trip_type, depart_date, return_date, date)
    ) WITHOUT ROWID;

    -- Amadeus Flight Price Analysis(실제 예약 기반 가격 사분위수) 캐시
    CREATE TABLE IF NOT EXISTS price_metrics (
      origin      TEXT NOT NULL,
      destination TEXT NOT NULL,
      depart_date TEXT NOT NULL,
      trip_type   TEXT NOT NULL,
      currency    TEXT NOT NULL,
      minimum     REAL,
      q1          REAL,
      median      REAL,
      q3          REAL,
      maximum     REAL,
      fetched_at  TEXT NOT NULL,
      PRIMARY KEY (origin, destination, depart_date, trip_type)
    );

    -- 무료 티어 쿼터 관리를 위한 호출 카운터
    CREATE TABLE IF NOT EXISTS api_usage (
      day      TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      calls    INTEGER NOT NULL DEFAULT 0,
      errors   INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, endpoint)
    );

    -- 네이버는 한 번에 ~280회쯤부터 응답을 끊는다. 한 실행에서 예산만큼만 돌고
    -- 어디까지 했는지 기억해 다음 실행에서 이어받기 위한 커서.
    CREATE TABLE IF NOT EXISTS collect_cursor (
      signature  TEXT PRIMARY KEY,
      next_index INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- 노선마다 마지막으로 언제 다 받았는지, 몇 조각으로 나눠 받으면 되는지.
    -- 방금 받은 노선을 건너뛰고, 지난번에 알아낸 조각을 다시 써서 호출을 아낀다.
    CREATE TABLE IF NOT EXISTS route_scan (
      scope        TEXT NOT NULL,       -- 'calendar' | 'range' | 'range:시작:끝' | 'verify' | 'partner'
      origin       TEXT NOT NULL,
      destination  TEXT NOT NULL,
      trip_type    TEXT NOT NULL,
      attempted_at TEXT,
      completed_at TEXT,
      plan         TEXT,                -- [[최소박, 최대박, 행수], …]
      PRIMARY KEY (scope, origin, destination, trip_type)
    );

    -- 여러 PC 가 모은 것을 합치기 위한 보낼 편지함. 사이트 주소를 넣었을 때만 쌓이고, 올리면 지운다.
    CREATE TABLE IF NOT EXISTS outbox (
      id   INTEGER PRIMARY KEY AUTOINCREMENT,
      data TEXT NOT NULL                -- JSON ['종류', ...]. applyOp 참고
    );
    CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);

    -- 직항만 거른 날짜별 최저가. 표마다 가장 최근 값 하나만 둔다(지난 기록은 snapshot 이 맡는다).
    CREATE TABLE IF NOT EXISTS direct_cell (
      origin        TEXT NOT NULL,
      destination   TEXT NOT NULL,
      trip_type     TEXT NOT NULL,
      depart_date   TEXT NOT NULL,
      return_date   TEXT NOT NULL,        -- 편도는 ''
      stay_nights   INTEGER,
      days_ahead    INTEGER NOT NULL,
      price         INTEGER NOT NULL,
      captured_date TEXT NOT NULL,
      PRIMARY KEY (origin, destination, trip_type, depart_date, return_date)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS run_log (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL,
      ended_at   TEXT,
      mode       TEXT NOT NULL,
      routes     INTEGER DEFAULT 0,
      inserted   INTEGER DEFAULT 0,
      failed     INTEGER DEFAULT 0,
      note       TEXT
    );
  `);
  // 확인한 표의 경유 횟수("가는,오는")와 직항 일반가(0 = 그날 직항 없음). 나중에 생긴 열이다.
  const have = new Set(d.prepare('PRAGMA table_info(live_fare)').all().map((c) => c.name));
  if (!have.has('stops')) d.exec('ALTER TABLE live_fare ADD COLUMN stops TEXT');
  if (!have.has('direct')) d.exec('ALTER TABLE live_fare ADD COLUMN direct INTEGER');
}

export function quarterOf(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  return `${d.getUTCFullYear()}Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
}

export function prevQuarter(q) {
  const [y, n] = [Number(q.slice(0, 4)), Number(q.slice(5))];
  return n === 1 ? `${y - 1}Q4` : `${y}Q${n - 1}`;
}

// ---- 여러 PC 의 기록 합치기
//
// 이 PC 가 새로 안 사실을 한 줄씩 적어 두었다가 올리고, 남이 올린 줄은 받아서 똑같이 적용한다.
// 어느 쪽부터 적용하든, 두 번 적용하든 결과가 같도록 모두 '더 싼 값' 이나 '더 최근 값' 이 이긴다.

let replaying = false;                  // 남의 기록을 적용하는 중에는 다시 적지 않는다
let outboxStmt = null;
const shared = () => !replaying && Boolean(process.env.FDR_SITE_URL && process.env.FDR_UPLOAD_KEY);
function record(...op) {
  if (!shared()) return;
  (outboxStmt ??= getDb().prepare('INSERT INTO outbox (data) VALUES (?)')).run(JSON.stringify(op));
}

const APPLY = {
  s: (row) => insertSnapshot(row),
  g: (t, history) => saveGeneralHistory(t, history),
  l: (t, fare) => saveLiveFare(t, fare),
  p: (list) => savePartnerFares(list),
  r: (scope, route, mark) => markRouteScan(scope, route, mark),
  d: (row) => insertDirect(row),
};

/** 다른 PC 가 올린 기록들을 한꺼번에 적용한다. 모르는 종류(더 새 버전의 것)는 건너뛴다. */
export function applyOps(ops, also = () => {}) {
  const d = getDb();
  d.exec('BEGIN');
  replaying = true;
  try {
    for (const [kind, ...args] of ops) APPLY[kind]?.(...args);
    also();
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  } finally { replaying = false; }
}

export const outboxBatch = (limit) => getDb().prepare('SELECT id, data FROM outbox ORDER BY id LIMIT ?').all(limit);
export const clearOutbox = (throughId) => getDb().prepare('DELETE FROM outbox WHERE id <= ?').run(throughId);
export const getSync = (key) => getDb().prepare('SELECT value FROM sync_state WHERE key = ?').get(key)?.value ?? null;
export function setSync(key, value) {
  getDb().prepare('INSERT INTO sync_state (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

/** 지금 떠날 수 있는 표들의 지난 일반가 */
export function currentHistory() {
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  return getDb().prepare(`
    SELECT * FROM general_history WHERE depart_date >= ?
     ORDER BY origin, destination, trip_type, depart_date, return_date, date
  `).all(today);
}

/** 이미 모아 둔 것 중 화면에 쓰이는 것을 보낼 편지함에 넣는다. 사이트에 처음 연결할 때 한 번. */
export function seedOutbox(cells) {
  const d = getDb();
  const ticket = (r) => ({ origin: r.origin, destination: r.destination, tripType: r.trip_type, departDate: r.depart_date, returnDate: r.return_date || null });
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  d.exec('BEGIN');
  try {
    for (const c of cells) {
      if (c.depart_date < today) continue;
      record('s', { ...ticket(c), capturedAt: `${c.captured_date}T00:00:00.000Z`, capturedDate: c.captured_date, stayNights: c.stay_nights, daysAhead: c.days_ahead, price: c.price, currency: c.currency, source: 'naver:range' });
    }
    const byTicket = new Map();
    for (const h of currentHistory()) {
      const k = ticketKey(h.origin, h.destination, h.trip_type, h.depart_date, h.return_date);
      (byTicket.get(k) ?? byTicket.set(k, [ticket(h), []]).get(k))[1].push({ date: h.date, price: h.price });
    }
    for (const [t, history] of byTicket.values()) record('g', t, history);
    for (const l of d.prepare('SELECT * FROM live_fare WHERE depart_date >= ?').all(today)) {
      record('l', ticket(l), { general: l.general, trip: l.trip ? JSON.parse(l.trip) : null, checkedAt: l.checked_at, stops: stopsOf(l.stops), direct: l.direct });
    }
    for (const c of d.prepare('SELECT * FROM direct_cell WHERE depart_date >= ?').all(today)) {
      record('d', { ...ticket(c), capturedDate: c.captured_date, stayNights: c.stay_nights, daysAhead: c.days_ahead, price: c.price });
    }
    const fares = [...partnerFares('0000').values()].filter((p) => p.departDate >= today);
    for (let i = 0; i < fares.length; i += 200) record('p', fares.slice(i, i + 200));
    for (const s of d.prepare("SELECT * FROM route_scan WHERE scope IN ('calendar','range','direct','verify','overnight','partner')").all()) {
      record('r', s.scope, { origin: s.origin, destination: s.destination, tripType: s.trip_type },
        { ok: Boolean(s.completed_at), plan: s.plan ? JSON.parse(s.plan) : null, at: s.attempted_at, completedAt: s.completed_at });
    }
    d.exec('COMMIT');
  } catch (e) { d.exec('ROLLBACK'); throw e; }
}

let insertStmt = null;   // 행마다 다시 준비하면 수천 행을 넣을 때 그게 병목이 된다

/** 같은 날 같은 노선은 최저가만 유지 */
export function insertSnapshot(row) {
  const stmt = insertStmt ??= getDb().prepare(`
    INSERT INTO snapshot
      (captured_at, captured_date, origin, destination, trip_type, depart_date, return_date,
       days_ahead, stay_nights, price, currency, carrier, stops, duration_min, source, quarter)
    VALUES
      (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(captured_date, origin, destination, trip_type, depart_date, IFNULL(return_date,''))
    DO UPDATE SET
      price        = MIN(snapshot.price, excluded.price),
      carrier      = CASE WHEN excluded.price < snapshot.price THEN excluded.carrier      ELSE snapshot.carrier      END,
      stops        = CASE WHEN excluded.price < snapshot.price THEN excluded.stops        ELSE snapshot.stops        END,
      duration_min = CASE WHEN excluded.price < snapshot.price THEN excluded.duration_min ELSE snapshot.duration_min END,
      captured_at  = excluded.captured_at
  `);
  const r = stmt.run(
    row.capturedAt, row.capturedDate, row.origin, row.destination, row.tripType,
    row.departDate, row.returnDate ?? null, row.daysAhead, row.stayNights ?? null,
    Math.round(row.price), row.currency, row.carrier ?? null, row.stops ?? null,
    row.durationMin ?? null, row.source, quarterOf(row.capturedDate),
  );
  if (!row.source.startsWith('mock')) record('s', row);
  return r.changes;
}

const bare = ({ origin, destination, tripType, departDate, returnDate }) => ({ origin, destination, tripType, departDate, returnDate });
const ticketOf = (t) => [t.origin, t.destination, t.tripType, t.departDate, t.returnDate ?? ''];

export function saveGeneralHistory(t, history) {
  const stmt = getDb().prepare(`
    INSERT INTO general_history (origin, destination, trip_type, depart_date, return_date, date, price)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT DO UPDATE SET price = excluded.price
  `);
  for (const h of history) stmt.run(...ticketOf(t), h.date, h.price);
  if (history.length) record('g', bare(t), history.map(({ date, price }) => ({ date, price })));
}

/** 같은 표의 지난 일반가 — since 이후, before 이전. 날짜당 하나. */
export function pastFares(t, { since, before }) {
  return getDb().prepare(`
    SELECT date, price FROM general_history
     WHERE origin=? AND destination=? AND trip_type=? AND depart_date=? AND return_date=? AND date >= ? AND date < ?
     ORDER BY date
  `).all(...ticketOf(t), since, before);
}

/** 실제로 검색해 확인한 일반가. 확인한 날의 기록으로도 남긴다. */
export function saveLiveFare(t, { general, trip = null, checkedAt, stops = null, direct = null }) {
  getDb().prepare(`
    INSERT INTO live_fare (origin, destination, trip_type, depart_date, return_date, checked_at, general, trip, stops, direct)
    VALUES (?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT DO UPDATE SET checked_at = excluded.checked_at, general = excluded.general, trip = excluded.trip,
      stops = excluded.stops, direct = excluded.direct
      WHERE excluded.checked_at >= live_fare.checked_at
  `).run(...ticketOf(t), checkedAt, general ?? null, trip ? JSON.stringify(trip) : null, stops?.length ? stops.join(',') : null, direct ?? null);
  record('l', bare(t), { general, trip, checkedAt, stops, direct });
  if (general) {
    const date = new Date(checkedAt).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
    saveGeneralHistory(t, [{ date, price: general }]);
  }
}

export { ticketKey };

/** since(ISO 시각) 이후에 확인한 값들. ticketKey → { general, checkedAt } */
export function liveFares(since) {
  return new Map(getDb().prepare('SELECT * FROM live_fare WHERE checked_at >= ?').all(since)
    .map((r) => [ticketKey(r.origin, r.destination, r.trip_type, r.depart_date, r.return_date), {
      general: r.general, checkedAt: r.checked_at, trip: r.trip ? JSON.parse(r.trip) : null, stops: stopsOf(r.stops), direct: r.direct ?? null,
    }]));
}
const stopsOf = (s) => (s ? s.split(',').map(Number) : null);

let directStmt = null;
/** 직항 날짜별 최저가. 더 새로 받은 값, 같은 날이면 더 싼 값으로 바꾼다. */
export function insertDirect(row) {
  (directStmt ??= getDb().prepare(`
    INSERT INTO direct_cell (origin, destination, trip_type, depart_date, return_date, stay_nights, days_ahead, price, captured_date)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT DO UPDATE SET price = excluded.price, days_ahead = excluded.days_ahead, captured_date = excluded.captured_date
      WHERE excluded.captured_date > direct_cell.captured_date
         OR (excluded.captured_date = direct_cell.captured_date AND excluded.price < direct_cell.price)
  `)).run(...ticketOf(row), row.stayNights ?? null, row.daysAhead, Math.round(row.price), row.capturedDate);
  record('d', { ...bare(row), capturedDate: row.capturedDate, stayNights: row.stayNights ?? null, daysAhead: row.daysAhead, price: Math.round(row.price) });
}

/** 직항 값들 — snapshot 조합과 같은 모양으로. 가장 최근 수집일에서 staleDays 안에 받은 것만. */
export function directCells(origins, destination, staleDays) {
  const d = getDb();
  const last = d.prepare('SELECT MAX(captured_date) AS d FROM direct_cell').get()?.d;
  const cutoff = last && staleDays != null ? new Date(Date.parse(last) - staleDays * 86_400_000).toISOString().slice(0, 10) : '';
  return d.prepare(`
    SELECT origin, destination, trip_type, depart_date, NULLIF(return_date,'') AS return_date, stay_nights, days_ahead, price,
           'KRW' AS currency, NULL AS carrier, 0 AS stops, NULL AS duration_min, captured_date
      FROM direct_cell
     WHERE origin IN (SELECT value FROM json_each(?1)) AND (?2 IS NULL OR destination = ?2) AND captured_date >= ?3
  `).all(JSON.stringify(origins), destination, cutoff);
}

export function savePartnerFares(list) {
  const stmt = getDb().prepare(`
    INSERT INTO partner_fare (origin, destination, trip_type, depart_date, return_date, date, price, airline, transfers)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT DO UPDATE SET price = excluded.price, airline = excluded.airline, transfers = excluded.transfers
      WHERE excluded.price < partner_fare.price
  `);
  for (const f of list) stmt.run(...ticketOf(f), f.date, f.price, f.airline ?? null, f.transfers ?? null);
  if (list.length) record('p', list);
}

/** 표마다 가장 최근에 받은 대조 가격 */
export function partnerFares(since) {
  return new Map(getDb().prepare(`
    SELECT *, MAX(date) AS latest FROM partner_fare WHERE date >= ?
     GROUP BY origin, destination, trip_type, depart_date, return_date
  `).all(since).map((r) => [ticketKey(r.origin, r.destination, r.trip_type, r.depart_date, r.return_date),
    { origin: r.origin, destination: r.destination, tripType: r.trip_type, departDate: r.depart_date, returnDate: r.return_date, price: r.price, date: r.latest, airline: r.airline, transfers: r.transfers }]));
}

export function upsertMetrics(m) {
  getDb().prepare(`
    INSERT INTO price_metrics (origin,destination,depart_date,trip_type,currency,minimum,q1,median,q3,maximum,fetched_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(origin,destination,depart_date,trip_type) DO UPDATE SET
      currency=excluded.currency, minimum=excluded.minimum, q1=excluded.q1, median=excluded.median,
      q3=excluded.q3, maximum=excluded.maximum, fetched_at=excluded.fetched_at
  `).run(m.origin, m.destination, m.departDate, m.tripType, m.currency,
         m.minimum, m.q1, m.median, m.q3, m.maximum, new Date().toISOString());
}

export function bumpUsage(endpoint, { error = false } = {}) {
  const day = new Date().toISOString().slice(0, 10);
  getDb().prepare(`
    INSERT INTO api_usage (day, endpoint, calls, errors) VALUES (?,?,1,?)
    ON CONFLICT(day,endpoint) DO UPDATE SET calls = calls + 1, errors = errors + ?
  `).run(day, endpoint, error ? 1 : 0, error ? 1 : 0);
}

export function usageThisMonth() {
  const month = new Date().toISOString().slice(0, 7);
  return getDb().prepare(
    `SELECT IFNULL(SUM(calls),0) AS calls, IFNULL(SUM(errors),0) AS errors
       FROM api_usage WHERE day LIKE ?`,
  ).get(`${month}%`);
}

export function startRun(mode) {
  const r = getDb().prepare(`INSERT INTO run_log (started_at, mode) VALUES (?,?)`)
    .run(new Date().toISOString(), mode);
  return Number(r.lastInsertRowid);
}

export function endRun(id, { routes, inserted, failed, note }) {
  getDb().prepare(
    `UPDATE run_log SET ended_at=?, routes=?, inserted=?, failed=?, note=? WHERE id=?`,
  ).run(new Date().toISOString(), routes, inserted, failed, note ?? null, id);
}

export function getCursor(signature) {
  const r = getDb().prepare('SELECT next_index FROM collect_cursor WHERE signature = ?').get(signature);
  return r ? Number(r.next_index) : 0;
}

export function setCursor(signature, nextIndex) {
  getDb().prepare(`
    INSERT INTO collect_cursor (signature, next_index, updated_at) VALUES (?,?,?)
    ON CONFLICT(signature) DO UPDATE SET next_index = excluded.next_index, updated_at = excluded.updated_at
  `).run(signature, nextIndex, new Date().toISOString());
}

/** scope 안의 노선별 수집 기록. 키는 '출발|도착|여정' */
export function getRouteScans(scope) {
  const rows = getDb().prepare('SELECT * FROM route_scan WHERE scope = ?').all(scope);
  return new Map(rows.map((r) => [`${r.origin}|${r.destination}|${r.trip_type}`, {
    attemptedAt: r.attempted_at,
    completedAt: r.completed_at,
    plan: r.plan ? JSON.parse(r.plan) : null,
  }]));
}

/** 노선 하나의 수집 결과를 남긴다. 실패했으면 시도 시각만 갱신한다. */
export function markRouteScan(scope, route, { ok, plan = null, at = new Date().toISOString(), completedAt = ok ? at : null }) {
  getDb().prepare(`
    INSERT INTO route_scan (scope, origin, destination, trip_type, attempted_at, completed_at, plan)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(scope, origin, destination, trip_type) DO UPDATE SET
      attempted_at = MAX(excluded.attempted_at, IFNULL(route_scan.attempted_at, '')),
      completed_at = NULLIF(MAX(IFNULL(excluded.completed_at, ''), IFNULL(route_scan.completed_at, '')), ''),
      plan         = COALESCE(excluded.plan, route_scan.plan)
  `).run(scope, route.origin, route.destination, route.tripType, at ?? '', completedAt, plan ? JSON.stringify(plan) : null);
  // 기간을 따로 고른 수집은 이 PC 에서만 쓰는 기록이다.
  if (!scope.includes(':')) record('r', scope, { origin: route.origin, destination: route.destination, tripType: route.tripType }, { ok, plan, at, completedAt });
}

/** 어느 노선을 언제 받았는지 전부. 수집 도구는 이걸 보고 남이 방금 받은 노선을 건너뛴다. */
export const allRouteScans = () => getDb().prepare("SELECT * FROM route_scan WHERE scope IN ('calendar','range','direct','verify','overnight')").all()
  .map((s) => [s.scope, `${s.origin}|${s.destination}|${s.trip_type}`, s.attempted_at, s.completed_at, s.plan ? JSON.parse(s.plan) : null]);

/**
 * 표마다 바로 앞 수집에서 받은 저장값. ticketKey → 가격.
 * "이번에 받은 값이 지난번보다 올랐나 내렸나" 를 보이려고 쓴다. 표의 가장 최근 수집일 바로 앞의 날 하나만 본다.
 * 지난 출발일과 한 달 넘은 기록은 볼 일이 없어 자른다 (목적지 하나면 ix_snapshot_route 로 금방 끝난다).
 */
export function prevListedPrices(origins, destination = null, { days = 30 } = {}) {
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  const since = new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10);
  // '?2 IS NULL OR destination = ?2' 로 하나로 합치면 SQLite 가 목적지 색인을 못 쓰고 수십 초 걸린다. 그래서 둘로 나눈다.
  const rows = getDb().prepare(`
    SELECT origin, destination, trip_type, depart_date, return_date, price FROM (
      SELECT origin, destination, trip_type, depart_date, return_date, price,
             ROW_NUMBER() OVER (PARTITION BY origin, destination, trip_type, depart_date, stay_nights ORDER BY captured_date DESC) AS rn
        FROM snapshot
       WHERE ${destination == null ? '?2 IS NULL' : 'destination = ?2'} AND captured_date >= ?4
         AND origin IN (SELECT value FROM json_each(?1)) AND depart_date >= ?3
    ) WHERE rn = 2
  `).all(JSON.stringify(origins), destination, today, since);
  return new Map(rows.map((r) => [ticketKey(r.origin, r.destination, r.trip_type, r.depart_date, r.return_date), r.price]));
}

export function lastRun() {
  return getDb().prepare(`SELECT * FROM run_log ORDER BY id DESC LIMIT 1`).get();
}
