// src/db.js 자리. SQLite 대신 메모리에 둔다.
// 크롬을 껐다 켜면 사라지지만, 사이트에 합쳐 둔 자료를 다시 받으면 그대로 이어진다.
import { ticketKey } from './deals.js';

export { ticketKey };

const todayKST = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
const keyOf = (t) => ticketKey(t.origin, t.destination, t.tripType, t.departDate, t.returnDate);
const later = (a, b) => ((a ?? '') > (b ?? '') ? a : b) || null;

let m;
let cellCache;
export function reset() {
  m = { cells: new Map(), direct: new Map(), live: new Map(), partner: new Map(), past: new Map(), scans: new Map(), version: 0 };
  cellCache = {};
}
reset();

let outbox = [];                        // 이 크롬이 새로 안 것. 올리면 비운다
let replaying = false;
const record = (...op) => { if (!replaying) outbox.push(op); };
export const pending = () => outbox.length;
export const takeOps = (n) => outbox.slice(0, n);
export const dropOps = (n) => { outbox = outbox.slice(n); };

/** 트랜잭션은 필요 없다 */
export const getDb = () => ({ exec() {} });
export const startRun = () => 0;
export const endRun = (_id, r) => console.log(new Date().toLocaleTimeString('ko-KR'), `호출 ${r.routes} · 실패 ${r.failed} · ${r.note}`);   // 확장 프로그램 화면의 '서비스 워커' 에서 볼 수 있다

export function insertSnapshot(r) {
  const key = `${r.origin}|${r.destination}|${r.tripType}|${r.departDate}|${r.stayNights ?? ''}`;
  const had = m.cells.get(key);
  if (!had || r.capturedDate > had.captured_date || (r.capturedDate === had.captured_date && r.price < had.price)) {
    m.cells.set(key, {
      origin: r.origin, destination: r.destination, trip_type: r.tripType, depart_date: r.departDate, return_date: r.returnDate ?? null,
      stay_nights: r.stayNights ?? null, days_ahead: r.daysAhead, price: Math.round(r.price), currency: r.currency,
      carrier: null, stops: r.stops ?? null, duration_min: null, captured_date: r.capturedDate,
    });
    m.version++;
  }
  record('s', r);
}

const bare = ({ origin, destination, tripType, departDate, returnDate }) => ({ origin, destination, tripType, departDate, returnDate });

/** 직항만 거른 날짜별 최저가. 표마다 가장 최근 값 하나 */
export function insertDirect(r) {
  const key = `${r.origin}|${r.destination}|${r.tripType}|${r.departDate}|${r.stayNights ?? ''}`;
  const had = m.direct.get(key);
  if (!had || r.capturedDate > had.captured_date || (r.capturedDate === had.captured_date && r.price < had.price)) {
    m.direct.set(key, {
      origin: r.origin, destination: r.destination, trip_type: r.tripType, depart_date: r.departDate, return_date: r.returnDate ?? null,
      stay_nights: r.stayNights ?? null, days_ahead: r.daysAhead, price: Math.round(r.price), currency: 'KRW',
      carrier: null, stops: 0, duration_min: null, captured_date: r.capturedDate,
    });
    m.version++;
  }
  record('d', { ...bare(r), capturedDate: r.capturedDate, stayNights: r.stayNights ?? null, daysAhead: r.daysAhead, price: Math.round(r.price) });
}

export function saveGeneralHistory(t, history) {
  if (!history.length) return;
  const key = keyOf(t);
  if (!m.past.has(key)) m.past.set(key, new Map());
  for (const h of history) m.past.get(key).set(h.date, h.price);
  record('g', bare(t), history.map(({ date, price }) => ({ date, price })));
}

export function saveLiveFare(t, { general, trip = null, checkedAt, stops = null, direct = null }) {
  const had = m.live.get(keyOf(t));
  if (!had || checkedAt >= had.checkedAt) m.live.set(keyOf(t), { general: general ?? null, checkedAt, trip, stops: stops ?? null, direct: direct ?? null });
  record('l', bare(t), { general, trip, checkedAt, stops, direct });
  if (general) saveGeneralHistory(t, [{ date: new Date(checkedAt).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }), price: general }]);
}

export function savePartnerFares(list) {
  for (const f of list) {
    const had = m.partner.get(keyOf(f));
    if (!had || f.date > had.date || (f.date === had.date && f.price < had.price)) m.partner.set(keyOf(f), { ...f });
  }
  if (list.length) record('p', list);
}

