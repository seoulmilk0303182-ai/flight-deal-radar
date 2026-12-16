// 지금 가격이 싼지 판정한다. 임의의 비중이나 점수는 쓰지 않는다 — 누구나 다시 세어 볼 수 있는 값만 쓴다.
//
//   판정           : 같은 표(출발일·귀국일이 똑같은)가 지난 180일 동안 얼마였는지와 견준다.
//                    싼 쪽 25% 안이면 '싼 편', 비싼 쪽 25% 안이면 '비싼 편', 나머지는 '보통'.
//                    단, 같은 시기(성수기·평시·비수기)의 보통 가격보다 비싸면 '싼 편' 이라 하지 않는다.
//   같은 시기 대비  : 같은 노선에서 같은 시기에 떠나는 날들의 최저가 중앙값과 견준다.
//
// 화면에 내거는 값은 실제 검색으로 확인한 '일반가'(모든 결제수단)뿐이다. 날짜 격자의 저장값은
// 카드 할인가가 섞여 있어, 어느 표를 확인할지 고르는 데만 쓴다.
//
// 서로 다른 표의 과거 기록을 뭉쳐 기준으로 삼지 않는다. 잔여일수와 성수기가 뒤섞여
// 어느 노선이든 늘 "평소보다 쌈" 이 나오기 때문이다.
//
// 이 파일은 PC 서버와 웹사이트(브라우저)가 똑같이 쓴다. 그래서 DB 나 파일을 직접 읽지 않고,
// 값을 내주는 곳(store)을 useStore 로 받는다. PC 는 analyze.js 가, 브라우저는 public/engine.js 가 넣어 준다.
import { seasonsFrom } from './season.js';
import { allRoutes, originFor } from './routes.js';
import { airport, originAirport, distanceFromOrigin } from './airports.js';

/**
 * @type {{
 *   config: () => object, now: () => number,          브라우저의 now 는 자료를 올린 시각이다
 *   cells: (origins:string[], destination:string|null, staleDays:number|null) => Array,  조합별 가장 최근 저장값
 *   live: (since:string) => Map, partner: (since:string) => Map,
 *   past: (ticket:object, range:{since:string, before:string}) => Array<{date:string, price:number}>,
 *   prev?: (origins:string[], destination:string|null) => Map,  표마다 바로 앞 수집의 저장값 (ticketKey → 가격). 없으면 비교하지 않는다
 *   scans?: () => Array,                              노선별 수집 기록 [범위, '출발|도착|여정', 시도, 완료, 조각]
 * }}
 */
let store;
export const useStore = (s) => { store = s; };
const loadConfig = () => store.config();
export const currentConfig = loadConfig;
const todayKST = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
export const ticketKey = (o, d, tt, dep, ret) => `${o}|${d}|${tt}|${dep}|${ret ?? ''}`;

const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function median(sorted) {
  if (!sorted.length) return null;
  const m = sorted.length >> 1;
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

/** 정렬된 배열에서 value 의 백분위(0=가장 낮음/좋음, 1=가장 높음) */
function percentileRank(sorted, value) {
  if (!sorted.length) return null;
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < value) lo = mid + 1; else hi = mid;
  }
  return lo / sorted.length;
}

const round1 = (v) => (v == null ? null : Number(v.toFixed(1)));
const pctDiff = (v, base) => (base ? round1(((v - base) / base) * 100) : null);

/**
 * 같은 표의 지난 가격들 사이에서 지금 가격이 어디쯤인지.
 *
 * 사분위(25% / 75%)는 통계에서 '아래쪽 · 가운데 절반 · 위쪽' 을 가르는 표준 구분이다.
 * 같은 값인 날은 절반만 센다(중간순위). 그러지 않으면 반년 내내 같은 가격인 표가
 * "더 싼 날이 없다" 는 이유로 '싼 편' 이 된다.
 */
export function judgePast(price, pastPrices, { minDays = 10, vsSeasonPct = null } = {}) {
  const days = pastPrices.length;
  if (days < minDays) {
    return { verdict: '기록 부족', grade: '?', pastDays: days, pastCheaperDays: null, pastPercentile: null, pastMin: null, pastMedian: null, vsPastPct: null };
  }
  const sorted = [...pastPrices].sort((a, b) => a - b);
  const mid = median(sorted);
  const cheaper = sorted.filter((p) => p < price).length;
  const equal = sorted.filter((p) => p === price).length;
  const rank = (cheaper + equal / 2) / days;
  let [verdict, grade] = cheaper === 0 && price < mid ? ['기록상 최저', 'A+']
    : rank <= 0.25 ? ['싼 편', 'A']
      : rank < 0.75 ? ['보통', 'B'] : ['비싼 편', 'C'];
  // 이 표로는 싼 날이어도, 같은 시기 다른 날보다 비싸면 싸다고 할 수 없다.
  const heldBySeason = grade.startsWith('A') && vsSeasonPct > 0;
  if (heldBySeason) [verdict, grade] = ['보통', 'B'];
  return {
    verdict, grade, heldBySeason, pastDays: days, pastCheaperDays: cheaper,
    pastPercentile: Math.round(rank * 100), pastMin: sorted[0], pastMedian: Math.round(mid),
    // 중앙값이 아니라 최저가와 견준다. 네이버 기록에는 싼 항공사가 빠진 날이 섞여 있어
    // (같은 표가 50만↔100만을 오간다) 중앙값 대비 %는 할인폭을 부풀린다.
    vsPastPct: pctDiff(price, sorted[0]),
  };
}

