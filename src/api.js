// 화면이 묻는 것에 답한다. PC 서버(server.js)와 웹사이트(public/engine.js)가 같은 답을 내도록 한 곳에 둔다.
import {
  computeDeals, sortRows, routeMatrix, ticketHistory, stayLengthRanking, availableStayNights,
  availableDepartDates, regionCounts, destinationCalendar, currentConfig, SORT_KEYS,
} from './deals.js';
import { REGIONS } from './airports.js';

export class BadRequest extends Error {}

/**
 * @param {string} path '/api/deals' 처럼 앞부분까지
 * @param {URLSearchParams} q
 * @returns {object|null} 모르는 주소면 null
 */
export function answer(path, q) {
  const str = (k) => q.get(k) || null;
  const num = (k) => Number(q.get(k)) || null;
  const stays = { stayMin: num('stayMin'), stayMax: num('stayMax') };
  const dates = { departDate: str('departDate'), departFrom: str('departFrom'), departTo: str('departTo') };
  const origin = str('origin')?.toUpperCase() ?? null;
  const nonstop = q.get('nonstop') === '1';            // 직항만
  const [, , kind, code, trip] = path.split('/');
  const dest = code?.toUpperCase();
  const tt = (trip ?? 'RT').toUpperCase();

  if (path === '/api/deals') {
    const regions = (q.get('regions') || '').split(',').map((x) => x.trim()).filter(Boolean);
    const sort = q.get('sort') ?? 'adviceRank';
    const order = q.get('order') ?? 'asc';
    const tripType = str('tripType');
    const filter = { tripType, stayNights: num('stayNights'), ...stays, ...dates, maxDaysAhead: num('maxDaysAhead'), nonstop };
    // 권역/국가는 computeDeals 안에서 거른다. 밖에서 거르면 순위가 전체 기준으로
    // 매겨져, 일본끼리 비교할 때 일본이 전부 "비싸다" 로 나온다.
    const result = computeDeals({ ...filter, region: str('region'), regions: regions.length ? regions : null, country: str('country') });
    const tabs = regionCounts(filter);
    return {
      ...result, rows: sortRows(result.rows, sort, order), sort, order, nonstop,
      sortKeys: SORT_KEYS,
      // 실제로 데이터가 있는 권역만 탭으로 내보낸다
      regions: REGIONS.filter((r) => tabs.counts[r]),
      regionCounts: tabs.counts,
      totalDestinations: tabs.total,
      stayOptions: availableStayNights({ tripType }),
      dateOptions: availableDepartDates({ tripType, minDestinations: 1, limit: 800 }),
    };
  }

  // 체류 박수별로 같은 시기보다 가장 많이 싼 목적지 — "3박이면 어디, 4박이면 어디"
  if (path === '/api/stay-ranking') {
    const tripType = q.get('tripType') || 'RT';
    return { tripType, ...dates, groups: stayLengthRanking({ tripType, topN: num('topN') ?? 5, ...dates }) };
  }

  if (kind === 'calendar' || kind === 'matrix') {
    if (!dest) throw new BadRequest('목적지 코드가 필요합니다');
    // 한 목적지의 출발일별 최저가 달력
    if (kind === 'calendar') return destinationCalendar(dest, tt, { origin, ...stays, nonstop });
    // 한 목적지를 언제·며칠 가는 게 좋은지 격자.
    // 화면에 날짜 조건이 걸려 있으면 격자도 같은 범위만 봐야 표의 최저가와 어긋나지 않는다.
    return routeMatrix(dest, tt, { origin, departFrom: dates.departFrom, departTo: dates.departTo, ...stays, nonstop });
  }

  // 판정의 근거 — 같은 표(출발일·귀국일이 같은)가 지난 기간 얼마였는지
  if (path === '/api/ticket') {
    if (!str('destination') || !str('departDate')) throw new BadRequest('목적지와 출발일이 필요합니다');
    if (nonstop) return { history: [] };                 // 지난 가격 그래프는 경유를 가리지 않은 값이다
    return {
      history: ticketHistory({
        origin: origin ?? currentConfig().origin, destination: str('destination'), tripType: str('tripType') ?? 'RT',
        departDate: str('departDate'), returnDate: str('returnDate'), checkedAt: str('checkedAt'),
      }),
    };
  }
  return null;
}
