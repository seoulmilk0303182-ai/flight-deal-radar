import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';

// db 모듈이 로드되기 전에 임시 DB 경로를 지정해야 한다.
const DB = join(tmpdir(), `fdr-test-${process.pid}.db`);
process.env.FDR_DB = DB;
process.env.TRAVELPAYOUTS_TOKEN = '';       // .env 의 진짜 토큰을 쓰지 않게
process.env.FDR_SITE_URL = '';

const { insertSnapshot, saveGeneralHistory, saveLiveFare, savePartnerFares, getDb } = await import('../src/db.js');
const { buildPlan, mockPrice, ymd, addDays } = await import('../src/collect.js');
const {
  computeDeals, sortRows, routeMatrix, availableStayNights, stayLengthRanking,
  availableDepartDates, destinationCalendar, judgePast,
} = await import('../src/analyze.js');
const { distanceFromOrigin, AIRPORTS } = await import('../src/airports.js');
const { priceGraphKey, sumOfCheapest } = await import('../src/sources/naver.js');
const { seasonsFrom } = await import('../src/season.js');
const { parsePrices } = await import('../src/sources/travelpayouts.js');

process.on('exit', () => { try { rmSync(DB, { force: true }); } catch {} });

const TODAY = ymd(new Date());
const Y = Number(TODAY.slice(0, 4)) + 1;      // 언제 돌려도 앞날이 되도록
const base = {
  origin: 'ICN', tripType: 'RT', currency: 'KRW',
  carrier: null, stops: null, durationMin: null, source: 'naver',
};

/** 관측 한 건 넣기 */
function put({ dest, departDate, stayNights, price, capturedDate = TODAY, daysAhead = 30 }) {
  insertSnapshot({
    ...base,
    destination: dest,
    capturedAt: `${capturedDate}T00:00:00Z`,
    capturedDate,
    departDate,
    returnDate: ymd(addDays(`${departDate}T00:00:00Z`, stayNights)),
    stayNights, daysAhead, price,
  });
}

/** 실제 검색으로 일반가를 확인한 것으로 치기 */
function check({ dest, departDate, stayNights, general, hoursAgo = 0 }) {
  const t = { origin: 'ICN', destination: dest, tripType: 'RT', departDate, returnDate: ymd(addDays(`${departDate}T00:00:00Z`, stayNights)) };
  saveLiveFare(t, { general, checkedAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString() });
  return t;
}

test('공항 거리 계산이 상식적인 범위', () => {
  assert.ok(Math.abs(distanceFromOrigin('NRT') - 1260) < 120, '인천-나리타 ≈ 1,260km');
  assert.ok(Math.abs(distanceFromOrigin('BKK') - 3720) < 200, '인천-방콕 ≈ 3,720km');
  assert.ok(Math.abs(distanceFromOrigin('JFK') - 11080) < 400, '인천-뉴욕 ≈ 11,080km');
  assert.ok(AIRPORTS.every((a) => a.lat != null && a.lon != null), '모든 공항에 좌표가 있어야 함');
});

test('조회 계획 — depth 는 촘촘히, scan 은 얕게', () => {
  const cfg = {
    destinations: ['NRT', 'BKK'],
    departOffsets: [10, 20], stayNights: [3, 5],
    scan: { offsets: [10], stays: [3] },
    tripTypes: ['RT'],
  };
  const today = new Date('2026-01-01T00:00:00Z');

  const depth = buildPlan(cfg, { today, mode: 'depth' });
  assert.equal(depth.length, 2 * 2 * 2);
  assert.equal(depth[0].departDate, '2026-01-11');
  assert.equal(depth[0].returnDate, '2026-01-14');

  const scan = buildPlan(cfg, { today, mode: 'scan' });
  assert.equal(scan.length, 2, 'scan 은 목적지당 1조합');

  const one = buildPlan(cfg, { today, mode: 'depth', only: 'BKK' });
  assert.equal(one.length, 4);
  assert.ok(one.every((j) => j.destination === 'BKK'));
});