/** 이 표의 지난 일반가. 확인한 날의 값은 '지금' 이므로 뺀다. */
export function ticketHistory(t) {
  const before = new Date(t.checkedAt ?? Date.now()).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  const since = new Date(Date.parse(before) - (loadConfig().judge?.pastDays ?? 180) * 86_400_000).toISOString().slice(0, 10);
  return store.past(t, { since, before });
}

/**
 * 그 목적지에 "보통 얼마면 가는가" = 보통 날 가격(expected).
 *
 * 거리 기반 추정(₩/km 회귀)은 같은 거리라도 노선 사정이 전혀 다른 걸 무시해서
 * 미야코 기대 36만 / 실제 159만 같은 엉뚱한 값이 나왔다. 그래서 같은 목적지의
 * 실제 관측가에서 뽑는다.
 *
 * 출발일마다 최저가를 하나씩 고른 뒤 그 중앙값을 쓴다. 조합 전체 평균을 쓰면
 * 비싼 일정(성수기·긴 체류)이 표본을 끌어올려 값이 부풀려진다.
 */
function expectedForRoute(cells, { horizonDays = 180, minDates = 5, sameSeason = null } = {}) {
  // 목적지마다 모아둔 기간이 다르면(어디는 2일치, 어디는 1년치) 보통 날 가격을 나란히 놓을 수 없다.
  // 그래서 같은 길이의 창으로 자르고, 표본이 모자라면 판정을 보류한다.
  const byDate = new Map();
  for (const c of cells) {
    if (c.days_ahead == null || c.days_ahead > (sameSeason ? 330 : horizonDays)) continue;
    if (sameSeason && !sameSeason(c.depart_date)) continue;
    const cur = byDate.get(c.depart_date);
    if (cur == null || c.price < cur) byDate.set(c.depart_date, c.price);
  }
  const perDate = [...byDate.values()].sort((a, b) => a - b);
  return {
    expected: perDate.length >= minDates ? median(perDate) : null,
    dates: perDate.length,
    low: perDate[0] ?? null,
    high: perDate[perDate.length - 1] ?? null,
    enough: perDate.length >= minDates,
  };
}

/**
 * 조합별 최신 관측치를 모은다. 이게 "지금 조회되는 항공권" 의 실체다.
 * 조합 = 목적지 × 여정타입 × 출발일 × 체류박수.
 */
/** 비교에 넣을 출발지들. 지정하지 않으면 설정에 있는 출발지 전부. */
function originsOf(cfg, origin) {
  return origin ? [origin] : [...new Set([cfg.origin, ...allRoutes(cfg).map((r) => r.origin)])];
}

let seasonCache = { cells: null, of: null };
/** 출발일의 시기. 필터와 무관하게 늘 전체 노선으로 정한다. */
function seasons(cfg) {
  const cells = store.cells(originsOf(cfg, null), null, cfg.freshnessDays ?? 3);
  if (seasonCache.cells !== cells) seasonCache = { cells, of: seasonsFrom(cells) };
  return seasonCache.of;
}

/**
 * 노선마다 마지막으로 날짜별 가격을 다 받은 시각. '출발|도착|여정' → ISO 시각.
 * 직항만 볼 때는 직항 수집 시각을 본다. 확인 검색(verify)은 저장값을 새로 받지 않으므로 세지 않는다.
 */
function scanTimes(nonstop = false) {
  const scopes = nonstop ? ['direct'] : ['range', 'calendar'];
  const out = new Map();
  for (const [scope, key, , done] of store.scans?.() ?? []) {
    if (!done || !scopes.includes(scope)) continue;
    if (!out.has(key) || done > out.get(key)) out.set(key, done);
  }
  return out;
}

const hoursAgo = (h) => new Date(store.now() - h * 3_600_000).toISOString();

/** 조합에 확인한 일반가를 붙인다. 확인했는데 파는 곳이 없던 표는 뺀다. */
function withLive(cells, cfg, nonstop = false) {
  const live = store.live(hoursAgo(cfg.live?.validHours ?? 36));
  const out = [];
  for (const c of cells) {
    const l = live.get(ticketKey(c.origin, c.destination, c.trip_type, c.depart_date, c.return_date));
    if (nonstop) {
      // 직항만 볼 때는 확인한 직항 일반가를 쓴다. 확인해 보니 그날 직항이 없으면 뺀다.
      if (l?.direct === 0) continue;
      out.push(l?.direct ? { ...c, general: l.direct, checkedAt: l.checkedAt, liveStops: c.trip_type === 'RT' ? [0, 0] : [0], direct: l.direct } : c);
      continue;
    }
    if (l && !l.general) continue;
    out.push(l ? { ...c, general: l.general, checkedAt: l.checkedAt, trip: l.trip, liveStops: l.stops ?? null, direct: l.direct ?? null } : c);
  }
  return out;
}

