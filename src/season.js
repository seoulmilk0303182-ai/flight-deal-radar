// 성수기 / 비수기 — 달력에서 정하지 않고 실제 가격에서 읽는다.
//
// "7월 말은 성수기" 처럼 정해두면 권역마다 다른 사정을 놓친다 (대양주는 1월 말, 일본은 추석이 제일 비싸다).
// 그래서 출발일마다 "그 권역 노선들이 자기 평소값의 몇 배인지" 를 구하고, 비싼 순으로 세워
//   위 25% = 성수기 · 아래 25% = 비수기 · 나머지 = 평시
// 로 나눈다. 판정에 쓰는 사분위와 같은 잣대다.
import { airport } from './airports.js';

const DAY = 86_400_000;
const HORIZON = 330;        // 이보다 먼 출발일은 풀린 좌석이 적어 값이 튄다
const MIN_DATES = 200;      // 1년치 달력이 거의 다 찬 노선만 쓴다
const MIN_ROUTES = 3;       // 권역에 노선이 이보다 적으면 그 노선 자신의 값으로 정한다

const mid = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[s.length >> 1] : (s[(s.length >> 1) - 1] + s[s.length >> 1]) / 2;
};

/** 날짜별 지수를 앞뒤 3일과 함께 중앙값으로 눌러 요일 차이를 지우고, 사분위로 나눈다. */
function label(index) {
  const smooth = new Map();
  for (const date of index.keys()) {
    const near = [];
    for (let k = -3; k <= 3; k++) {
      const v = index.get(new Date(Date.parse(date) + k * DAY).toISOString().slice(0, 10));
      if (v != null) near.push(v);
    }
    smooth.set(date, mid(near));
  }
  const sorted = [...smooth.values()].sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.25)];
  const high = sorted[Math.floor(sorted.length * 0.75)];
  const out = new Map();
  // 대부분의 날이 같은 값이면 두 경계가 겹친다. 그때는 경계를 벗어난 날만 성수기·비수기다.
  const flat = low === high;
  for (const [date, v] of smooth) {
    out.set(date, v > high || (!flat && v === high) ? '성수기' : v < low || (!flat && v === low) ? '비수기' : '평시');
  }
  return out;
}

/**
 * @param {Array} cells currentCells 의 조합들
 * @returns {(origin:string, destination:string, date:string) => '성수기'|'평시'|'비수기'|null}
 */
export function seasonsFrom(cells) {
  const routes = new Map();
  for (const c of cells) {
    if (c.days_ahead < 0 || c.days_ahead > HORIZON) continue;
    const key = `${c.origin}|${c.destination}|${c.trip_type}`;
    let byDate = routes.get(key);
    if (!byDate) routes.set(key, byDate = new Map());
    const cur = byDate.get(c.depart_date);
    if (cur == null || c.price < cur) byDate.set(c.depart_date, c.price);
  }

  const regions = new Map();
  const own = new Map();
  for (const [key, byDate] of routes) {
    if (byDate.size < MIN_DATES) continue;
    const usual = mid(byDate.values());
    const index = new Map([...byDate].map(([d, p]) => [d, p / usual]));
    own.set(key.slice(0, key.lastIndexOf('|')), index);
    const { region } = airport(key.split('|')[1]);
    if (!regions.has(region)) regions.set(region, []);
    regions.get(region).push(index);
  }

  const byRegion = new Map();
  for (const [region, list] of regions) {
    if (list.length < MIN_ROUTES) continue;
    const pooled = new Map();
    for (const index of list) for (const [d, v] of index) (pooled.get(d) ?? pooled.set(d, []).get(d)).push(v);
    byRegion.set(region, label(new Map([...pooled].map(([d, xs]) => [d, mid(xs)]))));
  }
  const byRoute = new Map();
  return (origin, destination, date) => {
    const shared = byRegion.get(airport(destination).region);
    if (shared) return shared.get(date) ?? null;
    const key = `${origin}|${destination}`;
    if (!byRoute.has(key)) byRoute.set(key, own.has(key) ? label(own.get(key)) : new Map());
    return byRoute.get(key).get(date) ?? null;
  };
}