test('mock 가격은 결정론적이고 거리에 비례', () => {
  const job = { destination: 'BKK', tripType: 'RT', departDate: '2026-05-01', capturedDate: '2026-03-01', daysAhead: 61 };
  assert.equal(mockPrice(job), mockPrice(job), '같은 입력 → 같은 출력');
  assert.ok(mockPrice({ ...job, destination: 'JFK' }) > mockPrice({ ...job, destination: 'FUK' }) * 2);
});

test('priceGraph searchKey 형식', () => {
  // 이 형식이 아니면 네이버가 오류 없이 조용히 기본값만 돌려준다.
  assert.equal(
    priceGraphKey({ origin: 'ICN', destination: 'FUK', departDate: '2026-10-07', returnDate: '2026-10-11', tripType: 'RT' }),
    'Y20261007ICNFUK20261011FUKICN',
  );
  assert.equal(
    priceGraphKey({ origin: 'ICN', destination: 'FUK', departDate: '2026-10-07', tripType: 'OW' }),
    'Y20261007ICNFUK',
  );
});

/** 한 목적지에 여러 출발일의 가격을 깔아둔다 (기대가 산출에는 날짜가 5개 이상 필요) */
function putDates(dest, prices, { stayNights = 3, from = 20 } = {}) {
  prices.forEach((price, i) => {
    put({ dest, departDate: ymd(addDays(new Date(), from + i)), stayNights, price, daysAhead: from + i });
  });
}

test('보통 날 가격은 그 목적지의 날짜별 최저가 중앙값 — 거리로 추정하지 않는다', () => {
  getDb();
  // 오사카: 보통 27만인데 하루만 12만. 가까운 곳이지만 "싼 표" 인 게 맞다.
  putDates('KIX', [120_000, 250_000, 250_000, 270_000, 280_000, 290_000, 300_000]);
  // 뉴욕: 늘 130만 근처로 평평하다. 절대가는 비싸도 지금이 특별히 싼 건 아니다.
  putDates('JFK', [1_280_000, 1_300_000, 1_300_000, 1_310_000, 1_320_000, 1_330_000, 1_350_000]);

  const { rows } = computeDeals({ tripType: 'RT' });
  const kix = rows.find((r) => r.destination === 'KIX');
  const jfk = rows.find((r) => r.destination === 'JFK');

  assert.equal(kix.expected, 270_000, '날짜별 최저가 7개의 중앙값');
  assert.equal(kix.price, 120_000, '대표가는 그 목적지의 최저가');
  assert.ok(kix.vsExpectedPct < -50, `기대 대비 크게 싸야 함 (실제 ${kix.vsExpectedPct}%)`);
  assert.ok(jfk.vsExpectedPct > -5, `뉴욕은 평소와 비슷해야 함 (실제 ${jfk.vsExpectedPct}%)`);

  // ₩/km 는 오사카가 훨씬 높지만, 그걸로 판정하지 않는다
  assert.ok(kix.wonPerKm > jfk.wonPerKm, '₩/km 는 오사카가 뉴욕보다 높다');

  // 임의 비중으로 섞은 점수는 남아 있으면 안 된다
  for (const k of ['valueScore', 'dealScore', 'regionScore', 'cheapScore', 'kmScore']) {
    assert.equal(kix[k], undefined, `${k} 는 더 이상 없어야 함`);
  }
});

test('표본이 모자란 목적지는 판정을 보류한다', () => {
  getDb();
  put({ dest: 'MMY', departDate: `${Y}-11-02`, stayNights: 3, price: 1_590_000 });
  const find = () => computeDeals({ tripType: 'RT' }).rows.find((r) => r.destination === 'MMY');
  assert.equal(find().verdict, '확인 전', '실제로 검색해 보지 않은 값은 판정하지 않는다');
  check({ dest: 'MMY', departDate: `${Y}-11-02`, stayNights: 3, general: 1_620_000 });
  const row = find();
  assert.equal(row.expected, null, '날짜 1개로는 기대가를 만들지 않는다');
  assert.equal(row.verdict, '기록 부족');
  assert.equal(row.vsPastPct, null);
});