/** 한 노선에서 저장값이 싼 순서로 n 개 — 실제 검색으로 확인할 후보. 날짜·체류를 주면 그 안에서만. */
export function cheapestTickets({ origin, destination, tripType }, n, within = {}) {
  const cfg = loadConfig();
  return withLive(currentCells({ ...within, origins: [origin], destination, tripType, staleDays: cfg.freshnessDays ?? 3 }), cfg, Boolean(within.nonstop))
    .filter((c) => c.days_ahead > 0)
    .sort((a, b) => a.price - b.price)
    .slice(0, n)
    .map((c) => ({ origin, destination, tripType, departDate: c.depart_date, returnDate: c.return_date, price: c.price, general: c.general, checkedAt: c.checkedAt }));
}

function currentCells({
  origins, tripType = null, stayNights = null, stayMin = null, stayMax = null, destination = null,
  departFrom = null, departTo = null, maxDaysAhead = null, staleDays = null, nonstop = false,
}) {
  const all = store.cells(origins, destination, staleDays, nonstop);
  const sn = stayNights == null ? null : Number(stayNights);
  const within = maxDaysAhead == null ? null : Number(maxDaysAhead);
  const today = todayKST();
  return all.filter((c) => c.depart_date >= today && (tripType == null || c.trip_type === tripType)
    && (sn == null || c.stay_nights === sn)
    && (stayMin == null || c.stay_nights >= stayMin)
    && (stayMax == null || c.stay_nights <= stayMax)
    && (departFrom == null || c.depart_date >= departFrom)
    && (departTo == null || c.depart_date <= departTo)
    && (within == null || c.days_ahead <= within));
}

/** 비교에 쓸 만한 출발일 목록 — 지금 조회분에서 목적지가 minDestinations 곳 이상 모인 날짜만 */
export function availableDepartDates({ origin = null, tripType = null, minDestinations = 3, limit = 400 } = {}) {
  const cfg = loadConfig();
  const byDate = new Map();
  for (const c of currentCells({ origins: originsOf(cfg, origin), tripType, staleDays: cfg.freshnessDays ?? 3 })) {
    if (c.days_ahead < 0) continue;
    let d = byDate.get(c.depart_date);
    if (!d) byDate.set(c.depart_date, d = { date: c.depart_date, seen: new Set(), minPrice: Infinity, daysAhead: Infinity });
    d.seen.add(`${c.origin}|${c.destination}`);
    d.minPrice = Math.min(d.minPrice, c.price);
    d.daysAhead = Math.min(d.daysAhead, c.days_ahead);
  }
  return [...byDate.values()]
    .filter((d) => d.seen.size >= minDestinations)
    .sort((x, y) => x.date.localeCompare(y.date))
    .slice(0, limit)
    .map(({ seen, ...d }) => ({ ...d, destinations: seen.size }));
}

/** 한 목적지의 출발일별 최저가 달력 */
export function destinationCalendar(destination, tripType = 'RT', { origin = null, stayMin = null, stayMax = null, nonstop = false } = {}) {
  const cfg = loadConfig();
  const org = origin ?? originFor(cfg, destination);
  // 이미 떠난 날짜는 고를 수 없으니 뺀다.
  const today = todayKST();
  // 날짜마다 가장 최근에 받은 값들 중 최저가. 체류 박수도 그 표의 것이다.
  const byDate = new Map();
  for (const c of store.cells([org], destination, cfg.freshnessDays ?? 3, nonstop)) {
    if (c.trip_type !== tripType || c.depart_date < today) continue;
    if ((stayMin != null && c.stay_nights < stayMin) || (stayMax != null && c.stay_nights > stayMax)) continue;
    const cur = byDate.get(c.depart_date);
    if (!cur || c.captured_date > cur.capturedDate || (c.captured_date === cur.capturedDate && c.price < cur.price)) {
      byDate.set(c.depart_date, { date: c.depart_date, price: c.price, daysAhead: c.days_ahead, capturedDate: c.captured_date, stayNights: c.stay_nights });
    }
  }
  const days = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));

  const prices = days.map((d) => d.price).sort((a, b) => a - b);
  const enriched = days.map((d) => ({
    ...d,
    percentile: Number((percentileRank(prices, d.price) * 100).toFixed(0)),
  }));

  // 월별로 접어 "몇 월에 가는 게 싼가" 를 바로 보이게 한다.
  const months = new Map();
  for (const d of enriched) {
    const m = d.date.slice(0, 7);
    if (!months.has(m)) months.set(m, []);
    months.get(m).push(d);
  }
  const byMonth = [...months.entries()].map(([month, list]) => {
    const sorted = [...list].sort((a, b) => a.price - b.price);
    return {
      month,
      n: list.length,
      min: sorted[0].price,
      median: median(list.map((x) => x.price).sort((a, b) => a - b)),
      bestDate: sorted[0].date,
      bestStay: sorted[0].stayNights,
    };
  }).sort((a, b) => a.month.localeCompare(b.month));

  return {
    origin: org, destination, tripType,
    name: airport(destination).ko,
    currency: cfg.currency,
    days: enriched,
    byMonth,
    cheapest: [...enriched].sort((a, b) => a.price - b.price).slice(0, 10),
    min: prices[0] ?? null,
    max: prices[prices.length - 1] ?? null,
    median: median(prices),
  };
}

