// 페이지 안에서 요청을 병렬로 날렸을 때 속도와 실패율을 잰다.
// 차단을 피하면서 얼마나 빨라지는지 확인하는 것이 목적.
import { chromium } from 'playwright';

const QUERY = `query minPricesByDate($departureLocationCode: String, $departureLocationType: String, $arrivalLocationCode: String, $arrivalLocationType: String, $departureDate: String, $groupByDepartureDate: Boolean, $tripType: String) {
  minPricesByDate(departureLocationCode: $departureLocationCode, departureLocationType: $departureLocationType, arrivalLocationCode: $arrivalLocationCode, arrivalLocationType: $arrivalLocationType, departureDate: $departureDate, groupByDepartureDate: $groupByDepartureDate, tripType: $tripType) { departureDate returnDate minPrice }
}`;

const compact = (d) => d.replace(/-/g, '');
const addDays = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });

const DESTS = ['NRT', 'KIX', 'FUK', 'CTS', 'OKA', 'TPE', 'HKG', 'BKK', 'DAD', 'SGN', 'CEB', 'SIN', 'KUL', 'DPS', 'MNL', 'HAN'];

const browser = await chromium.launch({ headless: false, channel: 'chrome' });
const ctx = await browser.newContext({ locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
await ctx.route(/veta\.naver\.com|tivan\.naver\.com|siape\./, (r) => r.abort());
const page = await ctx.newPage();
await page.goto('https://flight.naver.com/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);

/** 한 번의 evaluate 안에서 vars 목록을 동시에 요청 */
const batch = (varsList) => page.evaluate(async ({ QUERY, varsList }) => {
  const one = async (variables) => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 15000);
    try {
      const res = await fetch('https://flight-api.naver.com/graphql', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        credentials: 'include', signal: ac.signal,
        body: JSON.stringify({ operationName: 'minPricesByDate', variables, query: QUERY }),
      });
      if (!res.ok) return { error: `HTTP ${res.status}` };
      const j = await res.json();
      if (j?.errors?.length) return { error: j.errors[0].message };
      return { rows: (j?.data?.minPricesByDate ?? []).length };
    } catch (e) {
      return { error: e?.name === 'AbortError' ? 'timeout' : String(e?.message ?? e) };
    } finally { clearTimeout(t); }
  };
  return Promise.all(varsList.map(one));
}, { QUERY, varsList });

const mk = (dest, off) => ({
  departureLocationCode: 'ICN', departureLocationType: 'airport',
  arrivalLocationCode: dest, arrivalLocationType: 'airport',
  departureDate: compact(addDays(off)), groupByDepartureDate: false, tripType: 'RT',
});

for (const size of [1, 3, 5, 8]) {
  const jobs = [];
  for (let i = 0; i < 32; i++) jobs.push(mk(DESTS[i % DESTS.length], 20 + (i % 7) * 5 + size));

  const t0 = Date.now();
  let ok = 0; let fail = 0; let rows = 0;
  const errs = new Map();
  for (let i = 0; i < jobs.length; i += size) {
    const out = await batch(jobs.slice(i, i + size));
    for (const r of out) {
      if (r.error) { fail++; errs.set(r.error, (errs.get(r.error) ?? 0) + 1); }
      else { ok++; rows += r.rows; }
    }
    await new Promise((r) => setTimeout(r, 300));   // 배치 사이 최소 간격
  }
  const ms = Date.now() - t0;
  console.log(
    `동시 ${String(size).padStart(2)}건 → 성공 ${ok}/32 · ${rows}행 · ${(ms / 1000).toFixed(1)}s ` +
    `(${Math.round(ms / 32)}ms/호출)${errs.size ? ' · ' + [...errs].map(([k, v]) => `${k}×${v}`).join(', ') : ''}`,
  );
}

await browser.close();
