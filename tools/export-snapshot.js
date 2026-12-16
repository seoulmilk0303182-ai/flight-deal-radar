// 지금 모아둔 데이터를 한 덩어리 JSON 으로 뽑는다.
// 이걸 정적 페이지에 그대로 실어 보내면, 크롤링 없이도 남이 볼 수 있다.
//
//   node tools/export-snapshot.js > snapshot.json
//
// 크기가 관건이라 두 가지를 한다.
//   1) 필드 이름을 매 행마다 반복하지 않고, 헤더 한 줄 + 값 배열로 보낸다.
//   2) 가격은 100원 단위 정수로 줄인다 (표시할 때 다시 곱한다).
// 이렇게 하면 9MB 짜리가 1MB 대로 내려간다.
import {
  computeDeals, sortRows, routeMatrix, destinationCalendar,
} from '../src/analyze.js';
import { loadConfig } from '../src/config.js';

const cfg = loadConfig();
const TT = 'RT';

/** 원 → 100원 단위 정수. 없으면 0 (JSON 에서 null 보다 짧다) */
const p100 = (v) => (v == null ? 0 : Math.round(v / 100));

const deals = computeDeals({ tripType: TT });
const rows = sortRows(deals.rows, 'vsPastPct', 'asc');

// 본 표 — 헤더 한 줄 + 값 배열
const COLS = [
  'destination', 'name', 'country', 'region', 'km', 'price', 'verified', 'checkedAt', 'season', 'departDate', 'stayNights',
  'expected', 'vsExpectedPct', 'wonPerKm',
  'verdict', 'grade', 'vsPastPct', 'pastMin', 'pastMedian', 'pastDays', 'pastCheaperDays',
  'combos', 'comboLow', 'comboHigh', 'dateLow', 'dateHigh', 'expectedDates', 'capturedDate',
];
const PRICE_COLS = new Set(['price', 'expected', 'pastMin', 'pastMedian', 'comboLow', 'comboHigh', 'dateLow', 'dateHigh']);

const packed = rows.map((r) => COLS.map((c) => {
  const v = r[c];
  if (PRICE_COLS.has(c)) return p100(v);
  return v ?? null;
}));

// 목적지별 상세 — 격자와 달력
const detail = {};
for (const r of rows) {
  let m;
  let cal;
  try {
    m = routeMatrix(r.destination, TT, { origin: r.origin });
    cal = destinationCalendar(r.destination, TT, { origin: r.origin });
  } catch {
    continue;
  }
  const dates = m.departDates ?? [];
  const stays = m.stays ?? [];
  if (!dates.length || !stays.length) continue;

  // 격자를 [날짜 × 체류] 순서의 평평한 배열로 편다. 빈 칸은 0.
  const at = new Map();
  for (const c of m.cells ?? []) at.set(`${c.departDate}|${c.stayNights}`, c.price);
  const grid = [];
  for (const d of dates) for (const s of stays) grid.push(p100(at.get(`${d}|${s}`)));

  detail[r.destination] = {
    d: dates,
    s: stays,
    g: grid,
    // 달력은 날짜별 최저가 한 줄이면 충분하다
    cal: (cal.days ?? []).map((x) => [x.date, p100(x.price)]),
    best: m.best ? [m.best.departDate, m.best.stayNights, p100(m.best.price)] : null,
    med: p100(m.median),
  };
}

const out = {
  meta: {
    origin: deals.origin,
    currency: deals.currency,
    asOf: deals.asOf,
    generatedAt: new Date().toISOString(),
    medianWonPerKm: deals.medianWonPerKm,
    expectedHorizonDays: cfg.expectedHorizonDays ?? 180,
    freshnessDays: cfg.freshnessDays ?? 3,
    total: rows.length,
  },
  cols: COLS,
  rows: packed,
  detail,
};

process.stdout.write(JSON.stringify(out));