test('판정은 같은 표의 지난 가격 사분위로 정한다', () => {
  const past = Array.from({ length: 20 }, (_, i) => 100_000 + i * 10_000);   // 10만 ~ 29만
  const v = (price, xs = past) => judgePast(price, xs).verdict;
  assert.equal(v(90_000), '기록상 최저');
  assert.equal(v(130_000), '싼 편', '더 싼 날 3일 / 20일');
  assert.equal(v(190_000), '보통');
  assert.equal(v(280_000), '비싼 편');

  const j = judgePast(130_000, past);
  assert.equal(j.pastCheaperDays, 3);
  assert.equal(j.pastDays, 20);
  assert.equal(j.pastMedian, 195_000);
  assert.equal(j.pastMin, 100_000);
  assert.equal(j.vsPastPct, 30, '지난 최저가 대비')

  assert.equal(v(100_000, Array(30).fill(100_000)), '보통', '내내 같은 값이면 싼 것도 비싼 것도 아니다');
  assert.equal(v(50_000, past.slice(0, 9)), '기록 부족', '10일 미만이면 판정하지 않는다');
});

test('출발일·귀국일이 똑같은 표의 일반가 기록만 쓴다', () => {
  getDb();
  const dep = ymd(addDays(new Date(), 40));
  const day = (n) => ymd(addDays(new Date(), -n));
  put({ dest: 'KTM', departDate: dep, stayNights: 3, price: 280_000 });
  const t = check({ dest: 'KTM', departDate: dep, stayNights: 3, general: 300_000 });
  const days = (from, to, price) => Array.from({ length: to - from + 1 }, (_, i) => ({ date: day(from + i), price }));
  // 저장값(카드 할인 포함)이나 하루 더 묵는 다른 표는 아무리 싸도 끼면 안 된다
  for (let n = 1; n <= 20; n++) put({ dest: 'KTM', departDate: dep, stayNights: 3, price: 100_000, capturedDate: day(n) });
  saveGeneralHistory({ ...t, returnDate: ymd(addDays(`${dep}T00:00:00Z`, 4)) }, days(1, 20, 100_000));
  saveGeneralHistory(t, days(1, 6, 400_000));
  const row = () => computeDeals({ tripType: 'RT', departDate: dep, stayNights: 3 }).rows.find((r) => r.destination === 'KTM');
  assert.equal(row().price, 300_000, '저장값 28만이 아니라 확인한 일반가');
  assert.equal(row().pastDays, 6, '오늘 확인한 값은 지난 기록이 아니다');
  assert.equal(row().verdict, '기록 부족');

  saveGeneralHistory(t, days(5, 10, 250_000));
  assert.equal(row().pastDays, 10);
  assert.equal(row().pastCheaperDays, 6);
  assert.equal(row().verdict, '보통');
});

test('확인한 일반가만 내건다 — 저장값이 더 싸도 순위를 다투지 않는다', () => {
  getDb();
  const dep = (n) => ymd(addDays(new Date(), n));
  put({ dest: 'AUH', departDate: dep(50), stayNights: 5, price: 600_000 });
  put({ dest: 'AUH', departDate: dep(51), stayNights: 5, price: 700_000 });
  put({ dest: 'AUH', departDate: dep(52), stayNights: 5, price: 650_000 });
  const find = () => computeDeals({ tripType: 'RT' }).rows.find((r) => r.destination === 'AUH');
  assert.equal(find().verified, false);

  check({ dest: 'AUH', departDate: dep(50), stayNights: 5, general: 870_000 });
  check({ dest: 'AUH', departDate: dep(51), stayNights: 5, general: 710_000 });
  assert.equal(find().price, 710_000, '확인한 것 중 제일 싼 표');
  assert.equal(find().departDate, dep(51));
  check({ dest: 'AUH', departDate: dep(51), stayNights: 5, general: null });
  assert.equal(find().price, 870_000, '파는 곳이 없는 표는 빠진다');
  getDb().exec("DELETE FROM live_fare WHERE destination = 'AUH'");     // 더 최근 확인이 있으면 옛 확인으로 덮이지 않는다
  check({ dest: 'AUH', departDate: dep(50), stayNights: 5, general: 870_000, hoursAgo: 48 });
  assert.equal(find().verified, false, '이틀 지난 확인은 확인으로 치지 않는다');

  const order = sortRows([{ n: 'a', price: 1, verified: false }, { n: 'b', price: 9, verified: true }], 'price', 'asc');
  assert.deepEqual(order.map((r) => r.n), ['b', 'a']);
});

