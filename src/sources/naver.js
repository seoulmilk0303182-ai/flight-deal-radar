// 네이버항공권 수집 어댑터.
//
// 방식: 실제 Chrome 안에서 GraphQL 을 호출한다. 어디서 부를지(page)는 쓰는 쪽이 정한다.
//   - PC 프로그램 : naver-chrome.js 가 Chrome 을 띄워 flight.naver.com 페이지 안에서
//   - 수집 도구   : 크롬 확장(extension/)이 자기 안에서. 창을 띄울 필요가 없다
//
// 왜 이렇게 하나:
//   - Node 에서 바로 호출하면 503 이다. 크롬 UA 문자열을 흉내내야만 200 이 오는데,
//     그건 클라이언트 사칭이라 하지 않는다. 실제 크롬이 보내는 진짜 UA 로 요청한다.
//   - headless 는 차단된다. 그래서 창이 뜬다.
//   - 스텔스 플러그인, 프록시 로테이션, UA 순환은 쓰지 않는다.
//
// 쓰는 쿼리 두 개:
//   minPricesByDate — 주력. 호출 한 번이
//       · 출발일 생략 + tripDays=[최소,최대] → 그 체류 범위의 모든 출발일 × 귀국일.
//         출발일 순으로 최대 365행. 격자를 채우는 데는 이게 제일 싸다 (tools/probe-tripdays.js)
//       · 출발일 생략 + group=true  → 1년치(약 330일) 출발일별 최저가
//       · 출발일 고정 + group=false → 그 출발일의 모든 귀국일
//     전부 40~100ms. 조합을 하나씩 캐묻지 않아도 되는 게 핵심이다.
//   GET_PRICE_GRAPH — 한 표의 지난 가격. includeEventFare=false 면 카드 할인가를 뺀 일반가다.
//
// 그리고 searchFlights — 링크를 눌렀을 때 도는 실제 검색. minPricesByDate 는 카드 할인가가 섞인
// 저장값이라 클릭한 화면과 다르다 (16개 노선에서 -4% ~ +44%). 화면에 내거는 값은 이걸로 확인한다.
// 판매처 20곳의 답을 기다리느라 건당 7~14초지만, 기다리는 시간이라 동시에 여러 건을 할 수 있다.
// 실측: 1건씩 10.5초/건, 5건씩 2.3초/건. 다만 동시 수와 무관하게 50건쯤에서 끊긴다 (HTTP 500).
// 그래서 routescan.js 가 40건 안팎에서 멈추고 쉰다.
import { airport } from '../airports.js';
import { bestOvernight } from '../overnight.js';

const GRAPHQL = 'https://flight-api.naver.com/graphql';

const SEARCH = 'https://flight-api.naver.com/flight';

/** 국제선 검색 요청. 네이버 결과 화면이 보내는 것과 같은 모양이다. */
function internationalSearch(legs, tripType, limit = 1, viaCount = []) {
  return {
    tripType, device: 'pc', seatClass: 'Y', adultCount: 1, childCount: 0, infantCount: 0,
    isNonstop: false, openReturnDays: 0, initialRequest: true,
    itineraries: legs.map(([from, to, date]) => ({
      departureLocationCode: from, arrivalLocationCode: to,
      departureLocationType: 'airport', arrivalLocationType: 'airport', departureDate: compact(date),
    })),
    flightFilter: {
      filter: {
        airlines: [], departureAirports: [], arrivalAirports: [], departureTime: [], fareTypes: [],
        flightDurationSeconds: [], hasCardBenefit: false, isIndividual: false, isLowCarbonEmission: false,
        isSameAirlines: false, isSameDepArrAirport: true, isTravelClub: false, minFare: {}, viaCount,
        selectedItineraries: [],
      },
      limit, skip: 0, sort: { adultMinFare: 1 },
    },
  };
}

