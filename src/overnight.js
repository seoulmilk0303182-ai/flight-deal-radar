// 1박 2일 — 값만 보면 안 되는 일정.
//
// 네이버의 1박 최저가에는 "밤에 도착해 다음날 아침에 돌아오는" 표가 섞여 있다. 방콕 1박 최저가는
// 현지에 4시간 머무는 표였다. 그래서 두 번 거른다.
//   1) 노선: 편도 비행이 길면 아예 모으지 않는다 (거리로 어림한다)
//   2) 항공편: 실제 검색에서 나온 도착·출발 시각으로, 다음날 안에 한국에 돌아오고
//      현지에 minGroundHours 시간 이상 머무는 조합만 남긴다
import { distanceFromOrigin } from './airports.js';

const DEFAULTS = { maxFlightHours: 4.5, minGroundHours: 18 };
const rules = (cfg) => ({ ...DEFAULTS, ...cfg.overnight });

/** 편도 비행시간 어림 — 시속 800km + 이착륙 30분. 후쿠오카 1.2 / 타이베이 2.4 / 방콕 5.1시간 */
export const flightHours = (km) => km / 800 + 0.5;

export function overnightRoute(cfg, { origin, destination }) {
  const km = distanceFromOrigin(destination, origin);
  return km != null && flightHours(km) <= rules(cfg).maxFlightHours;
}

/** 이 노선에서 모을 체류 범위 [최소, 최대] 박 */
export function stayRange(cfg, route) {
  const stays = cfg.stayNights?.length ? cfg.stayNights : [2, 14];
  const lo = Math.min(...stays);
  return [lo === 1 && !overnightRoute(cfg, route) ? 2 : lo, Math.max(...stays)];
}

const ms = (s) => Date.UTC(+s.slice(0, 4), s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12));

/**
 * 1박으로 다녀올 수 있는 조합 중 제일 싼 것.
 * 현지 도착과 현지 출발은 같은 시간대라 그대로 빼면 머무는 시간이다.
 * @param {Array<{fare:number, out:string[], back:string[], flights:string[]}>} pairs
 *        out·back = [출발, 도착] 'YYYYMMDDHHmm' (각 공항 현지 시각)
 */
export function bestOvernight(pairs, returnDate, cfg) {
  const day = returnDate.replace(/-/g, '');
  let best = null;
  for (const p of pairs) {
    const ground = (ms(p.back[0]) - ms(p.out[1])) / 3_600_000;
    if (ground < rules(cfg).minGroundHours || p.back[1].slice(0, 8) > day) continue;
    if (!best || p.fare < best.fare) best = { ...p, ground: Number(ground.toFixed(1)) };
  }
  return best;
}
