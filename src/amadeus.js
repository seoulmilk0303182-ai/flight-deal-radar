// Amadeus Self-Service API 클라이언트.
// 토큰 캐싱 + 레이트리밋 + 429/5xx 백오프 재시도까지 포함한 최소 구현.
import { bumpUsage } from './db.js';

const HOSTS = {
  test: 'https://test.api.amadeus.com',
  production: 'https://api.amadeus.com',
};

export class AmadeusError extends Error {
  constructor(message, { status, code, detail } = {}) {
    super(message);
    this.name = 'AmadeusError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export class Amadeus {
  constructor({ clientId, clientSecret, env = 'test', delayMs = 300 } = {}) {
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.host = HOSTS[env] ?? HOSTS.test;
    this.delayMs = delayMs;
    this.token = null;
    this.tokenExpiresAt = 0;
    this.lastCallAt = 0;
  }

  static fromEnv(env = process.env) {
    const clientId = env.AMADEUS_CLIENT_ID;
    const clientSecret = env.AMADEUS_CLIENT_SECRET;
    if (!clientId || !clientSecret) return null;
    return new Amadeus({
      clientId,
      clientSecret,
      env: env.AMADEUS_ENV === 'production' ? 'production' : 'test',
      delayMs: Number(env.AMADEUS_DELAY_MS ?? 300),
    });
  }

  async #throttle() {
    const wait = this.lastCallAt + this.delayMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastCallAt = Date.now();
  }

  async #accessToken() {
    if (this.token && Date.now() < this.tokenExpiresAt - 30_000) return this.token;
    const res = await fetch(`${this.host}/v1/security/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new AmadeusError(
        `인증 실패 (${res.status}): ${body.error_description ?? body.title ?? '알 수 없는 오류'}`,
        { status: res.status, detail: body },
      );
    }
    this.token = body.access_token;
    this.tokenExpiresAt = Date.now() + (body.expires_in ?? 1799) * 1000;
    return this.token;
  }

  async get(path, params, { retries = 3, label = path } = {}) {
    const url = new URL(this.host + path);
    for (const [k, v] of Object.entries(params ?? {})) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    }

    let attempt = 0;
    for (;;) {
      await this.#throttle();
      const token = await this.#accessToken();
      let res;
      try {
        res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      } catch (e) {
        if (attempt++ >= retries) { bumpUsage(label, { error: true }); throw e; }
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }

      if (res.status === 429 || res.status >= 500) {
        if (attempt++ >= retries) {
          bumpUsage(label, { error: true });
          throw new AmadeusError(`${res.status} 응답 (재시도 소진)`, { status: res.status });
        }
        await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
        continue;
      }

      const body = await res.json().catch(() => ({}));
      if (res.status === 401) {           // 토큰 만료 — 한 번만 강제 갱신
        this.token = null;
        if (attempt++ >= retries) { bumpUsage(label, { error: true }); throw new AmadeusError('401 인증 만료', { status: 401 }); }
        continue;
      }
      if (!res.ok) {
        bumpUsage(label, { error: true });
        const err = body.errors?.[0] ?? {};
        throw new AmadeusError(err.detail ?? err.title ?? `HTTP ${res.status}`, {
          status: res.status, code: err.code, detail: body,
        });
      }
      bumpUsage(label);
      return body;
    }
  }

  /** 실시간 항공권 검색. 최저가 오퍼 하나를 정규화해 반환(없으면 null). */
  async cheapestOffer({ origin, destination, departureDate, returnDate, adults = 1, currency = 'KRW', nonStop = false, max = 5 }) {
    const body = await this.get('/v2/shopping/flight-offers', {
      originLocationCode: origin,
      destinationLocationCode: destination,
      departureDate,
      returnDate,
      adults,
      currencyCode: currency,
      nonStop: nonStop ? 'true' : undefined,
      max,
    }, { label: 'flight-offers' });

    const offers = body.data ?? [];
    if (offers.length === 0) return null;

    let best = null;
    for (const o of offers) {
      const price = Number(o.price?.grandTotal ?? o.price?.total);
      if (!Number.isFinite(price)) continue;
      if (!best || price < best.price) {
        const segs = (o.itineraries ?? []).flatMap((it) => it.segments ?? []);
        best = {
          price,
          currency: o.price?.currency ?? currency,
          carrier: o.validatingAirlineCodes?.[0] ?? segs[0]?.carrierCode ?? null,
          stops: Math.max(0, segs.length - (o.itineraries?.length ?? 1)),
          durationMin: (o.itineraries ?? []).reduce((s, it) => s + isoDurationToMin(it.duration), 0) || null,
        };
      }
    }
    return best;
  }

  /**
   * Flight Inspiration Search — 호출 1번으로 출발지 기준 여러 목적지 최저가를 훑는다.
   * 캐시 기반이라 실시간성은 낮지만, 정밀 조회할 후보를 고르는 데 유용하다.
   */
  async inspiration({ origin, departureDate, oneWay = false, duration, maxPrice, currency = 'KRW' }) {
    const body = await this.get('/v1/shopping/flight-destinations', {
      origin, departureDate, oneWay: oneWay ? 'true' : 'false',
      duration, maxPrice, currencyCode: currency,
      viewBy: 'DESTINATION',
    }, { label: 'flight-destinations' });

    const cur = body.meta?.currency ?? currency;
    return (body.data ?? []).map((d) => ({
      destination: d.destination,
      departureDate: d.departureDate,
      returnDate: d.returnDate ?? null,
      price: Number(d.price?.total),
      currency: cur,
    })).filter((d) => Number.isFinite(d.price));
  }

  /**
   * Flight Price Analysis — 실제 예약 데이터 기반 가격 사분위수.
   * "지금 이 가격이 싼 편인가"를 히스토리 없이도 판정할 수 있게 해준다.
   */
  async priceMetrics({ origin, destination, departureDate, currency = 'KRW', oneWay = false }) {
    const body = await this.get('/v1/analytics/itinerary-price-metrics', {
      originIataCode: origin,
      destinationIataCode: destination,
      departureDate,
      currencyCode: currency,
      oneWay: oneWay ? 'true' : 'false',
    }, { label: 'price-metrics' });

    const first = body.data?.[0];
    if (!first) return null;
    const pick = (rank) => {
      const m = first.priceMetrics?.find((p) => p.quartileRanking === rank);
      return m ? Number(m.amount) : null;
    };
    return {
      currency: first.currencyCode ?? currency,
      minimum: pick('MINIMUM'),
      q1: pick('FIRST'),
      median: pick('MEDIUM'),
      q3: pick('THIRD'),
      maximum: pick('MAXIMUM'),
    };
  }
}

/** 'PT11H30M' → 690 */
export function isoDurationToMin(iso) {
  if (!iso) return 0;
  const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/.exec(iso);
  if (!m) return 0;
  return Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}