test('성수기는 권역 노선들의 실제 가격에서 정한다', () => {
  // 100~159일 뒤가 비싸고 200~259일 뒤가 싼 세 노선. 절대가가 달라도 같은 시기로 묶여야 한다.
  const cells = [['KIX', 200_000], ['FUK', 100_000], ['CTS', 300_000]].flatMap(([dest, base]) => Array.from({ length: 300 }, (_, d) => ({
    origin: 'ICN', destination: dest, trip_type: 'RT', days_ahead: d, depart_date: ymd(addDays(new Date(), d)),
    price: base * (d >= 100 && d < 160 ? 1.5 : d >= 200 && d < 260 ? 0.7 : 1 + (d % 7) / 100),
  })));
  const of = seasonsFrom(cells);
  const on = (d, dest = 'KIX') => of('ICN', dest, ymd(addDays(new Date(), d)));
  assert.equal(on(130), '성수기');
  assert.equal(on(230), '비수기');
  assert.equal(on(130, 'NGO'), '성수기', '달력이 없는 노선도 같은 권역의 시기를 따른다');
  assert.equal(of('ICN', 'CDG', ymd(addDays(new Date(), 130))), null, '자료가 없는 권역은 모른다고 한다');
});

test('같은 시기 다른 날보다 비싸면 싼 편이라 하지 않는다', () => {
  const past = Array.from({ length: 20 }, (_, i) => 300_000 + i * 10_000);
  assert.equal(judgePast(310_000, past, { vsSeasonPct: -5 }).verdict, '싼 편');
  const j = judgePast(310_000, past, { vsSeasonPct: 12 });
  assert.equal(j.verdict, '보통');
  assert.equal(j.heldBySeason, true);
  assert.equal(judgePast(480_000, past, { vsSeasonPct: -5 }).verdict, '비싼 편');
});

test('국내선은 구간마다 제일 싼 일반 운임을 더한다', () => {
  assert.equal(sumOfCheapest([[38_200, 36_800], [41_000, 0, 43_200]]), 77_800);
  assert.equal(sumOfCheapest([[38_200], []]), null, '오는 편이 없으면 왕복이 아니다');
});

test('Travelpayouts — 다른 공항 표는 버리고 통화를 원으로 맞춘다', () => {
  const row = { origin_airport: 'ICN', destination_airport: 'NRT', price: 200, departure_at: '2027-03-01T10:00:00+09:00', return_at: '2027-03-05T10:00:00+09:00', airline: 'ZE', transfers: 0 };
  const opts = { origin: 'ICN', destination: 'NRT', date: TODAY, fx: { USD: 1400 } };
  const list = parsePrices({ success: true, currency: 'usd', data: [row, { ...row, destination_airport: 'HND' }, { ...row, origin_airport: 'GMP' }] }, opts);
  assert.equal(list.length, 1);
  assert.equal(list[0].price, 280_000);
  assert.deepEqual([list[0].departDate, list[0].returnDate], ['2027-03-01', '2027-03-05']);
  const [linked] = parsePrices({ success: true, currency: 'krw', data: [{ ...row, link: '/search/ICN?t=x&search_date=09122026&y=1' }] }, opts);
  assert.equal(linked.date, '2026-12-09', '받은 날이 아니라 검색된 날로 적는다');
  assert.throws(() => parsePrices({ success: true, currency: 'rub', data: [row] }, opts), /환율/);

  const dep = ymd(addDays(new Date(), 60));
  put({ dest: 'MEL', departDate: dep, stayNights: 4, price: 690_000 });
  const t = check({ dest: 'MEL', departDate: dep, stayNights: 4, general: 700_000 });
  savePartnerFares([{ ...t, date: TODAY, price: 800_000 }]);
  assert.equal(computeDeals({ tripType: 'RT' }).rows.find((r) => r.destination === 'MEL').vsPartnerPct, -12.5);
  for (let i = 1; i <= 5; i++) {
    put({ dest: 'MEL', departDate: ymd(addDays(new Date(), 60 + i)), stayNights: 4, price: 900_000 });
    savePartnerFares([{ ...t, departDate: ymd(addDays(new Date(), 60 + i)), returnDate: ymd(addDays(new Date(), 64 + i)), date: TODAY, price: 1_000_000 }]);
  }
  const mel = computeDeals({ tripType: 'RT' }).rows.find((r) => r.destination === 'MEL');
  assert.equal(mel.partnerRoute.pairs, 6);
  assert.equal(mel.partnerRoute.vsPct, -10, '겹치는 날짜끼리 견준 중앙값');
  assert.equal(mel.partnerRoute.best.price, 800_000);
  assert.equal(computeDeals({ tripType: 'RT', stayMin: 5 }).rows.find((r) => r.destination === 'MEL'), undefined);
});