const scansOf = (scope) => m.scans.get(scope) ?? m.scans.set(scope, new Map()).get(scope);
export const getRouteScans = scansOf;

export function markRouteScan(scope, r, { ok, plan = null, at = new Date().toISOString(), completedAt = ok ? at : null }) {
  const key = `${r.origin}|${r.destination}|${r.tripType}`;
  const had = scansOf(scope).get(key);
  scansOf(scope).set(key, {
    attemptedAt: later(at, had?.attemptedAt) ?? '', completedAt: later(completedAt, had?.completedAt), plan: plan ?? had?.plan ?? null,
  });
  if (!scope.includes(':')) record('r', scope, { origin: r.origin, destination: r.destination, tripType: r.tripType }, { ok, plan, at, completedAt });
}

const APPLY = { s: insertSnapshot, g: saveGeneralHistory, l: saveLiveFare, p: savePartnerFares, r: markRouteScan, d: insertDirect };
export function applyOps(ops) {
  replaying = true;
  try { for (const [kind, ...args] of ops) APPLY[kind]?.(...args); } finally { replaying = false; }
}

/**
 * 사이트에서 받은 자료로 채운다.
 * @param {object} b      받은 덩어리 (bundle.pack 이 만든 모양)
 * @param {object} store  그것을 unpack 한 것
 */
export function fill(b, store) {
  reset();
  for (const c of store.cells()) m.cells.set(`${c.origin}|${c.destination}|${c.trip_type}|${c.depart_date}|${c.stay_nights ?? ''}`, c);
  for (const c of store.cells(null, null, null, true)) m.direct.set(`${c.origin}|${c.destination}|${c.trip_type}|${c.depart_date}|${c.stay_nights ?? ''}`, c);
  m.live = store.live('');
  m.partner = store.partner('');
  for (const [k] of b.past) {
    const [origin, destination, tripType, departDate, returnDate] = k.split('|');
    const days = store.past({ origin, destination, tripType, departDate, returnDate }, { since: '', before: '9' });
    m.past.set(k, new Map(days.map((h) => [h.date, h.price])));
  }
  for (const [scope, key, attemptedAt, completedAt, plan] of b.scans) scansOf(scope).set(key, { attemptedAt, completedAt, plan });
  m.version++;
}

/** 조합별 가장 최근 저장값. 바뀐 것이 없으면 직전 것을 그대로 준다. */
export function latestCells(origins, destination, staleDays, nonstop = false) {
  const key = JSON.stringify([origins, destination, staleDays, nonstop]);
  if (cellCache.version === m.version && cellCache.key === key) return cellCache.cells;
  const all = [...(nonstop ? m.direct : m.cells).values()].filter((c) => origins.includes(c.origin));
  const last = all.reduce((a, c) => (c.captured_date > a ? c.captured_date : a), '');
  const cutoff = last && staleDays != null ? new Date(Date.parse(last) - staleDays * 86_400_000).toISOString().slice(0, 10) : '';
  const cells = all.filter((c) => c.captured_date >= cutoff && (destination == null || c.destination === destination));
  if (destination == null) cellCache = { version: m.version, key, cells };
  return cells;
}

const since = (map, field, from) => new Map([...map].filter(([, v]) => v[field] >= from));
export const liveFares = (from) => since(m.live, 'checkedAt', from);
export const partnerFares = (from) => since(m.partner, 'date', from);
export const pastFares = (t, { since: from, before }) => [...(m.past.get(keyOf(t)) ?? [])]
  .filter(([d]) => d >= from && d < before)
  .sort(([a], [b]) => a.localeCompare(b)).map(([date, price]) => ({ date, price }));

/** 지금 떠날 수 있는 표들의 지난 일반가 */
export function currentHistory() {
  const today = todayKST();
  return [...m.past].flatMap(([k, days]) => {
    const [origin, destination, trip_type, depart_date, return_date] = k.split('|');
    if (depart_date < today) return [];
    return [...days].sort(([a], [b]) => a.localeCompare(b))
      .map(([date, price]) => ({ origin, destination, trip_type, depart_date, return_date, date, price }));
  });
}

export const allRouteScans = () => ['calendar', 'range', 'direct', 'verify', 'overnight']
  .flatMap((scope) => [...scansOf(scope)].map(([key, s]) => [scope, key, s.attemptedAt, s.completedAt, s.plan]));