/**
 * 노선 단위 대조. 우리가 보여주는 표와 날짜까지 같은 해외 가격은 거의 없다 (268개 중 2개).
 * 그래서 양쪽에 다 있는 날짜들만 모아 네이버가 보통 몇 % 싸거나 비싼지를 본다.
 */
function partnerSummary(list, cells) {
  if (!list?.length) return null;
  const ours = new Map(cells.map((c) => [`${c.depart_date}|${c.return_date}`, c.general ?? c.price]));
  const pct = list.map((p) => [ours.get(`${p.departDate}|${p.returnDate}`), p.price])
    .filter(([a]) => a).map(([a, b]) => (a / b - 1) * 100).sort((a, b) => a - b);
  const { departDate, stayNights, price, date } = list.reduce((b, p) => (p.price < b.price ? p : b));
  return { pairs: pct.length, vsPct: pct.length >= 5 ? round1(median(pct)) : null, best: { departDate, stayNights, price, date } };
}

export function computeDeals({
  tripType = null, origin = null, stayNights = null, stayMin = null, stayMax = null,
  departDate = null, departFrom = null, departTo = null,
  maxDaysAhead = null, staleDays = undefined,
  region = null, regions = null, country = null, nonstop = false,
} = {}) {
  const cfg = loadConfig();
  const origins = originsOf(cfg, origin);
  const sn = stayNights == null ? null : Number(stayNights);
  const stale = staleDays === undefined ? (cfg.freshnessDays ?? 3) : staleDays;

  // departDate 는 "그 하루" 를 뜻하는 짧은 표기. 내부적으로는 범위로 다룬다.
  const from = departFrom ?? departDate ?? null;
  const to = departTo ?? departDate ?? null;
  const cells = withLive(currentCells({ origins, tripType, stayNights: sn, stayMin, stayMax, departFrom: from, departTo: to, maxDaysAhead, staleDays: stale, nonstop }), cfg, nonstop);
  const seasonOf = seasons(cfg);
  const scanned = scanTimes(nonstop);
  const partner = store.partner(hoursAgo(8 * 24).slice(0, 10));      // Aviasales 는 일주일쯤 된 검색까지 내준다
  const partnerRoutes = new Map();
  for (const p of partner.values()) {
    const nights = Math.round((Date.parse(p.returnDate) - Date.parse(p.departDate)) / 86_400_000);
    if ((sn != null && nights !== sn) || (stayMin != null && nights < stayMin) || (stayMax != null && nights > stayMax)) continue;
    if ((from && p.departDate < from) || (to && p.departDate > to)) continue;
    const k = `${p.origin}|${p.destination}|${p.tripType}`;
    (partnerRoutes.get(k) ?? partnerRoutes.set(k, []).get(k)).push({ ...p, stayNights: nights });
  }

  // 보통 날 가격은 날짜 필터를 걸지 않은 전체에서 뽑는다.
  // 특정 출발일만 걸러낸 집합으로 계산하면 목적지마다 날짜가 1개뿐이라
  // 전부 "데이터 부족" 이 되어 버린다 — 실제로 그렇게 나왔다.
  const baseCells = (from || to)
    ? currentCells({ origins, tripType, stayNights: sn, stayMin, stayMax, maxDaysAhead, staleDays: stale, nonstop })
    : cells;
  const baseByRoute = new Map();
  for (const c of baseCells) {
    const k = `${c.origin}|${c.destination}|${c.trip_type}`;
    if (!baseByRoute.has(k)) baseByRoute.set(k, []);
    baseByRoute.get(k).push(c);
  }
  // 권역은 여러 개를 켜고 끌 수 있다 (체크박스). region 은 단일 지정용 짧은 표기.
  const regionSet = regions?.length ? new Set(regions) : (region ? new Set([region]) : null);

  // 목적지별로 지금 가장 싼 조합을 대표로 세운다.
  const byRoute = new Map(); // `${dest}|${tt}` -> {best, cells[]}
  for (const c of cells) {
    const k = `${c.origin}|${c.destination}|${c.trip_type}`;
    if (!byRoute.has(k)) byRoute.set(k, { cells: [], best: null });
    const g = byRoute.get(k);
    g.cells.push(c);
    // 확인한 일반가가 있으면 그중 제일 싼 것. 없으면 저장값이 제일 싼 것을 '확인 전' 으로 보여준다.
    const better = !g.best || (c.general && g.best.general ? c.general < g.best.general
      : c.general || g.best.general ? Boolean(c.general) : c.price < g.best.price);
    if (better) g.best = c;
  }

  // km당 가격을 견줄 '비슷한 거리' 노선들. 권역을 좁혀도 비교 대상은 전체 노선에서 고른다.
  const kmPool = [];
  for (const [key, g] of byRoute) {
    const c = g.best;
    const km = c?.general ? distanceFromOrigin(c.destination, c.origin) : null;
    if (km) kmPool.push({ key, km, wpk: c.general / (km * (c.trip_type === 'RT' ? 2 : 1)) });
  }

  const rows = [];
  for (const [routeKey, g] of byRoute) {
    const c = g.best;
    if (!c) continue;
    const info = airport(c.destination);
    // 권역/국가를 좁히면 그 안에서만 순위를 매긴다. 일본끼리 비교할 때
    // 전체 목적지 기준 백분위를 쓰면 일본은 전부 "비싸다" 로 나온다.
    if (regionSet && !regionSet.has(info.region)) continue;
    if (country && info.country !== country) continue;
    const km = distanceFromOrigin(c.destination, c.origin);
    const legs = c.trip_type === 'RT' ? 2 : 1;
    const prices = g.cells.map((x) => x.price).sort((a, b) => a - b);

    rows.push({
      origin: c.origin,
      originName: originAirport(c.origin).ko,
      destination: c.destination,
      name: info.ko,
      country: info.country,
      region: info.region,
      tripType: c.trip_type,
      km,
      price: c.general ?? c.price,
      verified: Boolean(c.general),
      checkedAt: c.checkedAt ?? null,
      listedPrice: c.price,
      // 아직 확인하지 않은 표 중 더 쌀 수도 있는 것 (3% 넘게 쌀 때만)
      maybeCheaper: (() => {
        if (!c.general) return null;
        const u = g.cells.reduce((b, x) => (!x.general && x.days_ahead > 0 && (!b || x.price < b.price) ? x : b), null);
        return u && u.price < c.general * 0.97 ? { price: u.price, departDate: u.depart_date, stayNights: u.stay_nights } : null;
      })(),
      trip: c.trip ?? null,
      season: seasonOf(c.origin, c.destination, c.depart_date),
      partner: partner.get(ticketKey(c.origin, c.destination, c.trip_type, c.depart_date, c.return_date)) ?? null,
      partnerRoute: partnerSummary(partnerRoutes.get(routeKey), g.cells),
      currency: c.currency,
      carrier: c.carrier,
      stops: c.liveStops ?? null,             // 확인한 표의 [가는 편, 오는 편] 경유 횟수
      outStops: c.stops ?? null,              // 날짜별 가격이 알려 준 가는 편 경유 횟수
      direct: nonstop ? null : (c.direct ?? null),   // 같은 날 직항 일반가 (0 = 직항 없음)
      nonstop,
      durationMin: c.duration_min,
      departDate: c.depart_date,
      returnDate: c.return_date,
      stayNights: c.stay_nights,
      daysAhead: c.days_ahead,
      capturedDate: c.captured_date,
      collectedAt: scanned.get(routeKey) ?? null,     // 이 노선을 마지막으로 다 받은 시각

      wonPerKm: km ? Number(((c.general ?? c.price) / (km * legs)).toFixed(1)) : null,
      kmPeerWon: c.general && km ? kmPeers(kmPool, routeKey, km) : null,
      combos: g.cells.length,
      comboLow: prices[0] ?? null,
      comboHigh: prices[prices.length - 1] ?? null,
      comboMedian: median(prices),
      ...(() => {
        const season = seasonOf(c.origin, c.destination, c.depart_date);
        const e = expectedForRoute(baseByRoute.get(routeKey) ?? g.cells, {
          sameSeason: season ? (d) => seasonOf(c.origin, c.destination, d) === season : null,
          horizonDays: cfg.expectedHorizonDays ?? 180,
          minDates: cfg.minDatesForExpected ?? 5,
        });
        return {
          expected: e.expected == null ? null : Math.round(e.expected),
          expectedDates: e.dates,
          dateLow: e.low,
          dateHigh: e.high,
        };
      })(),
    });
  }

  const allKm = rows.map((r) => r.wonPerKm).filter((v) => v != null).sort((a, b) => a - b);
  const allMedianKm = median(allKm);
  for (const r of rows) {
    r.vsExpectedPct = pctDiff(r.price, r.expected);
    r.vsPartnerPct = r.verified && r.partner ? pctDiff(r.price, r.partner.price) : null;
    // 지난 가격 그래프는 경유를 가리지 않은 값이라 직항 값과 견줄 수 없다.
    Object.assign(r, judgePast(r.price, nonstop ? [] : ticketHistory(r).map((h) => h.price), { minDays: cfg.judge?.minDays ?? 10, vsSeasonPct: r.vsExpectedPct }));
    // 저장값은 카드 할인가가 섞여 있어 일반가 기록과 견줄 수 없다.
    if (!r.verified) Object.assign(r, { verdict: '확인 전', grade: '?', pastCheaperDays: null, pastPercentile: null, vsPastPct: null });
    // 아끼는 돈 = 그곳을 같은 시기에 가는 보통 가격 − 지금 가격. 확인한 일반가로만 센다.
    r.saveWon = r.verified && r.expected != null ? r.expected - r.price : null;
    // 비슷한 거리 노선보다 km당 몇 배인가. 표가 적어 평소 가격부터 부풀려진 노선을 가린다.
    r.kmVsPeers = r.kmPeerWon && r.wonPerKm ? Number((r.wonPerKm / r.kmPeerWon).toFixed(2)) : null;
    r.pricey = r.kmVsPeers != null && r.kmVsPeers >= (cfg.judge?.priceyKmRatio ?? PRICEY_KM_RATIO);
    if (r.kmPeerWon) r.kmPeerWon = Math.round(r.kmPeerWon);
    Object.assign(r, advise(r));
  }

  return {
    origin: origin ?? cfg.origin,
    currency: cfg.currency,
    stayNights: sn,
    departDate,
    departFrom: from,
    departTo: to,
    maxDaysAhead,
    region: region ?? null,
    regions: regionSet ? [...regionSet] : null,
    asOf: rows.length ? rows.map((r) => r.capturedDate).sort().at(-1) : null,
    medianWonPerKm: allMedianKm == null ? null : Number(allMedianKm.toFixed(1)),
    generatedAt: new Date().toISOString(),
    rows,
  };
}