/** 국내선은 가는 편·오는 편을 따로 산다. 편도로 하나씩 묻는다. */
function domesticSearch([from, to, date]) {
  return {
    type: 'domestic', device: 'pc', fareType: 'YC', tripType: 'OW', initialRequest: true,
    itineraries: [{ departureAirport: from, arrivalAirport: to, departureDate: compact(date) }],
    person: { adult: 1, child: 0, infant: 0 },
    flightFilter: { filter: { type: 'departure' }, limit: 1000, skip: 0, sort: { minFare: 1 } },
  };
}

/** 구간마다 제일 싼 일반 운임을 더한다. 한 구간이라도 표가 없으면 null */
export function sumOfCheapest(legs) {
  const mins = legs.map((fares) => Math.min(...fares.filter((v) => v > 0)));
  return mins.every(Number.isFinite) ? mins.reduce((a, b) => a + b, 0) : null;
}

/** 국내선 가는 편 × 오는 편. 같은 항공편은 제일 싼 운임 하나만 남긴다. */
export function pairUp(outs, backs) {
  const cheapest = (list) => {
    const m = new Map();
    for (const f of list) if (f.fare > 0 && !(m.get(f.no + f.at[0])?.fare <= f.fare)) m.set(f.no + f.at[0], f);
    return [...m.values()];
  };
  const back = cheapest(backs);
  return cheapest(outs).flatMap((a) => back.map((b) => ({ fare: a.fare + b.fare, out: a.at, back: b.at, flights: [a.no, b.no] })));
}

/** 응답 한 번의 최대 행 수. 이만큼 왔으면 뒤쪽 출발일이 잘렸다고 봐야 한다. */
export const ROW_CAP = 365;

const compact = (d) => (d ? d.replace(/-/g, '') : d);
const spread = (c) => (c ? `${c.slice(0, 4)}-${c.slice(4, 6)}-${c.slice(6)}` : null);
const nightsBetween = (dep, ret) =>
  (ret ? Math.round((Date.parse(spread(ret)) - Date.parse(spread(dep))) / 86_400_000) : null);

const MIN_PRICES_QUERY = `query minPricesByDate($departureLocationCode: String, $departureLocationType: String, $arrivalLocationCode: String, $arrivalLocationType: String, $departureDate: String, $groupByDepartureDate: Boolean, $isNonstop: Boolean, $tripDays: [Int!], $tripType: String) {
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
  ) { departureDate returnDate minPrice tripType stops }
}`;

const PRICE_GRAPH_QUERY = `query GET_PRICE_GRAPH($searchKey: String!, $includeEventFare: Boolean!, $nonstop: Boolean!, $period: Int!, $departureLocationType: LocationType, $arrivalLocationType: LocationType) {
  priceGraph(searchKey: $searchKey, includeEventFare: $includeEventFare, nonstop: $nonstop, period: $period, departureLocationType: $departureLocationType, arrivalLocationType: $arrivalLocationType) {
    averageLowestFare
    fares { lowestFare searchDate }
  }
}`;

/**
 * priceGraph 가 쓰는 searchKey.
 *   왕복: Y20261007ICNFUK20261011FUKICN
 *   편도: Y20261007ICNFUK
 * 형식이 다르면 오류 없이 조용히 엉뚱한 기본값이 돌아온다.
 */
/** minPricesByDate 응답 → 우리 표준 형태 */
function normalizeRows(list) {
  return (list ?? [])
    .filter((r) => Number.isFinite(r.minPrice) && r.minPrice > 0 && r.departureDate)
    .map((r) => ({
      departDate: spread(r.departureDate),
      returnDate: spread(r.returnDate),
      stayNights: nightsBetween(r.departureDate, r.returnDate),
      price: Math.round(r.minPrice),
      // 왕복이면 가는 편의 경유 횟수다(실측: 오는 편이 경유여도 0 으로 온다). 편도면 그대로 정확하다.
      stops: Number.isInteger(r.stops) ? r.stops : null,
    }));
}

export function priceGraphKey({ origin, destination, departDate, returnDate, tripType, seatClass = 'Y' }) {
  let key = `${seatClass}${compact(departDate)}${origin}${destination}`;
  if (tripType === 'RT' && returnDate) key += `${compact(returnDate)}${destination}${origin}`;
  return key;
}

