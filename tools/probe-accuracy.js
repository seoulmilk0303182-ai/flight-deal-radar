// minPricesByDate 값이 실제 네이버 검색 결과와 얼마나 다른지 잰다.
//   node tools/probe-accuracy.js KIX 30 3
import { chromium } from 'playwright';

const MIN_Q = `query minPricesByDate($departureLocationCode: String, $departureLocationType: String, $arrivalLocationCode: String, $arrivalLocationType: String, $departureDate: String, $groupByDepartureDate: Boolean, $tripType: String) {
  minPricesByDate(departureLocationCode: $departureLocationCode, departureLocationType: $departureLocationType, arrivalLocationCode: $arrivalLocationCode, arrivalLocationType: $arrivalLocationType, departureDate: $departureDate, groupByDepartureDate: $groupByDepartureDate, tripType: $tripType) { departureDate returnDate minPrice }
}`;

const compact = (d) => d.replace(/-/g, '');
const addDays = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
const money = (v) => (v == null ? '—' : v.toLocaleString('ko-KR') + '원');

const cases = [
  { dest: 'KIX', offset: 30, nights: 3 },
  { dest: 'FUK', offset: 45, nights: 4 },
  { dest: 'DAD', offset: 60, nights: 5 },
];

const browser = await chromium.launch({ headless: false, channel: 'chrome' });
const ctx = await browser.newContext({ locale: 'ko-KR', timezoneId: 'Asia/Seoul', viewport: { width: 1440, height: 950 } });
await ctx.route(/veta\.naver\.com|tivan\.naver\.com|siape\./, (r) => r.abort());
const page = await ctx.newPage();
await page.goto('https://flight.naver.com/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);

for (const c of cases) {
  const dep = addDays(c.offset);
  const ret = addDays(c.offset + c.nights);

  // 1) 우리가 쓰는 값
  const cached = await page.evaluate(async ({ MIN_Q, dep, dest }) => {
    const res = await fetch('https://flight-api.naver.com/graphql', {
      method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include',
      body: JSON.stringify({
        operationName: 'minPricesByDate',
        variables: {
          departureLocationCode: 'ICN', departureLocationType: 'airport',
          arrivalLocationCode: dest, arrivalLocationType: 'airport',
          departureDate: dep, groupByDepartureDate: false, tripType: 'RT',
        },
        query: MIN_Q,
      }),
    });
    const j = await res.json();
    return j?.data?.minPricesByDate ?? [];
  }, { MIN_Q, dep: compact(dep), dest: c.dest });

  const hit = cached.find((r) => r.returnDate === compact(ret));

  // 2) 실제 검색 결과 페이지
  const url = `https://flight.naver.com/flights/international/ICN-${c.dest}-${compact(dep)}/${c.dest}-ICN-${compact(ret)}?adult=1&fareType=Y`;
  // 화면에 실제로 표시되는 가격을 읽는다. 사용자가 보는 값이 곧 정답이다.
  const p2 = await ctx.newPage();
  await p2.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  let live = null;
  for (let i = 0; i < 60 && live == null; i++) {
    await p2.waitForTimeout(1500);
    live = await p2.evaluate(() => {
      // 결과 목록이 그려지기 전에는 배너·광고 숫자만 있으므로 항공권 카드 안에서만 찾는다.
      const scope = document.querySelector('[class*="result"], [class*="Result"], main') ?? document.body;
      const nums = [...scope.innerText.matchAll(/([0-9]{2,3}(?:,[0-9]{3})+)\s*원/g)]
        .map((m) => Number(m[1].replace(/,/g, '')))
        .filter((v) => v >= 50_000 && v <= 20_000_000);
      return nums.length >= 3 ? Math.min(...nums) : null;
    });
  }
  await p2.close().catch(() => {});

  const diff = (hit?.minPrice != null && live != null)
    ? ((live - hit.minPrice) / hit.minPrice) * 100 : null;
  console.log(
    `${c.dest} ${dep}~${ret} (${c.nights}박)\n` +
    `   minPricesByDate : ${money(hit?.minPrice)}\n` +
    `   화면 표시 최저가  : ${money(live)}\n` +
    `   차이            : ${diff == null ? '—' : `${diff > 0 ? '+' : ''}${diff.toFixed(1)}%`}\n`,
  );
}

await browser.close();
