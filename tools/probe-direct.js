// 브라우저 없이 Node 의 fetch 만으로 GraphQL 을 직접 호출할 수 있는지 검증한다.
// 확인할 것: (1) 호스트, (2) 필요한 헤더, (3) 한 번도 검색한 적 없는 조합도 응답하는지.
const QUERY = `query GET_PRICE_GRAPH($searchKey: String!, $includeEventFare: Boolean!, $nonstop: Boolean!, $period: Int!, $departureLocationType: LocationType, $arrivalLocationType: LocationType) {
  priceGraph(searchKey: $searchKey, includeEventFare: $includeEventFare, nonstop: $nonstop, period: $period, departureLocationType: $departureLocationType, arrivalLocationType: $arrivalLocationType) {
    averageLowestFare
    fares { lowestFare searchDate }
  }
}`;

const compact = (d) => d.replace(/-/g, '');
const addDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const key = (dst, dep, ret) => `Y${compact(dep)}ICN${dst}${compact(ret)}${dst}ICN`;

async function call({ host, searchKey, period = 365, headers = {} }) {
  const t0 = Date.now();
  try {
    const res = await fetch(`https://${host}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({
        operationName: 'GET_PRICE_GRAPH',
        variables: {
          searchKey, includeEventFare: true, nonstop: false, period,
          departureLocationType: 'airport', arrivalLocationType: 'airport',
        },
        query: QUERY,
      }),
    });
    const text = await res.text();
    let j = null;
    try { j = JSON.parse(text); } catch { /* HTML 차단 페이지일 수 있다 */ }
    const f = j?.data?.priceGraph?.fares;
    return {
      status: res.status,
      ms: Date.now() - t0,
      n: f?.length ?? null,
      first: f?.[0]?.searchDate ?? null,
      last: f?.[f.length - 1] ? `${f[f.length - 1].searchDate}:${f[f.length - 1].lowestFare}` : null,
      err: j?.errors?.[0]?.message ?? (j ? null : text.slice(0, 120)),
    };
  } catch (e) {
    return { status: 'EXCEPTION', ms: Date.now() - t0, err: e.message };
  }
}

const REFERER = 'https://flight.naver.com/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';

const cached = key('FUK', addDays(30), addDays(34));       // 앞서 브라우저로 검색해 본 조합
const fresh1 = key('DAD', addDays(52), addDays(57));       // 한 번도 검색한 적 없는 조합
const fresh2 = key('BCN', addDays(88), addDays(97));

console.log('=== 1) 호스트 비교 (헤더 없음) ===');
for (const host of ['flight-api.naver.com', 'airline-api.naver.com']) {
  console.log(host.padEnd(24), JSON.stringify(await call({ host, searchKey: cached })));
}

console.log('\n=== 2) 헤더 조합 (flight-api) ===');
const variants = {
  '헤더없음': {},
  'UA만': { 'user-agent': UA },
  'referer만': { referer: REFERER },
  'UA+referer': { 'user-agent': UA, referer: REFERER },
  'UA+referer+origin': { 'user-agent': UA, referer: REFERER, origin: 'https://flight.naver.com' },
};
for (const [name, headers] of Object.entries(variants)) {
  console.log(name.padEnd(20), JSON.stringify(await call({ host: 'flight-api.naver.com', searchKey: cached, headers })));
}

console.log('\n=== 3) 검색한 적 없는 조합도 되는가 ===');
const h = { 'user-agent': UA, referer: REFERER, origin: 'https://flight.naver.com' };
for (const [label, k] of [['FUK(기검색)', cached], ['DAD(신규)', fresh1], ['BCN(신규)', fresh2]]) {
  console.log(label.padEnd(14), JSON.stringify(await call({ host: 'flight-api.naver.com', searchKey: k, headers: h })));
}

console.log('\n=== 4) 연속 호출 20회 (차단/스로틀 확인) ===');
let ok = 0; let fail = 0;
const t0 = Date.now();
for (let i = 0; i < 20; i++) {
  const r = await call({ host: 'flight-api.naver.com', searchKey: key('BKK', addDays(20 + i), addDays(24 + i)), headers: h });
  if (r.n) ok++; else { fail++; console.log(`  ${i}: ${JSON.stringify(r)}`); }
}
console.log(`성공 ${ok} / 실패 ${fail} · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
