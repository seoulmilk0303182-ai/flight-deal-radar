// 사이트에 올리는 자료 한 덩어리. PC 가 pack 으로 싸고, 브라우저가 unpack 으로 풀어 deals.js 에 물린다.
// 기록 수십만 건 중 화면 계산에 쓰는 것만 넣고, 같은 말이 되풀이되지 않게 열별로 나눠 담는다.
import { ticketKey } from './deals.js';

export const FORMAT = 1;
const DAY = 86_400_000;
const dayNo = (d) => Date.parse(d) / DAY;
const dayOf = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const todayKST = (t = Date.now()) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });

const CONFIG_KEYS = ['origin', 'currency', 'tripTypes', 'stayNights', 'destinations', 'extraRoutes', 'freshnessDays', 'judge',
  'expectedHorizonDays', 'minDatesForExpected', 'matrixExtraCheapDates', 'matrixMinStays', 'matrixMaxDates'];

/** 차이만 남긴다. 정렬된 날짜는 대부분 0 이나 1 이 된다. */
const delta = (xs) => xs.map((x, i) => (i ? x - xs[i - 1] : x));
const undelta = (xs) => { let n = 0; return xs.map((x) => (n += x)); };

/**
 * @param {object} o
 * @param {Array} o.cells    조합별 최신 저장값 (analyze.latestCells)
 * @param {Map} o.live       확인한 일반가 (db.liveFares)
 * @param {Map} o.partner    대조 가격 (db.partnerFares)
 * @param {Array} [o.scans]  노선별 마지막 수집 (db.allRouteScans). 수집 도구만 쓴다
 * @param {Array} [o.direct] 직항만 거른 조합별 최신값 (analyze.latestCells(..., true))
 * @param {Map} [o.prev]     표마다 바로 앞 수집의 저장값 (db.prevListedPrices). 없으면 싣지 않는다
 * @param {Array} o.history  지난 일반가 [{origin, destination, trip_type, depart_date, return_date, date, price}] 표·날짜순
 */
export function pack({ cfg, cells, direct = [], live, partner, history, scans = [], prev = null, now = Date.now(), totals = {} }) {
  const today = todayKST(now);
  const base = dayNo(today);
  const tickets = new Set();
  const routes = packRoutes(cells, today, base, tickets, prev);
  const directRoutes = packRoutes(direct, today, base, tickets);
  const past = new Map();
  for (const h of history) {
    const key = ticketKey(h.origin, h.destination, h.trip_type, h.depart_date, h.return_date);
    if (!tickets.has(key)) continue;
    (past.get(key) ?? past.set(key, []).get(key)).push(h);
  }
  return {
    v: FORMAT, at: new Date(now).toISOString(), base: today, totals,
    config: { ...Object.fromEntries(CONFIG_KEYS.filter((k) => cfg[k] !== undefined).map((k) => [k, cfg[k]])), live: { validHours: cfg.live?.validHours } },
    routes,
    direct: directRoutes,                         // 예전 화면·수집 도구는 모르는 칸이라 그냥 지나친다
    live: [...live].filter(([k]) => tickets.has(k)).map(([k, l]) => [k, l.general, l.checkedAt, l.trip ?? 0, l.stops ?? 0, l.direct ?? -1]),
    partner: [...partner].map(([k, p]) => [k, p.price, p.date]),
    past: [...past].map(([k, list]) => [k, delta(list.map((h) => dayNo(h.date) - base)), list.map((h) => h.price)]),
    scans,
  };
}

/** 노선별로 묶어 열마다 따로 담는다 */
function packRoutes(cells, today, base, tickets, prev = null) {
  const byRoute = new Map();
  for (const c of cells) {
    if (c.depart_date < today) continue;
    const key = `${c.origin}|${c.destination}|${c.trip_type}`;
    (byRoute.get(key) ?? byRoute.set(key, []).get(key)).push(c);
    tickets.add(ticketKey(c.origin, c.destination, c.trip_type, c.depart_date, c.return_date));
  }
  return [...byRoute].map(([key, list]) => {
    list.sort((a, b) => a.depart_date.localeCompare(b.depart_date) || (a.stay_nights ?? -1) - (b.stay_nights ?? -1));
    const seen = [];                              // 받은 날은 길게 이어지므로 [날, 몇 개] 로 접는다
    for (const c of list) {
      const d = dayNo(c.captured_date) - base;
      if (seen.at(-1)?.[0] === d) seen.at(-1)[1]++; else seen.push([d, 1]);
    }
    return {
      key, seen,
      dep: delta(list.map((c) => dayNo(c.depart_date) - base)),
      stay: list.map((c) => c.stay_nights ?? -1),
      price: list.map((c) => c.price),
      stops: list.map((c) => c.stops ?? -1),     // 가는 편 경유 횟수. 모르면 -1
      // 바로 앞 수집의 저장값. 0 = 없음. 예전 자료에는 이 칸이 없다.
      ...(prev?.size ? { pp: list.map((c) => prev.get(ticketKey(c.origin, c.destination, c.trip_type, c.depart_date, c.return_date)) ?? 0) } : {}),
    };
  });
}