/**
 * 비슷한 거리(거리의 3/4 ~ 4/3)를 가는 다른 노선들의 km당 가격 중앙값.
 * km당 가격은 거리가 짧을수록 비싸므로 거리가 비슷한 노선끼리만 견준다.
 * 6곳이 안 되면 3/5 ~ 5/3 로 넓혀 보고, 그래도 모자라면 견주지 않는다.
 */
function kmPeers(pool, key, km) {
  for (const [lo, hi] of [[0.75, 4 / 3], [0.6, 5 / 3]]) {
    const p = pool.filter((x) => x.key !== key && x.km >= km * lo && x.km <= km * hi).map((x) => x.wpk).sort((a, b) => a - b);
    if (p.length >= 6) return median(p);
  }
  return null;
}
/**
 * 비슷한 거리 노선보다 km당 이만큼 넘게 비싸면 '비싼 노선'. 실측 분포(196곳)에서 위쪽 약 12%다.
 * 이런 노선은 평소 가격부터 높게 잡혀 있어(표가 적은 섬·소도시 등) 조금만 내려도 '평소보다 쌈' 이 크게 나온다.
 */
export const PRICEY_KM_RATIO = 1.5;

/**
 * 사람 말로 된 추천 한 마디. 두 물음을 함께 본다.
 *   이 여행이 싼가 : 같은 시기에 그곳에 가는 보통 가격보다 싼가 (vsExpectedPct)
 *   지금 살 때인가 : 같은 표의 지난 가격 중 지금이 싼 쪽인가 (grade). 비싼 쪽이면 기다리면 내려갈 여지가 있다.
 * 다만 출발이 3주 안이면 기다릴수록 오르는 게 보통이라 '기다려 보기' 라고 하지 않는다.
 * 비슷한 거리 노선보다 km당 크게 비싼 노선(pricey)은 평소 가격이 부풀려져 있으므로 이득이라고 하지 않는다.
 * adviceRank 는 정렬용 — 작을수록 먼저.
 */