test('권역을 좁히면 그 안에서만 순위를 매긴다', () => {
  getDb();
  putDates('CTS', [400_000, 420_000, 430_000, 440_000, 450_000, 460_000], { from: 60 });
  putDates('NRT', [180_000, 200_000, 210_000, 215_000, 220_000, 230_000], { from: 60 });

  const jp = computeDeals({ tripType: 'RT', region: '일본' });
  assert.ok(jp.rows.every((r) => r.region === '일본'), '일본만 남아야 함');
  assert.equal(jp.region, '일본');
  assert.ok(jp.rows.length >= 2);

  const all = computeDeals({ tripType: 'RT' });
  assert.ok(all.rows.length > jp.rows.length);
  assert.ok(all.rows.some((r) => r.region !== '일본'), '전체에는 일본 아닌 곳이 섞여 있어야 함');
});

test('현재 조회분만 본다 — 과거 관측은 판정에 끼지 않는다', () => {
  getDb();
  // 같은 조합의 옛 관측치가 아무리 싸도 현재가를 끌어내리면 안 된다.
  put({ dest: 'CEB', departDate: `${Y}-11-01`, stayNights: 3, price: 400_000 });
  put({ dest: 'CEB', departDate: `${Y}-11-01`, stayNights: 3, price: 100_000, capturedDate: '2026-01-05', daysAhead: 300 });

  const row = computeDeals({ tripType: 'RT' }).rows.find((r) => r.destination === 'CEB');
  assert.equal(row.price, 400_000, '최신 관측치를 써야 함');
  assert.equal(row.capturedDate, TODAY);
});

test('체류 박수별 비교 — 일정에 따라 대표 조합이 바뀐다', () => {
  getDb();
  put({ dest: 'DAD', departDate: `${Y}-11-01`, stayNights: 3, price: 900_000 });
  put({ dest: 'DAD', departDate: `${Y}-11-01`, stayNights: 7, price: 500_000 });

  assert.ok(availableStayNights().includes(3) && availableStayNights().includes(7));

  const all = computeDeals({ tripType: 'RT' }).rows.find((r) => r.destination === 'DAD');
  assert.equal(all.stayNights, 7, '필터가 없으면 가장 싼 조합이 대표');
  assert.equal(all.combos, 2);

  const three = computeDeals({ tripType: 'RT', stayNights: 3 }).rows.find((r) => r.destination === 'DAD');
  assert.equal(three.stayNights, 3);
  const range = (o) => computeDeals({ tripType: 'RT', ...o }).rows.find((r) => r.destination === 'DAD');
  assert.equal(range({ stayMin: 2, stayMax: 5 }).stayNights, 3, '범위 안에서만 고른다');
  assert.equal(range({ stayMin: 5 }).stayNights, 7);
  assert.equal(range({ stayMin: 4, stayMax: 6 }), undefined);
  assert.equal(three.price, 900_000);

  const groups = stayLengthRanking({ tripType: 'RT', topN: 3 });
  assert.ok(groups.find((g) => g.stayNights === 3));
  assert.ok(groups.every((g) => g.top.length > 0));
});