export class NaverFlights {
  constructor({
    delayMs = 500, jitterMs = 400, headless = false, onWarn = null,
    callTimeoutMs = 15_000, retries = 1, historyPeriod = 180, offscreen = false, credentials = 'include',
  } = {}) {
    this.delayMs = delayMs;
    this.jitterMs = jitterMs;
    this.headless = headless;
    // headless 는 네이버가 막으므로 진짜 창을 띄워야 한다. 그런데 로그인할 때 자동으로
    // 켜두면 묶음마다 창이 튀어나와 거슬린다. 그래서 화면 밖으로 밀어 둔다.
    // 창은 실재하고 렌더링도 정상이라, 차단을 피하는 게 아니라 눈에서만 치우는 것이다.
    this.offscreen = offscreen;
    this.onWarn = onWarn;
    this.credentials = credentials;      // 'omit' 이면 네이버 로그인 정보를 함께 보내지 않는다
    this.callTimeoutMs = callTimeoutMs;
    this.retries = retries;
    this.historyPeriod = historyPeriod;
    this.page = null;
    this.lastAt = 0;
    this.calls = 0;
    this.searches = 0;       // 실제 검색 요청 수. 저장값 조회와 한도가 따로다
  }

  /** 여러 검색이 동시에 불러도 창은 하나만 띄운다. */
  open() {
    if (this.page) return this.opening ?? Promise.resolve();
    this.opening ??= this.#start().finally(() => { this.opening = null; });
    return this.opening;
  }