export function advise(r) {
  if (!r.verified) return { advice: '확인 전', adviceRank: 6 };
  // 직항만 볼 때는 지난 기록이 없어 '그 시기 직항 보통 가격' 하고만 견준다. 그래서 '지금 사기 좋음' 까지는 말하지 않는다.
  if (r.nonstop && r.grade === '?') {
    const v = r.vsExpectedPct;
    if (v == null) return { advice: '판단 보류', adviceRank: 5 };
    if (v >= 15) return r.daysAhead != null && r.daysAhead < 21 ? { advice: '비싼 편', adviceRank: 4 } : { advice: '기다려 보기', adviceRank: 4 };
    if (r.pricey) return { advice: '비싼 노선', adviceRank: 3 };
    return v <= -15 ? { advice: '괜찮음', adviceRank: 1 } : { advice: '보통', adviceRank: 2 };
  }
  const trip = r.vsExpectedPct;
  const low = r.grade === 'A+' || r.grade === 'A';
  if (r.grade === 'C') return r.daysAhead != null && r.daysAhead < 21 ? { advice: '비싼 편', adviceRank: 4 } : { advice: '기다려 보기', adviceRank: 4 };
  if (r.pricey) return { advice: '비싼 노선', adviceRank: 3 };
  // 가장 싼 날짜를 골라 놓은 줄이라 대부분 '보통 날' 보다 싸게 나온다. 그래서 기준을 높게 둔다.
  if (r.grade === 'A+' && trip != null && trip <= -10) return { advice: '지금 사기 좋음', adviceRank: 0 };
  if (low || (trip != null && trip <= -15)) return { advice: '괜찮음', adviceRank: 1 };
  if (r.grade === '?') return { advice: '판단 보류', adviceRank: 5 };
  return { advice: '보통', adviceRank: 2 };
}

export const SORT_KEYS = [
  'adviceRank', 'saveWon', 'kmVsPeers', 'vsPastPct', 'pastPercentile', 'vsExpectedPct', 'price', 'wonPerKm', 'km', 'durationMin',
  'name', 'departDate', 'stayNights',
];

export function sortRows(rows, key = 'vsPastPct', order = 'asc') {
  if (!SORT_KEYS.includes(key)) key = 'vsPastPct';
  const dir = order === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    // 실제로 확인하지 않은 값은 확인한 값과 순위를 다투지 않는다.
    if ((a.verified === false) !== (b.verified === false)) return a.verified === false ? 1 : -1;
    const av = a[key];
    const bv = b[key];
    // 지난 기록이 모자라 판정이 없는 노선끼리는 '같은 시기 대비' 순으로 둔다.
    if (av == null && bv == null) return (a.vsExpectedPct ?? Infinity) - (b.vsExpectedPct ?? Infinity) || 0;
    if (av == null) return 1;      // 값 없는 행은 항상 뒤로
    if (bv == null) return -1;
    if (typeof av === 'string') return av.localeCompare(bv, 'ko') * dir;
    // 추천이 같으면 더 많이 아끼는 쪽이 먼저
    if (key === 'adviceRank' && av === bv) return (b.saveWon ?? -Infinity) - (a.saveWon ?? -Infinity);
    return (av - bv) * dir;
  });
}