test('routeMatrix — 출발일 × 체류박수 격자와 요약', () => {
  getDb();
  put({ dest: 'TPE', departDate: `${Y}-11-01`, stayNights: 3, price: 300_000 });
  put({ dest: 'TPE', departDate: `${Y}-11-01`, stayNights: 5, price: 260_000 });
  put({ dest: 'TPE', departDate: `${Y}-12-01`, stayNights: 3, price: 420_000 });
  put({ dest: 'TPE', departDate: `${Y}-12-01`, stayNights: 5, price: 380_000 });

  const m = routeMatrix('TPE', 'RT');
  assert.deepEqual(m.stays, [3, 5]);
  assert.deepEqual(m.departDates, [`${Y}-11-01`, `${Y}-12-01`]);
  assert.equal(m.cells.length, 4);
  assert.equal(m.best.price, 260_000);
  assert.equal(m.best.stayNights, 5);
  assert.equal(m.min, 260_000);
  assert.equal(m.max, 420_000);

  // 접어보기: 5박이 3박보다 싸고, 11월이 12월보다 싸다
  assert.equal(m.byStay[0].key, 5);
  assert.equal(m.byDepart[0].key, `${Y}-11-01`);

  for (const c of m.cells) {
    assert.ok(c.percentile >= 0 && c.percentile <= 100);
    assert.ok(Number.isFinite(c.vsMedianPct));
  }
});

test('출발일 지정 — 그날 출발편끼리만 비교한다', () => {
  getDb();
  // 같은 목적지라도 날짜에 따라 값이 다르다. 10-01 은 싸고 12-01 은 비싸다.
  put({ dest: 'HKG', departDate: `${Y}-10-01`, stayNights: 4, price: 300_000 });
  put({ dest: 'HKG', departDate: `${Y}-12-01`, stayNights: 4, price: 700_000 });
  put({ dest: 'SIN', departDate: `${Y}-10-01`, stayNights: 4, price: 500_000 });
  put({ dest: 'SIN', departDate: `${Y}-12-01`, stayNights: 4, price: 520_000 });

  const oct = computeDeals({ tripType: 'RT', departDate: `${Y}-10-01` });
  const hkgOct = oct.rows.find((r) => r.destination === 'HKG');
  assert.equal(oct.departDate, `${Y}-10-01`);
  assert.equal(hkgOct.price, 300_000);
  assert.ok(oct.rows.every((r) => r.departDate === `${Y}-10-01`), '모든 행이 지정한 출발일이어야 함');

  const dec = computeDeals({ tripType: 'RT', departDate: `${Y}-12-01` });
  assert.equal(dec.rows.find((r) => r.destination === 'HKG').price, 700_000);

  // 10-01 엔 홍콩이 싱가포르보다 싸지만, 12-01 엔 뒤집힌다 — 날짜가 순위를 바꾼다
  // (다른 테스트가 넣은 목적지가 섞이므로 둘만 놓고 본다)
  const pair = (r) => sortRows(r.rows.filter((x) => ['HKG', 'SIN'].includes(x.destination)), 'price', 'asc')
    .map((x) => x.destination);
  assert.deepEqual(pair(oct), ['HKG', 'SIN']);
  assert.deepEqual(pair(dec), ['SIN', 'HKG']);
  // 같은 노선의 거리당 가격도 날짜에 따라 크게 달라진다
  assert.ok(dec.rows.find((r) => r.destination === 'HKG').wonPerKm
          > hkgOct.wonPerKm * 2, '12월 홍콩이 10월의 2배 이상이어야 함');

  const dates = availableDepartDates({ minDestinations: 2 }).map((d) => d.date);
  assert.ok(dates.includes(`${Y}-10-01`) && dates.includes(`${Y}-12-01`));
});

