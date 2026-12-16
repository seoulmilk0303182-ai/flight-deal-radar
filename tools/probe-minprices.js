// minPricesByDate 의 반환 범위를 정확히 확인한다.
import { chromium } from 'playwright';

const QUERY = `query minPricesByDate($departureLocationCode: String, $departureLocationType: String, $arrivalLocationCode: String, $arrivalLocationType: String, $departureDate: String, $groupByDepartureDate: Boolean, $isNonstop: Boolean, $tripDays: [Int!], $tripType: String) {
  minPricesByDate(
    departureLocationCode: $departureLocationCode
    departureLocationType: $departureLocationType
    arrivalLocationCode: $arrivalLocationCode
    arrivalLocationType: $arrivalLocationType
    departureDate: $departureDate
    groupByDepartureDate: $groupByDepartureDate
    isNonstop: $isNonstop
    tripDays: $tripDays
    tripType: $tripType
  ) { departureDate returnDate minPrice tripType }
}`;

const compact = (d) => d.replace(/-/g, '');
const addDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const toISO = (c) => `${c.slice(0, 4)}-${c.slice(4, 6)}-${c.slice(6)}`;
const nights = (d, r) => (r ? Math.round((Date.parse(toISO(r)) - Date.parse(toISO(d))) / 86400000) : null);

const browser = await chromium.launch({ headless: false, channel: 'chrome' });
const ctx = await browser.newContext({ locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
await ctx.route(/veta\.naver\.com|tivan\.naver\.com|siape\./, (r) => r.abort());
const page = await ctx.newPage();
await page.goto('https://flight.naver.com/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);

const call = (vars) => page.evaluate(async ({ QUERY, vars }) => {
  const t0 = performance.now();
  const res = await fetch('https://flight-api.naver.com/graphql', {
    method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include',
    body: JSON.stringify({ operationName: 'minPricesByDate', variables: vars, query: QUERY }),
  });
  const j = await res.json();
  return { ms: Math.round(performance.now() - t0), err: j?.errors?.[0]?.message ?? null, rows: j?.data?.minPricesByDate ?? null };
}, { QUERY, vars });

const BASE = {
  departureLocationCode: 'ICN', departureLocationType: 'airport',
  arrivalLocationCode: 'FUK', arrivalLocationType: 'airport', tripType: 'RT',
};
const dep = compact(addDays(30));

console.log('=== 출발일 고정 · group=false : 어떤 체류일수가 오나 ===');
const a = await call({ ...BASE, departureDate: dep, groupByDepartureDate: false });
if (a.rows) {
  const list = a.rows.map((x) => ({ n: nights(x.departureDate, x.returnDate), p: x.minPrice }))
    .sort((x, y) => x.n - y.n);
  console.log(`${a.rows.length}행 ${a.ms}ms · 체류: ${list.map((x) => x.n).join(',')}박`);
  console.log('가격:', list.map((x) => `${x.n}박 ${(x.p / 10000).toFixed(1)}만`).join(' · '));
}

console.log('\n=== tripDays 의미 확인 (여행 "일수" 인가 "박" 인가) ===');
for (const td of [[3], [4], [8], [2, 3, 4]]) {
  const r = await call({ ...BASE, departureDate: dep, groupByDepartureDate: false, tripDays: td });
  if (!r.rows) { console.log(`tripDays=${JSON.stringify(td)} → 오류 ${r.err}`); continue; }
  const ns = [...new Set(r.rows.map((x) => nights(x.departureDate, x.returnDate)))].sort((x, y) => x - y);
  console.log(`tripDays=${JSON.stringify(td).padEnd(12)} → ${String(r.rows.length).padStart(3)}행 · 체류 ${ns.join(',')}박`);
}

console.log('\n=== 날짜 미지정 · group=true : 1년치 출발일 달력 ===');
const c = await call({ ...BASE, groupByDepartureDate: true });
if (c.rows) {
  const sorted = [...c.rows].sort((x, y) => x.departureDate.localeCompare(y.departureDate));
  console.log(`${c.rows.length}행 ${c.ms}ms · ${toISO(sorted[0].departureDate)} ~ ${toISO(sorted.at(-1).departureDate)}`);
  const cheap = [...c.rows].sort((x, y) => x.minPrice - y.minPrice).slice(0, 8);
  console.log('최저가 출발일:', cheap.map((x) => `${toISO(x.departureDate).slice(5)}(${nights(x.departureDate, x.returnDate)}박) ${(x.minPrice / 10000).toFixed(1)}만`).join(' · '));
}

console.log('\n=== 날짜 미지정 · group=true · tripDays 고정 : 출발일 × 특정 체류 ===');
for (const td of [[3], [8]]) {
  const r = await call({ ...BASE, groupByDepartureDate: true, tripDays: td });
  if (!r.rows) { console.log(`tripDays=${JSON.stringify(td)} → 오류 ${r.err}`); continue; }
  const ns = [...new Set(r.rows.map((x) => nights(x.departureDate, x.returnDate)))].sort((x, y) => x - y);
  console.log(`tripDays=${JSON.stringify(td)} → ${r.rows.length}행 · 체류 ${ns.slice(0, 6).join(',')}${ns.length > 6 ? '…' : ''}박 · ${r.ms}ms`);
}

console.log('\n=== 편도 ===');
const ow = await call({ ...BASE, tripType: 'OW', groupByDepartureDate: true });
console.log(ow.rows ? `${ow.rows.length}행 ${ow.ms}ms · returnDate=${JSON.stringify(ow.rows[0]?.returnDate)} · 샘플 ${(ow.rows[0]?.minPrice / 10000).toFixed(1)}만` : `오류 ${ow.err}`);

await browser.close();