/**
 * 권역별로 지금 비교 가능한 목적지가 몇 곳인지. 탭에 붙이는 숫자.
 * 필터는 computeDeals 와 같은 것을 받되 region 만 뺀다.
 */
export function regionCounts(opts = {}) {
  const { rows } = computeDeals({ ...opts, region: null, regions: null, country: null });
  const counts = {};
  for (const r of rows) counts[r.region] = (counts[r.region] ?? 0) + 1;
  return { counts, total: rows.length };
}

/** 지금 조회분에 존재하는 체류 박수 목록 */
export function availableStayNights({ origin = null, tripType = null } = {}) {
  const cfg = loadConfig();
  const cells = currentCells({ origins: originsOf(cfg, origin), tripType, staleDays: cfg.freshnessDays ?? 3 });
  return [...new Set(cells.map((c) => c.stay_nights).filter((n) => n != null))].sort((a, b) => a - b);
}

/**
 * 체류 박수별로, 같은 시기의 보통 가격보다 가장 많이 싼 목적지.
 * 여행 길이를 먼저 정한 뒤 목적지를 고를 때 쓴다.
 */
export function stayLengthRanking({ tripType = 'RT', origin = null, topN = 5, departDate = null, departFrom = null, departTo = null } = {}) {
  const out = [];
  for (const nights of availableStayNights({ origin, tripType })) {
    const { rows } = computeDeals({ tripType, origin, stayNights: nights, departDate, departFrom, departTo });
    if (!rows.length) continue;
    const prices = rows.map((r) => r.price).sort((a, b) => a - b);
    out.push({
      stayNights: nights,
      destinations: rows.length,
      medianPrice: median(prices),
      cheapest: sortRows(rows, 'price', 'asc')[0] ?? null,
      top: sortRows(rows, 'vsExpectedPct', 'asc').slice(0, topN),
    });
  }
  return out;
}

/**
 * 한 목적지를 "언제 · 며칠" 가는 게 좋은지 격자.
 * 색은 그 목적지의 지금 조회분 안에서의 상대 위치다(다른 목적지나 과거와 비교하지 않는다).
 */