test('날짜를 집으면 격자와 표의 최저가가 어긋나지 않는다', () => {
  getDb();
  // 달력 수집분은 날짜마다 칸이 하나뿐이다. 예전엔 격자가 이런 날짜를 걸러내는 바람에
  // 표에는 12/22 가 최저가로 뜨는데 격자에는 12/23 만 보이는 일이 있었다.
  put({ dest: 'BUD', departDate: `${Y}-12-20`, stayNights: 14, price: 758_400, daysAhead: 103 });
  put({ dest: 'BUD', departDate: `${Y}-12-21`, stayNights: 12, price: 680_700, daysAhead: 104 });
  put({ dest: 'BUD', departDate: `${Y}-12-22`, stayNights: 11, price: 677_500, daysAhead: 105 });
  put({ dest: 'BUD', departDate: `${Y}-12-23`, stayNights: 5, price: 694_732, daysAhead: 106 });
  put({ dest: 'BUD', departDate: `${Y}-12-23`, stayNights: 14, price: 763_600, daysAhead: 106 });

  const range = { departFrom: `${Y}-12-20`, departTo: `${Y}-12-23` };
  const row = computeDeals({ tripType: 'RT', ...range }).rows.find((r) => r.destination === 'BUD');
  const m = routeMatrix('BUD', 'RT', range);

  assert.equal(row.price, 677_500, '표는 기간 내 최저가를 보여준다');
  assert.deepEqual(m.departDates, [`${Y}-12-20`, `${Y}-12-21`, `${Y}-12-22`, `${Y}-12-23`],
    '칸이 하나뿐인 날짜도 격자에 나와야 함');
  assert.equal(m.best.price, row.price, '격자 최저가와 표의 최저가가 같아야 함');
  assert.equal(m.best.departDate, `${Y}-12-22`);
});

test('출발일 달력 — 월별로 접어 언제가 싼지 보여준다. 지난 출발일은 뺀다', () => {
  getDb();
  // 다음 달과 다다음 달의 5일 · 20일 · 10일. 언제 돌려도 앞날이 되도록 오늘에서 센다.
  const day = (months, d) => {
    const [y, m] = TODAY.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1 + months, d)).toISOString().slice(0, 10);
  };
  put({ dest: 'MFM', departDate: day(1, 5), stayNights: 3, price: 400_000 });
  put({ dest: 'MFM', departDate: day(1, 20), stayNights: 3, price: 350_000 });
  put({ dest: 'MFM', departDate: day(2, 10), stayNights: 3, price: 250_000 });
  put({ dest: 'MFM', departDate: ymd(addDays(new Date(), -1)), stayNights: 3, price: 90_000, capturedDate: ymd(addDays(new Date(), -5)) });

  const cal = destinationCalendar('MFM', 'RT');
  assert.equal(cal.days.length, 3, '어제 떠난 표는 아무리 싸도 나오면 안 됨');
  assert.equal(cal.min, 250_000);
  assert.deepEqual(cal.byMonth.map((m) => m.month), [day(1, 1), day(2, 1)].map((x) => x.slice(0, 7)));
  assert.equal(cal.byMonth[0].min, 350_000);
  assert.equal(cal.byMonth[0].bestDate, day(1, 20));
  assert.equal(cal.byMonth[1].min, 250_000);
  assert.equal(cal.cheapest[0].date, day(2, 10));
  put({ dest: 'MFM', departDate: day(2, 10), stayNights: 1, price: 200_000 });
  assert.equal(destinationCalendar('MFM', 'RT', { stayMin: 2 }).min, 250_000, '고른 기간의 표만 본다');
});

test('신선도 창 — 오래된 관측은 현재가에서 빠진다', () => {
  getDb();
  put({ dest: 'PVG', departDate: `${Y}-10-01`, stayNights: 3, price: 200_000, capturedDate: '2020-01-01' });
  const fresh = computeDeals({ tripType: 'RT' }).rows.find((r) => r.destination === 'PVG');
  assert.equal(fresh, undefined, '20년 전 관측치는 현재가로 쓰이면 안 됨');
  const all = computeDeals({ tripType: 'RT', staleDays: null }).rows.find((r) => r.destination === 'PVG');
  assert.equal(all?.price, 200_000, 'staleDays=null 이면 포함');
});

test('정렬 — null 은 방향과 무관하게 항상 뒤로', () => {
  const rows = [
    { name: 'A', price: 300 }, { name: 'B', price: null }, { name: 'C', price: 100 },
  ];
  assert.deepEqual(sortRows(rows, 'price', 'asc').map((r) => r.name), ['C', 'A', 'B']);
  assert.deepEqual(sortRows(rows, 'price', 'desc').map((r) => r.name), ['A', 'C', 'B']);
});

test('판정은 같이 보는 노선이 바뀌어도 달라지지 않는다', () => {
  getDb();
  const pick = (opts) => computeDeals({ tripType: 'RT', ...opts }).rows.find((r) => r.destination === 'NRT');
  const { verdict, vsPastPct, vsExpectedPct } = pick({});
  const only = pick({ region: '일본' });
  assert.deepEqual([only.verdict, only.vsPastPct, only.vsExpectedPct], [verdict, vsPastPct, vsExpectedPct]);
});

