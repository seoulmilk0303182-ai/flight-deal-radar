// 호출 수를 줄일 수 있는지 확인한다: 날짜를 비우고 tripDays 만 주면 1년치가 한 번에 오는가?
//   node tools/probe-tripdays.js            (호출 약 12회)
// 브라우저는 자동화 표시를 숨기지 않고 그대로 띄운다.
import { chromium } from 'playwright';

const QUERY = `query minPricesByDate($departureLocationCode: String, $departureLocationType: String, $arrivalLocationCode: String, $arrivalLocationType: String, $departureDate: String, $groupByDepartureDate: Boolean, $isNonstop: Boolean, $tripDays: [Int!], $tripType: String) {
  minPricesByDate(departureLocationCode: $departureLocationCode, departureLocationType: $departureLocationType, arrivalLocationCode: $arrivalLocationCode, arrivalLocationType: $arrivalLocationType, departureDate: $departureDate, groupByDepartureDate: $groupByDepartureDate, isNonstop: $isNonstop, tripDays: $tripDays, tripType: $tripType) { departureDate returnDate minPrice tripType }
}`;
const iso = (c) => `${c.slice(0, 4)}-${c.slice(4, 6)}-${c.slice(6)}`;
const nights = (r) => (r.returnDate ? Math.round((Date.parse(iso(r.returnDate)) - Date.parse(iso(r.departureDate))) / 864e5) : null);
const dep = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10).replace(/-/g, '');

const browser = await chromium.launch({ headless: false, channel: 'chrome' });
const page = await (await browser.newContext({ locale: 'ko-KR', timezoneId: 'Asia/Seoul' })).newPage();
await page.goto('https://flight.naver.com/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
console.log('navigator.webdriver =', await page.evaluate(() => navigator.webdriver));

const call = async (label, org, dst, extra) => {
  const variables = { departureLocationCode: org, departureLocationType: 'airport', arrivalLocationCode: dst, arrivalLocationType: 'airport', tripType: 'RT', ...extra };
  const r = await page.evaluate(async ({ QUERY, variables }) => {
    const t0 = performance.now();
    try {
      const res = await fetch('https://flight-api.naver.com/graphql', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include', body: JSON.stringify({ operationName: 'minPricesByDate', variables, query: QUERY }) });
      const j = await res.json();
      return { status: res.status, ms: Math.round(performance.now() - t0), err: j?.errors?.[0]?.message, rows: j?.data?.minPricesByDate ?? [] };
    } catch (e) { return { err: String(e), rows: [] }; }
  }, { QUERY, variables });
  const dates = [...new Set(r.rows.map((x) => x.departureDate))].sort();
  const by = {}; for (const x of r.rows) { const n = nights(x); by[n] = (by[n] ?? 0) + 1; }
  const min = r.rows.reduce((b, x) => (!b || x.minPrice < b.minPrice ? x : b), null);
  console.log(`${label.padEnd(34)} ${r.status} ${r.ms}ms ${String(r.rows.length).padStart(5)}행 · 출발일 ${dates.length} (${dates[0] ?? '-'}~${dates.at(-1) ?? '-'}) · 체류 ${JSON.stringify(by).slice(0, 170)} · 최저 ${min ? `${min.minPrice} ${min.departureDate}/${min.returnDate}` : '-'} ${r.err ?? ''}`);
  await page.waitForTimeout(700);
  return r.rows;
};

await call('버림(예열)', 'ICN', 'FUK', { groupByDepartureDate: true });
const G = { groupByDepartureDate: false };
// tripDays 는 [최소일수, 최대일수] 범위로 읽히는가 (일수 = 박 + 1)
const exact = await call('FUK [4,4]', 'ICN', 'FUK', { ...G, tripDays: [4, 4] });
await call('FUK [3,5]', 'ICN', 'FUK', { ...G, tripDays: [3, 5] });
const wide = {};
for (const [o, d] of [['ICN', 'FUK'], ['ICN', 'CDG'], ['ICN', 'YNT'], ['ICN', 'TAS'], ['GMP', 'CJU']]) {
  wide[d] = await call(`${o}-${d} [3,15]`, o, d, { ...G, tripDays: [3, 15] });
}
const exactCju = await call('GMP-CJU [4,4]', 'GMP', 'CJU', { ...G, tripDays: [4, 4] });

// 교차검증: 범위로 받은 값 = 출발일을 지정해 받은 값인가
const key = (r) => `${r.departureDate}/${r.returnDate}`;
const check = (name, ranged, dated, lo, hi) => {
  const m = new Map(ranged.map((r) => [key(r), r.minPrice]));
  const want = dated.filter((r) => nights(r) >= lo && nights(r) <= hi);
  const same = want.filter((r) => m.get(key(r)) === r.minPrice).length;
  const missing = want.filter((r) => !m.has(key(r))).length;
  console.log(`교차검증 ${name}: 일치 ${same}/${want.length} · 누락 ${missing}`);
};
for (const d of ['YNT', 'CDG']) {
  const last = wide[d].map((r) => r.departureDate).sort().at(-1);
  const at = wide[d].length >= 365 ? wide[d].map((r) => r.departureDate).sort()[100] : (dep < last ? dep : last);
  check(`${d} ${at} 2~14박`, wide[d], await call(`${d} 출발일 ${at}`, 'ICN', d, { ...G, departureDate: at }), 2, 14);
}
check(`FUK ${dep} 3박`, exact, await call(`FUK 출발일 ${dep}`, 'ICN', 'FUK', { ...G, departureDate: dep }), 3, 3);
check(`CJU ${dep} 3박`, exactCju, await call(`CJU 출발일 ${dep}`, 'GMP', 'CJU', { ...G, departureDate: dep }), 3, 3);
await browser.close();
