// 다른 PC 가 올린 기록을 믿고 쓰기 전에 모양을 살핀다. 이상한 줄은 버린다 (PC 와 수집 도구가 함께 쓴다).
// 날짜가 먼 미래로 찍힌 기록이 하나라도 들어오면 '더 최근 값이 이긴다' 는 규칙 때문에 영영 안 지워진다.
const CODE = /^[A-Z]{3}$/;
const DATE = /^\d{4}-\d\d-\d\d$/;
const TIME = /^\d{12}$/;
const SCOPES = new Set(['calendar', 'range', 'verify', 'overnight', 'partner']);
const DAY = 86_400_000;

const price = (v) => Number.isFinite(v) && v >= 1000 && v <= 100_000_000;
const past = (iso, now, slack = 3_600_000) => typeof iso === 'string' && iso.length <= 30 && Date.parse(iso) <= now + slack;
const pastDay = (d, now) => DATE.test(d) && Date.parse(d) <= now + DAY;
const route = (r) => CODE.test(r?.origin) && CODE.test(r?.destination) && (r.tripType === 'RT' || r.tripType === 'OW');
const ticket = (t) => route(t) && DATE.test(t.departDate) && (t.returnDate == null || t.returnDate === '' || DATE.test(t.returnDate));
const trip = (t) => t == null || (['out', 'back'].every((k) => t[k]?.length === 2 && t[k].every((x) => TIME.test(x)))
  && Number.isFinite(t.ground) && (t.lowest == null || price(t.lowest))
  && (t.flights ?? []).every((f) => /^[A-Z0-9+]{2,40}$/.test(f)));
const plan = (p) => p == null || (Array.isArray(p) && p.length <= 20 && p.every((x) => DATE.test(x)
  || x === null || (Array.isArray(x) && x.length <= 3 && x.every(Number.isFinite))));

const CHECK = {
  s: ([r], now) => ticket(r) && price(r.price) && pastDay(r.capturedDate, now) && past(r.capturedAt, now, DAY)
    && Number.isFinite(r.daysAhead) && (r.stayNights == null || (r.stayNights >= 0 && r.stayNights <= 365))
    && CODE.test(r.currency) && /^naver:[a-z]+$/.test(r.source),
  g: ([t, list], now) => ticket(t) && Array.isArray(list) && list.length <= 1000 && list.every((h) => pastDay(h.date, now) && price(h.price)),
  l: ([t, f], now) => ticket(t) && (f?.general == null || price(f.general)) && past(f?.checkedAt, now) && trip(f.trip),
  p: ([list], now) => Array.isArray(list) && list.every((f) => ticket(f) && price(f.price) && pastDay(f.date, now)
    && (f.airline == null || /^[A-Z0-9]{2,3}$/.test(f.airline)) && (f.transfers == null || Number.isFinite(f.transfers))),
  r: ([scope, r, m], now) => SCOPES.has(scope) && route(r) && past(m?.at, now) && (m.completedAt == null || past(m.completedAt, now)) && plan(m.plan),
};

export function validOp(op, now = Date.now()) {
  try { return Array.isArray(op) && Boolean(CHECK[op[0]]?.(op.slice(1), now)); } catch { return false; }
}

/** 올라온 묶음의 글을 기록들로. 읽을 수 없는 줄은 건너뛴다. */
export const parseOps = (text, now = Date.now()) => text.split('\n').flatMap((l) => {
  try { const op = JSON.parse(l); return validOp(op, now) ? [op] : []; } catch { return []; }
});