test('판정이 없는 노선은 뒤로 가고, 그 안에서는 보통 날 대비 순', () => {
  const rows = [
    { name: 'A', vsPastPct: null, vsExpectedPct: -10 }, { name: 'B', vsPastPct: -5 },
    { name: 'C', vsPastPct: null, vsExpectedPct: -40 }, { name: 'D', vsPastPct: -30 },
  ];
  assert.deepEqual(sortRows(rows).map((r) => r.name), ['D', 'B', 'C', 'A']);
});

test('차단되면 해제까지 남은 시간을 센다', async () => {
  const { AutoCollector } = await import('../src/autocollect.js');
  const auto = new AutoCollector({ log: () => {} });

  assert.equal(auto.blockState().blocked, false, '처음엔 안 막힌 상태');
  assert.equal(auto.blockState().secondsLeft, 0);

  const st = auto.noteBlocked();
  assert.equal(st.blocked, true);
  assert.ok(st.secondsLeft > 0, '남은 시간이 있어야 함');
  assert.equal(st.secondsLeft, st.totalSeconds, '막힌 직후엔 전체 시간이 남아 있다');
  assert.ok(new Date(st.until) > new Date(st.at), '해제 시각이 막힌 시각보다 뒤');
  assert.equal(auto.status().block.blocked, true, '상태에 실려 나가야 화면에서 보인다');

  // 시간이 지난 것처럼 해제 시각을 과거로 돌리면 풀린 것으로 나와야 한다
  auto.blockedUntil = new Date(Date.now() - 1000).toISOString();
  assert.equal(auto.blockState().blocked, false);
  assert.equal(auto.blockState().secondsLeft, 0);
});

test('추천 — 평소보다 싼지와 지금이 살 때인지를 함께 보고, 출발이 가까우면 기다리라고 하지 않는다', async () => {
  const { advise, sortRows: sort } = await import('../src/deals.js');
  const r = (o) => advise({ verified: true, daysAhead: 60, ...o });
  assert.equal(r({ grade: 'A+', vsExpectedPct: -12 }).advice, '지금 사기 좋음');
  assert.equal(r({ grade: 'A', vsExpectedPct: -25 }).advice, '괜찮음', '반년 중 최저는 아니다');
  assert.equal(r({ grade: 'A+', vsExpectedPct: -6 }).advice, '괜찮음', '평소보다 10% 넘게 싸지는 않다');
  assert.equal(r({ grade: 'A', vsExpectedPct: -2 }).advice, '괜찮음', '표는 싼 때지만 그곳치고 싸지는 않다');
  assert.equal(r({ grade: 'B', vsExpectedPct: -20 }).advice, '괜찮음', '그곳치고 많이 싸다');
  assert.equal(r({ grade: 'B', vsExpectedPct: -3 }).advice, '보통');
  assert.equal(r({ grade: 'C', vsExpectedPct: -30 }).advice, '기다려 보기');
  assert.equal(r({ grade: 'C', vsExpectedPct: -30, daysAhead: 10 }).advice, '비싼 편');
  assert.equal(r({ grade: '?', vsExpectedPct: 0 }).advice, '판단 보류');
  assert.equal(advise({ verified: false, grade: 'A+' }).advice, '확인 전');
  assert.equal(r({ grade: 'A+', vsExpectedPct: -40, pricey: true }).advice, '비싼 노선', '평소 가격이 부풀려진 노선은 이득이라 하지 않는다');
  assert.equal(r({ grade: 'C', vsExpectedPct: -40, pricey: true }).advice, '기다려 보기');
  // 추천이 같으면 더 많이 아끼는 쪽이 위
  const rows = [{ n: 'a', adviceRank: 0, saveWon: 5 }, { n: 'b', adviceRank: 1, saveWon: 99 }, { n: 'c', adviceRank: 0, saveWon: 50 }];
  assert.deepEqual(sort(rows, 'adviceRank', 'asc').map((x) => x.n), ['c', 'a', 'b']);
});