  async #start() {
    this.page = await this.launch().catch(async (e) => { await this.close(); throw e; });   // 반쯤 열린 창을 남기지 않는다
    // 페이지가 막 뜬 직후의 첫 호출은 거의 항상 실패한다. 버리는 호출로 예열한다.
    await this.#post('minPricesByDate', MIN_PRICES_QUERY, {
      departureLocationCode: 'ICN', departureLocationType: 'airport',
      arrivalLocationCode: 'FUK', arrivalLocationType: 'airport',
      tripType: 'RT', groupByDepartureDate: true,
    }).catch(() => {});
  }

  /** @returns {Promise<{evaluate: (fn:Function, arg:any) => Promise<any>}>} 요청을 보낼 자리. 쓰는 쪽이 채운다 */
  async launch() { throw new Error('어디서 부를지 정하지 않았습니다'); }

  async close() { this.page = null; }

  async #throttle() {
    const gap = this.delayMs + Math.random() * this.jitterMs;
    const now = Date.now();
    this.lastAt = Math.max(now, this.lastAt + gap);      // 자리를 먼저 잡아 둬야 동시에 불러도 간격이 지켜진다
    if (this.lastAt > now) await new Promise((r) => setTimeout(r, this.lastAt - now));
  }

  /**
   * 페이지 컨텍스트에서 GraphQL 한 번 호출.
   * 안쪽 fetch 와 바깥 evaluate 양쪽에 타임아웃을 건다. 한쪽만 걸면
   * 응답이 영영 안 오는 요청 하나에 수집 전체가 멈춘다(실제로 그렇게 멈췄다).
   */
  #post(operationName, query, variables) {
    const timeout = this.callTimeoutMs;
    const evaluation = this.page.evaluate(async ({ url, operationName, query, variables, timeout, credentials }) => {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeout);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials,
          signal: ac.signal,
          body: JSON.stringify({ operationName, variables, query }),
        });
        if (!res.ok) return { error: `HTTP ${res.status}` };
        const j = await res.json();
        if (j?.errors?.length) return { error: j.errors[0].message };
        return { data: j?.data ?? null };
      } catch (e) {
        return { error: e?.name === 'AbortError' ? '응답 시간 초과' : String(e?.message ?? e) };
      } finally {
        clearTimeout(timer);
      }
    }, { url: GRAPHQL, operationName, query, variables, timeout, credentials: this.credentials });

    return Promise.race([
      evaluation,
      new Promise((_, rej) => setTimeout(() => rej(new Error('페이지 응답 없음')), timeout + 5000)),
    ]);
  }

  /** 재시도 + 브라우저 복구를 감싼 호출 */
  async #call(operationName, query, variables, label) {
    let lastErr = null;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      await this.open();
      await this.#throttle();
      this.calls++;
      try {
        const out = await this.#post(operationName, query, variables);
        if (!out.error) return out.data;
        lastErr = new Error(out.error);
      } catch (e) {
        lastErr = e;
        this.onWarn?.(`재시도 (${label}): ${e.message}`);
        await this.close();   // 페이지가 죽었으면 새로 띄운다
      }
    }
    throw lastErr ?? new Error('알 수 없는 오류');
  }

  /**
   * 여러 조회를 한 번의 evaluate 안에서 동시에 날린다.
   * 순차 호출은 341ms/건인데 동시 5건이면 77ms/건까지 떨어진다(실측). 실패율은 그대로 0.
   * @param {Array} jobs minPrices 와 같은 인자 객체들
   * @returns {Promise<Array<{rows?:Array, error?:string}>>} jobs 와 같은 순서
   */
  async minPricesBatch(jobs) {
    if (!jobs.length) return [];
    await this.open();
    await this.#throttle();
    this.calls += jobs.length;

    const varsList = jobs.map((j) => ({
      departureLocationCode: j.origin, departureLocationType: 'airport',
      arrivalLocationCode: j.destination, arrivalLocationType: 'airport',
      departureDate: j.departDate ? compact(j.departDate) : undefined,
      groupByDepartureDate: Boolean(j.byDeparture),
      isNonstop: j.nonStop || undefined,
      // 네이버는 이 배열의 앞 두 값을 [최소, 최대] 로 읽는다. 단위는 박이 아니라 일수(박 + 1).
      tripDays: j.nights ? [j.nights[0] + 1, j.nights[1] + 1] : undefined,
      tripType: j.tripType ?? 'RT',
    }));

    const timeout = this.callTimeoutMs;
    const evaluation = this.page.evaluate(async ({ url, query, varsList, timeout, credentials }) => {
      const one = async (variables) => {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), timeout);
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            credentials,
            signal: ac.signal,
            body: JSON.stringify({ operationName: 'minPricesByDate', variables, query }),
          });
          if (!res.ok) return { error: `HTTP ${res.status}` };
          const j = await res.json();
          if (j?.errors?.length) return { error: j.errors[0].message };
          return { rows: j?.data?.minPricesByDate ?? [] };
        } catch (e) {
          return { error: e?.name === 'AbortError' ? '응답 시간 초과' : String(e?.message ?? e) };
        } finally {
          clearTimeout(timer);
        }
      };
      return Promise.all(varsList.map(one));
    }, { url: GRAPHQL, query: MIN_PRICES_QUERY, varsList, timeout, credentials: this.credentials });

    const out = await Promise.race([
      evaluation,
      new Promise((_, rej) => setTimeout(() => rej(new Error('페이지 응답 없음')), timeout + 8000)),
    ]);

    return out.map((r) => (r.error ? { error: r.error } : {
      rows: normalizeRows(r.rows),
      truncated: r.rows.length >= ROW_CAP,
    }));
  }

  /**
   * 최저가 조회.
   *
   * @param {object} o
   * @param {string} [o.departDate]  지정하면 그 출발일의 귀국일들을 전부 받는다.
   *                                 생략하면 1년치 출발일 달력을 받는다.
   * @param {boolean} [o.byDeparture] 출발일별로 접어서 하나씩만 받을지
   * @param {number[]} [o.tripDays]  여행 일수 하한 필터 (박수 + 1)
   * @returns {Promise<Array<{departDate,returnDate,stayNights,price}>>}
   */
  async minPrices({
    origin, destination, tripType = 'RT',
    departDate = null, byDeparture = false, tripDays = null, nonStop = false,
  }) {
    const data = await this.#call('minPricesByDate', MIN_PRICES_QUERY, {
      departureLocationCode: origin, departureLocationType: 'airport',
      arrivalLocationCode: destination, arrivalLocationType: 'airport',
      departureDate: departDate ? compact(departDate) : undefined,
      groupByDepartureDate: byDeparture,
      isNonstop: nonStop || undefined,
      tripDays: tripDays ?? undefined,
      tripType,
    }, `${destination} ${departDate ?? '달력'}`);

    return normalizeRows(data?.minPricesByDate);
  }

  /**
   * 특정 조합 하나의 현재 최저가.
   * minPricesByDate 가 내주지 않는 체류일수(11·13박 등)를 메울 때 쓴다.
   * 가격 그래프의 마지막 유효 관측치를 현재가로 본다.
   */
  async spotPrice(job) {
    const data = await this.#call('GET_PRICE_GRAPH', PRICE_GRAPH_QUERY, {
      searchKey: priceGraphKey(job),
      includeEventFare: true,
      nonstop: Boolean(job.nonStop),
      period: 30,
      departureLocationType: 'airport',
      arrivalLocationType: 'airport',
    }, `${job.destination} ${job.departDate}/${job.stayNights}박`);

    const fares = (data?.priceGraph?.fares ?? [])
      .filter((f) => Number.isFinite(f.lowestFare) && f.lowestFare > 0 && f.searchDate)
      .sort((a, b) => String(a.searchDate).localeCompare(String(b.searchDate)));
    const last = fares.at(-1);
    return last ? { price: Math.round(last.lowestFare), observedOn: String(last.searchDate).slice(0, 10) } : null;
  }

  /** 가격 그래프를 한 번의 브라우저 왕복에서 동시에 여러 건. 순서는 jobs 와 같다. */
  async #graphBatch(jobs, period, includeEventFare) {
    if (!jobs.length) return [];
    await this.open();
    await this.#throttle();
    this.calls += jobs.length;

    const varsList = jobs.map((j) => ({
      searchKey: priceGraphKey(j),
      includeEventFare,
      nonstop: Boolean(j.nonStop),
      period,
      departureLocationType: 'airport',
      arrivalLocationType: 'airport',
    }));

    const timeout = this.callTimeoutMs;
    const evaluation = this.page.evaluate(async ({ url, query, varsList, timeout, credentials }) => {
      const one = async (variables) => {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), timeout);
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            credentials,
            signal: ac.signal,
            body: JSON.stringify({ operationName: 'GET_PRICE_GRAPH', variables, query }),
          });
          if (!res.ok) return { error: `HTTP ${res.status}` };
          const j = await res.json();
          if (j?.errors?.length) return { error: j.errors[0].message };
          return { fares: j?.data?.priceGraph?.fares ?? [] };
        } catch (e) {
          return { error: e?.name === 'AbortError' ? '응답 시간 초과' : String(e?.message ?? e) };
        } finally {
          clearTimeout(timer);
        }
      };
      return Promise.all(varsList.map(one));
    }, { url: GRAPHQL, query: PRICE_GRAPH_QUERY, varsList, timeout, credentials: this.credentials });

    const out = await Promise.race([
      evaluation,
      new Promise((_, rej) => setTimeout(() => rej(new Error('페이지 응답 없음')), timeout + 8000)),
    ]);

    return out.map((r) => (r.error ? { error: r.error } : {
      history: (r.fares ?? [])
        .filter((f) => Number.isFinite(f.lowestFare) && f.lowestFare > 0 && f.searchDate)
        .map((f) => ({ date: String(f.searchDate).slice(0, 10), price: Math.round(f.lowestFare) }))
        .sort((a, b) => a.date.localeCompare(b.date)),
    }));
  }

  /** 같은 표의 지난 일반가를 여러 건 동시에. @returns {Promise<Array<{history?:Array, error?:string}>>} */
  historyBatch(jobs, period = this.historyPeriod) {
    return this.#graphBatch(jobs, period, false);
  }

  /**
   * 실제 검색으로 일반가(모든 결제수단) 최저가를 확인한다.
   *
   * 1박이면 항공편 시각까지 보고, 다녀올 수 있는 조합 중 제일 싼 값을 고른다.
   * @param {object} [cfg] 1박 기준(overnight)이 든 설정
   * @returns {Promise<{general:number|null, lowest:number|null, trip:object|null}>}
   *   general 이 null 이면 파는 곳이 없거나 다녀올 수 없는 일정. lowest 는 시각을 따지지 않은 최저가
   */
  async liveGeneral({ origin, destination, departDate, returnDate, tripType = 'RT' }, cfg = {}) {
    await this.open();
    await this.#throttle();
    const domestic = airport(destination).region === '국내';   // 출발지는 늘 국내다
    const overnight = tripType === 'RT' && nightsBetween(compact(departDate), compact(returnDate)) === 1;
    const legs = [[origin, destination, departDate], ...(tripType === 'RT' ? [[destination, origin, returnDate]] : [])];
    const bodies = domestic ? legs.map((l) => domesticSearch(l)) : [internationalSearch(legs, tripType)];
    const parts = await this.#search(domestic, bodies);
    const lowest = domestic ? sumOfCheapest(parts.map((p) => p.flights.map((f) => f.fare))) : parts[0].a01;
    // 국내선은 사실상 전부 직항이다.
    const extra = domestic ? { stops: lowest ? legs.map(() => 0) : null, direct: lowest }
      : lowest ? await this.#nonstop(legs, tripType, parts[0], lowest) : { stops: null, direct: null };
    if (!overnight || !lowest) return { general: lowest, lowest, trip: null, ...extra };
    // 제일 싼 조합이 그대로 다녀올 만하면 끝. 아니면 조합 목록을 받아 고른다.
    // 방금 끝난 검색은 네이버가 들고 있어서 다시 물으면 0.4초 만에 온다.
    let trip = domestic ? bestOvernight(pairUp(parts[0].flights, parts[1].flights), returnDate, cfg)
      : bestOvernight(parts[0].pairs.filter((p) => p.fare === lowest), returnDate, cfg);
    if (!trip && !domestic) {
      const [all] = await this.#search(false, [internationalSearch(legs, tripType, 500)]);
      trip = bestOvernight(all.pairs, returnDate, cfg);
    }
    return { general: trip?.fare ?? null, lowest, trip: trip && { out: trip.out, back: trip.back, flights: trip.flights, ground: trip.ground, lowest }, ...extra, stops: trip?.stops ?? extra.stops };
  }

  /**
   * 제일 싼 표의 구간별 경유 횟수와, 직항 일반가(직항이 없으면 0).
   * 검색 결과의 lowestFare.direct 는 카드 할인가가 섞여 있어 그대로 쓰지 않는다.
   * 방금 끝난 검색을 '직항만' 으로 다시 물으면 네이버가 들고 있던 결과에서 바로 온다(실측 0.4초, 1MB → 0.3MB).
   */
  async #nonstop(legs, tripType, part, lowest) {
    const cheapest = part.pairs.find((p) => p.fare === lowest);
    const stops = cheapest?.stops ?? null;
    if (stops?.every((n) => n === 0)) return { stops, direct: lowest };
    if (!part.hasDirect) return { stops, direct: 0 };
    try {
      const [d] = await this.#search(false, [internationalSearch(legs, tripType, 5, [0])], { light: true });
      const fares = d.pairs.filter((p) => p.stops.every((n) => n === 0)).map((p) => p.fare);
      return { stops, direct: fares.length ? Math.min(...fares) : null };
    } catch {
      return { stops, direct: null };          // 직항 값만 모른다. 확인한 일반가는 그대로 쓴다
    }
  }

  /** 검색 요청들을 차례로 보내고 필요한 값만 추려 온다. */
  async #search(domestic, bodies, { light = false } = {}) {
    this.calls += bodies.length;
    if (!light) this.searches += bodies.length;        // 방금 끝난 검색을 다시 묻는 것은 가볍다
    const timeout = 60_000;
    const evaluation = this.page.evaluate(async ({ url, bodies, timeout, credentials }) => {
      const signal = AbortSignal.timeout(timeout);
      const at = (x) => x.date + x.time;
      const out = [];
      for (const body of bodies) {
        const res = await fetch(url, {
          method: 'POST', headers: { 'content-type': 'application/json' }, credentials, signal, body: JSON.stringify(body),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        // 판매처가 답할 때마다 전체를 다시 보낸다. 마지막 덩어리가 최종 결과다.
        const last = (await res.text()).split(/\n\n+/).filter((x) => x.startsWith('data:')).at(-1);
        const j = last ? JSON.parse(last.slice(5)) : null;
        const legOf = new Map((j?.itineraries ?? []).map((x) => [x.itineraryId, {
          at: [at(x.segments[0].departure), at(x.segments.at(-1).arrival)],
          no: x.segments.map((g) => g.marketingCarrier.airlineCode + g.marketingCarrier.flightNumber).join('+'),
          stops: x.segments.length - 1,
        }]));
        out.push({
          done: Boolean(j?.status?.isCompleted ?? j?.status?.isComplete),
          a01: j?.status?.lowestFare?.a01 ?? null,
          hasDirect: Boolean(j?.status?.lowestFare?.direct),
          flights: (j?.flights ?? []).flatMap((f) => f.fares.map((p) => ({
            fare: p.adultTotalFare, at: [at(f.segment.departure), at(f.segment.arrival)], no: f.segment.airlineCode + f.segment.flightNumber,
          }))),
          pairs: (j?.fareMappings ?? []).map((m) => {
            const parts = m.itineraryIds.split('-').map((id) => legOf.get(id));     // 편도면 하나
            const [a, b] = parts;
            const fares = m.fares.filter((f) => f.fareType === 'A01').map((f) => f.adult.totalFare);
            return a && parts.every(Boolean) && fares.length ? { fare: Math.min(...fares), out: a.at, back: b?.at ?? null, flights: parts.map((x) => x.no), stops: parts.map((x) => x.stops) } : null;
          }).filter(Boolean),
        });
      }
      return out;
    }, { url: `${SEARCH}/${domestic ? 'domestic' : 'international'}/searchFlights`, bodies, timeout, credentials: this.credentials });
    const parts = await Promise.race([
      evaluation,
      new Promise((_, rej) => setTimeout(() => rej(new Error('페이지 응답 없음')), timeout + 8000)),
    ]);
    if (parts.some((p) => !p.done)) throw new Error('검색이 끝나지 않음');
    return parts;
  }

  /**
   * 조합들의 현재가(그래프의 마지막 값)를 동시에. 빠진 체류일수를 메울 때 쓴다.
   * @returns {Promise<Array<{price:number, observedOn:string}|null>>} jobs 와 같은 순서
   */
  async spotBatch(jobs) {
    return (await this.#graphBatch(jobs, 30, true)).map((r) => {
      const last = r.history?.at(-1);
      return last ? { price: last.price, observedOn: last.date } : null;
    });
  }

  /** 참고용 가격 시계열 (판정에는 쓰지 않는다) */
  async priceHistory(job, { period = this.historyPeriod } = {}) {
    const data = await this.#call('GET_PRICE_GRAPH', PRICE_GRAPH_QUERY, {
      searchKey: priceGraphKey(job),
      includeEventFare: true,
      nonstop: Boolean(job.nonStop),
      period,
      departureLocationType: 'airport',
      arrivalLocationType: 'airport',
    }, `${job.destination} 시계열`);

    return {
      averageLowestFare: data?.priceGraph?.averageLowestFare ?? null,
      history: (data?.priceGraph?.fares ?? [])
        .filter((f) => Number.isFinite(f.lowestFare) && f.lowestFare > 0 && f.searchDate)
        .map((f) => ({ date: String(f.searchDate).slice(0, 10), price: Math.round(f.lowestFare) })),
    };
  }
}
