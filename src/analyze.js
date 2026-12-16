// deals.js(판정 계산)에 PC 의 DB 를 물려 준다. 계산 자체는 모두 deals.js 에 있다.
import { getDb, dbVersion, pastFares, liveFares, partnerFares, directCells, prevListedPrices, allRouteScans } from './db.js';
import { loadConfig, originFor } from './config.js';
import { airport } from './airports.js';
import { useStore } from './deals.js';

export * from './deals.js';

/** 가장 최근 관측일. "지금" 의 기준점. */
function latestCapture(origins) {
  return getDb().prepare(
    'SELECT MAX(captured_date) AS d FROM snapshot WHERE origin IN (SELECT value FROM json_each(?))',
  ).get(JSON.stringify(origins))?.d ?? null;
}

// 화면 한 번 그리는 데 같은 조회가 여러 번 나간다 (표 · 권역 탭 · 보통 날 가격 · 체류별 13번).
// DB 가 바뀌지 않았으면 직전 결과를 그대로 쓴다.
let cellCache = { version: null, key: null, cells: [] };

export function latestCells(origins, destination, staleDays, nonstop = false) {
  if (nonstop) return directLatest(origins, destination, staleDays);
  // 오래된 관측치가 "현재가" 로 섞이지 않게 최근 관측일 기준으로 창을 자른다.
  const version = dbVersion();
  const key = JSON.stringify([origins, destination, staleDays]);
  if (cellCache.version === version && cellCache.key === key) return cellCache.cells;

  const last = latestCapture(origins);
  let cutoff = null;
  if (last && staleDays != null) {
    const d = new Date(`${last}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - Number(staleDays));
    cutoff = d.toISOString().slice(0, 10);
  }
  // MAX() 와 함께 쓴 나머지 열은 SQLite 가 그 최댓값이 나온 행에서 가져온다 (문서화된 동작).
  // 같은 표를 두 번 훑어 JOIN 하던 것을 한 번으로 줄인다.
  const cells = getDb().prepare(`
    SELECT origin, destination, trip_type, depart_date, return_date, stay_nights,
           days_ahead, price, currency, carrier, stops, duration_min,
           MAX(captured_date) AS captured_date
      FROM snapshot
     WHERE origin IN (SELECT value FROM json_each(?1))
       AND (?2 IS NULL OR destination = ?2)
       AND (?3 IS NULL OR captured_date >= ?3)
     GROUP BY origin, destination, trip_type, depart_date, stay_nights
  `).all(JSON.stringify(origins), destination, cutoff);
  // 목적지 하나짜리 조회가 전체 결과를 밀어내지 않게 한다.
  if (destination == null) cellCache = { version, key, cells };
  return cells;
}

let directCache = { version: null, key: null, cells: [] };
function directLatest(origins, destination, staleDays) {
  const version = dbVersion();
  const key = JSON.stringify([origins, destination, staleDays]);
  if (directCache.version === version && directCache.key === key) return directCache.cells;
  const cells = directCells(origins, destination, staleDays);
  if (destination == null) directCache = { version, key, cells };
  return cells;
}

// 노선별 수집 기록은 화면 한 번에 여러 번 묻는다. 200줄 남짓이라 DB 가 바뀔 때만 다시 읽는다.
let scanCache = { version: null, list: [] };
function routeScans() {
  const version = dbVersion();
  if (scanCache.version !== version) scanCache = { version, list: allRouteScans() };
  return scanCache.list;
}

useStore({
  config: loadConfig, now: Date.now, cells: latestCells, live: liveFares, partner: partnerFares, past: pastFares,
  prev: (origins, destination) => prevListedPrices(origins, destination), scans: routeScans,
});

/** 노선 전체의 관측일별 최저가 (참고용 — 판정은 ticketHistory 로 한다) */
export function routeHistory(destination, tripType, { origin = null, days = 400 } = {}) {
  const cfg = loadConfig();
  const org = origin ?? originFor(cfg, destination);
  const daily = getDb().prepare(`
    SELECT captured_date AS date, MIN(price) AS price, COUNT(*) AS n
      FROM snapshot
     WHERE origin=? AND destination=? AND trip_type=?
     GROUP BY captured_date
     ORDER BY captured_date ASC
     LIMIT ?
  `).all(org, destination, tripType, days);

  return {
    destination, tripType, origin: org, currency: cfg.currency,
    name: airport(destination).ko,
    daily,
  };
}
