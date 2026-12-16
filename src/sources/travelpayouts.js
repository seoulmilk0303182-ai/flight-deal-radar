// Travelpayouts(Aviasales) Data API — 네이버와 무관한 판매처의 가격. 대조군으로만 쓴다.
//
// 실시간이 아니다. Aviasales 이용자들이 최근에 검색한 결과를 모아둔 값이다.
// 실시간 검색 API 는 월 이용자 5만 명이 필수 조건이라 개인은 쓸 수 없다.
//
// 토큰: travelpayouts.com 가입 → Aviasales 프로그램 연결 → .env 의 TRAVELPAYOUTS_TOKEN
// 점검: npm run probe:travelpayouts
const ENDPOINT = 'https://api.travelpayouts.com/aviasales/v3/prices_for_dates';

export const partnerToken = () => process.env.TRAVELPAYOUTS_TOKEN?.trim() || null;

/** 그 값이 실제로 검색된 날. 링크 안에 search_date=DDMMYYYY 로 들어 있다. */
const searchedOn = (link) => /search_date=(\d{2})(\d{2})(\d{4})/.exec(link ?? '')?.slice(1).reverse().join('-') ?? null;

const day = (s) => (s ? String(s).slice(0, 10) : null);

/**
 * 응답 → 우리 형태. 달라고 한 출발·도착 공항이 아닌 표(김포발, 하네다행 등)는 버린다.
 * 통화가 원이 아니면 환율로 바꾼다. 환율을 모르는 통화면 엉뚱한 값이 되므로 오류로 친다.
 */
export function parsePrices(body, { origin, destination, date, fx = {} }) {
  if (!body?.success) throw new Error(body?.error || '알 수 없는 응답');
  const currency = String(body.currency ?? '').toUpperCase();
  const rate = currency === 'KRW' ? 1 : fx[currency];
  if (!rate) throw new Error(`환율을 모르는 통화: ${currency || '표시 없음'}`);
  return (body.data ?? [])
    .filter((r) => r.price > 0 && r.departure_at && r.return_at
      && (r.origin_airport ?? origin) === origin && (r.destination_airport ?? destination) === destination)
    .map((r) => ({
      origin, destination, tripType: 'RT', date: searchedOn(r.link) ?? date,
      departDate: day(r.departure_at), returnDate: day(r.return_at),
      price: Math.round(r.price * rate),
      airline: r.airline ?? null,
      transfers: r.transfers ?? null,
    }));
}

/** 한 노선의 왕복 가격들 */
export async function fetchPartnerFares({ origin, destination, date, fx, token = partnerToken() }) {
  const url = new URL(ENDPOINT);
  url.search = new URLSearchParams({
    origin, destination, one_way: 'false', sorting: 'price', currency: 'krw', limit: '1000', page: '1',
  });
  const res = await fetch(url, { headers: { 'X-Access-Token': token }, signal: AbortSignal.timeout(20_000) });
  if (res.status === 401) throw new Error('토큰이 올바르지 않습니다 (401)');
  // 공항 코드가 바뀐 곳(시엠립·울란바토르·비슈케크)은 400 이 온다. 다시 물어도 같으니 '값 없음' 으로 친다.
  if (res.status === 400 && /not flightable|unknown location/i.test(await res.clone().text())) return [];
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parsePrices(await res.json(), { origin, destination, date, fx });
}