/** 싼 덩어리를 deals.js 가 쓰는 store 로 되돌린다. */
export function unpack(b) {
  if (b.v !== FORMAT) throw new Error('자료 형식이 다릅니다. 새로고침해 주세요.');
  const base = dayNo(b.base);
  const currency = b.config.currency;
  const prev = new Map();
  const all = unpackRoutes(b.routes, base, currency, prev);
  const allDirect = unpackRoutes(b.direct ?? [], base, currency);
  const live = new Map(b.live.map(([k, general, checkedAt, trip, stops, direct]) => [k, {
    general, checkedAt, trip: trip || null, stops: stops || null, direct: direct == null || direct < 0 ? null : direct,
  }]));
  const partner = new Map(b.partner.map(([k, price, date]) => {
    const [origin, destination, tripType, departDate, returnDate] = k.split('|');
    return [k, { origin, destination, tripType, departDate, returnDate, price, date }];
  }));
  const past = new Map(b.past.map(([k, d, price]) => [k, undelta(d).map((n, i) => ({ date: dayOf(base + n), price: price[i] }))]));
  const byRoute = new Map();
  // 새 자료가 늦어도 마지막 확인가를 계속 보여준다. 얼마나 됐는지는 화면의 '확인' 시각이 알려준다.
  const now = Date.parse(b.at);
  const only = (m, field, since) => new Map([...m].filter(([, v]) => v[field] >= since));
  return {
    config: () => b.config, now: () => now,
    // 최근 며칠 창은 올릴 때 이미 잘랐다. 출발지는 늘 전부이거나 노선 하나다.
    cells(origins, destination, _stale, nonstop = false) {
      const list = nonstop ? allDirect : all;
      if (destination == null) return list;
      const key = `${origins}|${destination}|${nonstop}`;
      if (!byRoute.has(key)) byRoute.set(key, list.filter((c) => c.destination === destination && origins.includes(c.origin)));
      return byRoute.get(key);
    },
    // 바로 앞 수집의 저장값. 표 열쇠로 찾으므로 노선을 가려 줄 필요가 없다.
    prev: () => prev,
    scans: () => b.scans ?? [],
    live: (since) => only(live, 'checkedAt', since),
    partner: (since) => only(partner, 'date', since),
    past: (t, { since, before }) => (past.get(ticketKey(t.origin, t.destination, t.tripType, t.departDate, t.returnDate)) ?? [])
      .filter((h) => h.date >= since && h.date < before),
  };
}

/** packRoutes 의 반대 */
function unpackRoutes(routes, base, currency, prev = null) {
  const all = [];
  for (const r of routes) {
    const [origin, destination, trip_type] = r.key.split('|');
    const dep = undelta(r.dep);
    const seen = r.seen.flatMap(([d, n]) => Array(n).fill(d));
    r.price.forEach((price, i) => {
      const stay = r.stay[i] < 0 ? null : r.stay[i];
      const depart = dayOf(base + dep[i]);
      const back = stay == null ? null : dayOf(base + dep[i] + stay);
      if (prev && r.pp?.[i] > 0) prev.set(ticketKey(origin, destination, trip_type, depart, back), r.pp[i]);
      all.push({
        origin, destination, trip_type, depart_date: depart,
        return_date: back, stay_nights: stay,
        days_ahead: dep[i] - seen[i], price, currency, carrier: null, stops: r.stops?.[i] >= 0 ? r.stops[i] : null, duration_min: null,
        captured_date: dayOf(base + seen[i]),
      });
    });
  }
  return all;
}