export function routeMatrix(destination, tripType = 'RT', {
  origin = null, maxDaysAhead = null, staleDays = undefined,
  departFrom = null, departTo = null, stayMin = null, stayMax = null, nonstop = false,
} = {}) {
  const cfg = loadConfig();
  const org = origin ?? originFor(cfg, destination);
  const stale = staleDays === undefined ? (cfg.freshnessDays ?? 3) : staleDays;
  const scope = { origins: [org], tripType, destination, maxDaysAhead, staleDays: stale, departFrom, departTo, stayMin, stayMax };
  // 확인한 표는 일반가로 바꿔 보여주되, 지난 수집과 견줄 때 쓰려고 저장값을 listedPrice 로 남긴다.
  const cells = withLive(currentCells({ ...scope, nonstop }), cfg, nonstop)
    .map((c) => (c.general ? { ...c, price: c.general, listedPrice: c.price } : c));
  // 이 노선을 가장 최근에 받은 날. 날짜·체류 조건과 무관하게 노선 전체에서 본다.
  // 이 날 받지 못한 칸은 최근 수집에서 빠진 '지난 값' 이다.
  const routeAsOf = store.cells([org], destination, stale, nonstop)
    .reduce((m, c) => (c.trip_type === tripType && c.captured_date > m ? c.captured_date : m), '') || null;
  // 지난 수집의 저장값. 직항 격자는 따로 받은 값이라 날짜별 저장값과 견줄 수 없다.
  const prev = (!nonstop && store.prev?.([org], destination)) || new Map();
  const seasonOf = seasons(cfg);
  // 칸마다 '그날 직항은 얼마' 를 함께 알린다. 직항 격자를 받은 노선이면, 없는 날은 직항이 없는 날이다.
  const directOf = new Map(nonstop ? [] : currentCells({ ...scope, nonstop: true }).map((c) => [`${c.depart_date}|${c.stay_nights}`, c.price]));

  // 달력 수집분은 날짜마다 한 칸(최저가 조합)만 있어 격자를 성기게 만든다.
  // 격자는 체류 선택지가 여러 개인 날짜만 보여주고, 1년치는 달력 섹션이 맡는다.
  const perDate = new Map();
  for (const c of cells) perDate.set(c.depart_date, (perDate.get(c.depart_date) ?? 0) + 1);
  // 사용자가 날짜를 콕 집었으면 칸이 하나뿐인 날도 전부 보여준다.
  const pinned = Boolean(departFrom || departTo);
  const minStays = pinned || (stayMin != null && stayMin === stayMax) ? 1 : (cfg.matrixMinStays ?? 2);

  // 칸이 여러 개인 날짜는 기본으로 넣는다.
  const keepDates = new Set(
    [...perDate.entries()].filter(([, n]) => n >= minStays).map(([d]) => d),
  );

  // 이 목적지의 진짜 최저가가 나온 날짜는 칸이 하나뿐이어도 반드시 넣는다.
  // 그러지 않으면 표의 "현재 최저가" 와 격자의 최저가가 어긋난다.
  const overallBest = cells.reduce((b, c) => (!b || c.price < b.price ? c : b), null);
  if (overallBest) keepDates.add(overallBest.depart_date);

  // 칸이 하나뿐이어도 "싼 편" 이면 보여준다. 달력 수집분은 날짜당 한 칸이라
  // 그냥 걸러내면 정작 싼 날들이 격자에서 사라진다.
  if (!pinned) {
    const all = cells.map((c) => c.price).sort((a, b) => a - b);
    const cheapLine = median(all);                       // 이 목적지 중앙값보다 싸면 "싼 편"
    const extras = cells
      .filter((c) => !keepDates.has(c.depart_date) && cheapLine != null && c.price <= cheapLine)
      .sort((a, b) => a.price - b.price)
      .slice(0, cfg.matrixExtraCheapDates ?? 12);        // 격자가 끝없이 길어지지 않게 상한
    for (const c of extras) keepDates.add(c.depart_date);
  }

  // 날짜가 너무 많으면 격자가 읽을 수 없게 길어진다. 싼 날 위주로 잘라낸다.
  const cap = pinned ? Infinity : (cfg.matrixMaxDates ?? 60);
  if (keepDates.size > cap) {
    const minByDate = new Map();
    for (const c of cells) {
      const cur = minByDate.get(c.depart_date);
      if (cur == null || c.price < cur) minByDate.set(c.depart_date, c.price);
    }
    const ranked = [...keepDates].sort((a, b) => (minByDate.get(a) ?? Infinity) - (minByDate.get(b) ?? Infinity));
    const trimmed = new Set(ranked.slice(0, cap));
    if (overallBest) trimmed.add(overallBest.depart_date);
    keepDates.clear();
    for (const d of trimmed) keepDates.add(d);
  }

  const dense = cells.filter((c) => keepDates.has(c.depart_date));
  const use = dense.length ? dense : cells;

  const prices = use.map((c) => c.price).sort((a, b) => a - b);
  const med = median(prices);

  const enriched = use.map((c) => {
    const pct = percentileRank(prices, c.price);
    const listed = c.listedPrice ?? c.price;
    const prevPrice = prev.get(ticketKey(c.origin, c.destination, c.trip_type, c.depart_date, c.return_date)) ?? null;
    const status = c.captured_date === routeAsOf ? 'fresh' : 'stale';
    return {
      departDate: c.depart_date,
      returnDate: c.return_date,
      stayNights: c.stay_nights,
      daysAhead: c.days_ahead,
      price: c.price,
      stops: c.liveStops ?? null,
      outStops: nonstop ? 0 : (c.stops ?? null),
      direct: nonstop ? c.price : (c.direct ?? directOf.get(`${c.depart_date}|${c.stay_nights}`) ?? (directOf.size ? 0 : null)),
      verified: Boolean(c.general),
      checkedAt: c.checkedAt ?? null,
      listedPrice: listed,
      capturedDate: c.captured_date,
      status,                                   // 'fresh' = 가장 최근 수집에서 받음, 'stale' = 그 전에 받은 값
      prevPrice,                                // 바로 앞 수집의 저장값
      changed: status === 'fresh' && prevPrice ? listed - prevPrice : null,
      season: seasonOf(c.origin, c.destination, c.depart_date),
      percentile: Number((pct * 100).toFixed(0)),
      vsMedianPct: med ? Number((((c.price - med) / med) * 100).toFixed(1)) : null,
    };
  }).sort((a, b) => a.departDate.localeCompare(b.departDate) || a.stayNights - b.stayNights);

  // 표와 같은 기준 — 확인한 일반가가 있으면 그중에서 고른다.
  const known = enriched.filter((c) => c.verified);
  const best = (known.length ? known : enriched).reduce((b, c) => (!b || c.price < b.price ? c : b), null);

  // 체류 박수별 / 출발일별로 접어본 요약 — "며칠이 유리한가", "언제가 유리한가"
  const foldBy = (keyFn) => {
    const m = new Map();
    for (const c of enriched) {
      const k = keyFn(c);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(c.price);
    }
    return [...m.entries()].map(([k, v]) => ({
      key: k, min: Math.min(...v), median: median([...v].sort((a, b) => a - b)), n: v.length,
    })).sort((a, b) => a.min - b.min);
  };

  return {
    origin: org,
    destination,
    tripType,
    name: airport(destination).ko,
    country: airport(destination).country,
    km: distanceFromOrigin(destination, org),
    currency: cfg.currency,
    asOf: enriched.length ? enriched.map((c) => c.capturedDate).sort().at(-1) : null,
    routeAsOf,
    scannedAt: scanTimes(nonstop).get(`${org}|${destination}|${tripType}`) ?? null,
    departDates: [...new Set(enriched.map((c) => c.departDate))].sort(),
    stays: [...new Set(enriched.map((c) => c.stayNights))].sort((a, b) => a - b),
    cells: enriched,
    nonstop,
    min: prices[0] ?? null,
    max: prices[prices.length - 1] ?? null,
    median: med,
    best,
    byStay: foldBy((c) => c.stayNights),
    byDepart: foldBy((c) => c.departDate),
  };
}
