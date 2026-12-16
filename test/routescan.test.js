import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';

const DB = join(tmpdir(), `fdr-routescan-${process.pid}.db`);
process.env.FDR_DB = DB;
process.env.TRAVELPAYOUTS_TOKEN = '';       // .env 의 진짜 토큰을 쓰지 않게
process.env.FDR_SITE_URL = '';

const { getDb, insertSnapshot, insertDirect, saveLiveFare } = await import('../src/db.js');
const { collectRoutes, collectVerify, verifyQueue, routeQueue, splitRange, tidyPlan, covers } = await import('../src/routescan.js');
const { nextWork } = await import('../src/autocollect.js');
const { computeDeals, routeMatrix } = await import('../src/analyze.js');
const { loadConfig, allRoutes, originFor } = await import('../src/config.js');
const { ROW_CAP } = await import('../src/sources/naver.js');

process.on('exit', () => { try { getDb().close(); rmSync(DB, { force: true }); } catch {} });
beforeEach(() => getDb().exec('DELETE FROM snapshot; DELETE FROM route_scan; DELETE FROM general_history; DELETE FROM live_fare; DELETE FROM direct_cell;'));

const DAY = 86_400_000;
const ymd = (t) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
const DATES = Array.from({ length: 400 }, (_, i) => ymd(Date.now() + i * DAY));   // 날짜 변환이 느려 미리 만든다
const cfg = {
  origin: 'ICN', currency: 'KRW', tripTypes: ['RT'], stayNights: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
  destinations: ['FUK', 'YNT'], extraRoutes: [{ origin: 'GMP', destination: 'CJU' }],
  range: { horizonDays: 180, refreshHours: 12 }, calendar: { refreshHours: 24 },
  naver: { concurrency: 5, maxCallsPerRun: 240 },
};

/** 진짜 네이버처럼 출발일 순으로 ROW_CAP 행에서 자르는 가짜. density 는 (박, 며칠 뒤) → 표가 있는가 */
function fakeNaver(density, { fail = () => false } = {}) {
  const truth = (job) => {
    const out = [];
    for (let d = 1; d <= 355; d++) {
      for (let n = 0; n <= 20; n++) {
        if (!density(job, n, d)) continue;
        out.push({ departDate: DATES[d], returnDate: DATES[d + n], stayNights: n, price: 100_000 + d * 10 + n });
      }
    }
    return out;
  };
  return {
    jobs: [], truth,
    async minPricesBatch(jobs) {
      this.jobs.push(...jobs);
      return jobs.map((j) => {
        if (fail(j)) return { error: 'Failed to fetch' };
        const all = truth(j).filter((r) => !j.nights || (r.stayNights >= j.nights[0] && r.stayNights <= j.nights[1]));
        return { rows: all.slice(0, ROW_CAP), truncated: all.length >= ROW_CAP };
      });
    },
    async close() {},
  };
}
const run = (client, extra = {}) => collectRoutes({ cfg, client, log: () => {}, ...extra });
const count = (dest) => getDb().prepare('SELECT COUNT(*) AS n FROM snapshot WHERE destination = ?').get(dest).n;

test('응답이 잘려도 180일 × 2~14박을 하나도 빠뜨리지 않는다', async () => {
  // 후쿠오카는 매일 전 체류, 옌타이는 사흘에 한 번 — 잘리는 노선과 안 잘리는 노선
  const api = fakeNaver((j, n, d) => (j.destination === 'YNT' ? d % 12 === 0 : true));
  const r = await run(api);

  const inScope = (dest) => api.truth({ destination: dest })
    .filter((x) => x.stayNights >= 2 && x.stayNights <= 14 && x.departDate <= DATES[180]).length;
  assert.equal(count('FUK'), inScope('FUK'));
  assert.equal(count('YNT'), inScope('YNT'));
  assert.equal(api.jobs.filter((j) => j.destination === 'YNT').length, 1, '안 잘리는 노선은 한 번이면 끝');
  assert.ok(r.planned < 35, `날짜마다 부르면 540회 — 실제 ${r.planned}회`);
  assert.equal(r.remaining, 0);
});

test('두 번째부터는 알아낸 조각을 그대로 써서 호출이 더 준다', async () => {
  const api = fakeNaver((j, n, d) => d % 2 === 0);
  const first = await run(api);
  const rows = count('FUK');
  getDb().exec('DELETE FROM snapshot');
  const second = await run(api, { force: true });
  assert.ok(second.planned < first.planned, `${first.planned} → ${second.planned}`);
  assert.equal(count('FUK'), rows, '호출이 줄어도 받는 양은 같다');
});

test('최근에 받은 노선은 건너뛰고, 실패한 노선은 다시 받는다', async () => {
  const r = await run(fakeNaver(() => false, { fail: (j) => j.destination === 'YNT' }));
  assert.equal(r.failed, 1);
  assert.equal(r.remaining, 1);
  assert.deepEqual(routeQueue(cfg, { mode: 'range' }).due.map((x) => x.destination), ['YNT']);

  await run(fakeNaver(() => false));
  const idle = fakeNaver(() => true);
  assert.equal((await run(idle)).planned, 0);
  assert.equal(idle.jobs.length, 0, '전부 최신이면 한 번도 부르지 않는다');
  assert.equal(routeQueue(cfg, { mode: 'range', now: Date.now() + 13 * 3_600_000 }).due.length, 3, '기한이 지나면 다시 대상');
});

test('예산이 모자라면 남기고, 다음 실행이 안 받은 노선부터 잇는다', async () => {
  const a = fakeNaver(() => false);
  const r = await run(a, { maxCalls: 2 });
  assert.deepEqual(a.jobs.map((j) => j.destination), ['CJU', 'FUK'], '추가 노선이 먼저');
  assert.equal(r.remaining, 1);
  const b = fakeNaver(() => false);
  await run(b, { maxCalls: 1, force: true });
  assert.deepEqual(b.jobs.map((j) => j.destination), ['YNT']);
});

test('연달아 실패하면 차단으로 보고 멈춘다', async () => {
  const many = { ...cfg, destinations: Array.from({ length: 40 }, (_, i) => `X${i}`) };
  const api = fakeNaver(() => false, { fail: () => true });
  const r = await collectRoutes({ cfg: many, client: api, log: () => {} });
  assert.equal(r.blocked, true);
  assert.ok(api.jobs.length <= 10);
});

test('기간을 고르면 그 기간만 받고, 평소 수집이 끝난 것으로 치지 않는다', async () => {
  const [from, to] = [ymd(Date.now() + 40 * DAY), ymd(Date.now() + 60 * DAY)];
  await run(fakeNaver(() => true), { only: 'FUK', from, to });
  const s = getDb().prepare('SELECT MIN(depart_date) AS a, MAX(depart_date) AS b, COUNT(*) AS n FROM snapshot').get();
  assert.deepEqual([s.a, s.b, s.n], [from, to, 21 * 13]);
  assert.equal(routeQueue(cfg, { mode: 'range' }).due.length, 3);
});

test('조각 나누기는 범위를 빈틈없이 덮고 반드시 작아진다', () => {
  const rows = Array.from({ length: 365 }, (_, i) => ({ departDate: ymd(Date.now() + (1 + Math.floor(i / 13)) * DAY), stayNights: 2 + (i % 13) }));
  const parts = splitRange([2, 14], rows, ymd(Date.now()), ymd(Date.now() + 180 * DAY));
  assert.equal(parts[0][0], 2);
  assert.equal(parts.at(-1)[1], 14);
  parts.slice(1).forEach((p, i) => assert.equal(p[0], parts[i][1] + 1));
  assert.deepEqual(splitRange([2, 5], [], '2026-01-01', '2026-06-01'), [[2, 3], [4, 5]], '어림할 게 없으면 반으로');
  assert.deepEqual(tidyPlan([[6, 14, 100], [2, 3, 320], [4, 5, 90]]), [[2, 3, 320], [4, 14, 190]]);
  assert.equal(covers({ rows, truncated: true }, [2, 14], ymd(Date.now() + 180 * DAY)), false);
});

test('자동 수집은 달력 → 격자 → 직항 격자 순으로 하고, 다 최신이면 할 일이 없다', async () => {
  assert.equal(nextWork(cfg).mode, 'calendar');
  await run(fakeNaver(() => false), { mode: 'calendar' });
  assert.equal(nextWork(cfg).mode, 'range');
  await run(fakeNaver(() => false));
  assert.equal(nextWork(cfg).mode, 'direct', '직항 격자는 다른 일을 다 끝낸 뒤에');
  await run(fakeNaver(() => false), { mode: 'direct' });
  const w = nextWork(cfg);
  assert.equal(w.mode, null);
  assert.ok(w.wakeAt > Date.now() + 11 * 3_600_000);
});

test('두 PC 가 나눠 모을 때 — 내 몫이 먼저, 밀린 남의 몫은 주인과 반대 끝에서 거든다', async () => {
  const { setShare, ownerOf } = await import('../src/routescan.js');
  const { markRouteScan } = await import('../src/db.js');
  const many = { ...cfg, destinations: ['FUK', 'YNT', 'NRT', 'KIX', 'BKK', 'TPE', 'HKG', 'SIN', 'DAD', 'CTS', 'OKA', 'MNL'], extraRoutes: [] };
  const routes = allRoutes(many).map((r) => ({ ...r, tripType: 'RT' }));
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const done = (r, min) => markRouteScan('range', r, { ok: true, at: ago(min) });
  try {
    setShare({ index: 0, count: 2 });
    const mine = routes.filter((r) => ownerOf(r) === 'mine');
    const theirs = routes.filter((r) => ownerOf(r) === 'other');
    assert.ok(mine.length && theirs.length, '둘 다 몫이 있다');
    setShare({ index: 1, count: 2 });
    assert.deepEqual(routes.filter((r) => ownerOf(r) === 'mine'), theirs, '상대가 보기엔 그 반대다');
    setShare({ index: 0, count: 2 });

    let q = routeQueue(many, { mode: 'range' });
    assert.equal(q.mine, mine.length);
    assert.deepEqual(q.due.slice(0, mine.length).map((r) => r.destination), mine.map((r) => r.destination), '내 몫부터');
    assert.deepEqual(q.due.slice(mine.length).map((r) => r.destination), theirs.map((r) => r.destination).reverse(), '남의 몫은 주인이 나중에 할 것부터');
    assert.ok(q.due.slice(mine.length).every((r) => r.stolen));

    for (const r of mine) done(r, 5);                     // 내 몫은 방금 끝냈다
    done(theirs[0], 12 * 60 + 10);                        // 받을 때가 10분 지났다 — 주인이 곧 할 것이다
    done(theirs[1], 12 * 60 + 50);                        // 50분 밀렸다 — 거든다
    markRouteScan('range', theirs[2], { ok: false, at: ago(5) });   // 주인이 방금 시도했다 (막혀서 실패)
    q = routeQueue(many, { mode: 'range' });
    assert.equal(q.mine, 0);
    const helping = q.due.map((r) => r.destination);
    assert.ok(helping.includes(theirs[1].destination));
    assert.ok(!helping.includes(theirs[0].destination), '갓 밀린 것은 주인에게 맡긴다');
    assert.ok(!helping.includes(theirs[2].destination), '주인이 방금 손댄 것은 건드리지 않는다');
    assert.ok(q.nextDueAt > Date.now() && q.nextDueAt < Date.now() + 31 * 60_000, '갓 밀린 것도 30분 뒤엔 거든다');
    assert.equal(nextWork(many, Date.now(), { skip: ['calendar', 'direct'] }).help, true, '내 몫이 없을 때만 거든다');

    setShare({ index: -1, count: 2, standby: true });
    assert.equal(routeQueue(many, { mode: 'range' }).due.length, 0, '같은 인터넷이라 대기 중인 PC 는 거들지 않는다');
    assert.equal(routeQueue(many, { mode: 'range', force: true }).due.length, routes.length, '사람이 시킨 수집은 몫과 상관없다');
  } finally {
    setShare({});
  }
});

test('김포-제주가 인천발과 섞이지 않고 함께 비교된다', () => {
  const real = loadConfig();
  assert.ok(allRoutes(real).some((r) => r.origin === 'GMP' && r.destination === 'CJU'));
  assert.equal(originFor(real, 'CJU'), 'GMP');
  assert.equal(originFor(real, 'FUK'), 'ICN');

  const put = (origin, destination, price) => insertSnapshot({
    origin, destination, price, tripType: 'RT', currency: 'KRW', source: 'naver',
    capturedAt: new Date().toISOString(), capturedDate: ymd(Date.now()),
    departDate: ymd(Date.now() + 30 * DAY), returnDate: ymd(Date.now() + 33 * DAY), stayNights: 3, daysAhead: 30,
  });
  put('GMP', 'CJU', 63_000);
  put('ICN', 'CJU', 90_000);
  put('ICN', 'FUK', 250_000);

  const { rows } = computeDeals({ tripType: 'RT' });
  const cju = rows.find((r) => r.origin === 'GMP' && r.destination === 'CJU');
  assert.equal(cju.price, 63_000);
  assert.equal(cju.region, '국내');
  assert.equal(cju.originName, '김포');
  assert.ok(Math.abs(cju.km - 451) < 10, `김포-제주 ≈ 451km (실제 ${cju.km})`);
  assert.equal(rows.length, 3);
  assert.equal(routeMatrix('CJU').best.price, 63_000, '출발지를 안 주면 설정된 김포발');
  assert.equal(routeMatrix('CJU', 'RT', { origin: 'ICN' }).best.price, 90_000);
});

test('일반가 확인 — 저장값이 싼 표부터, 더 싼 후보가 없을 때까지만', async () => {
  await run(fakeNaver((j, n, d) => d < 20));      // 저장값은 100,000 + 날짜*10 + 박
  const api = {
    asked: [],
    async liveGeneral(t) {
      this.asked.push(t.destination);
      if (t.destination === 'YNT') throw new Error('검색이 끝나지 않음');
      return { general: t.destination === 'FUK' ? 100_000 : 150_000 + this.asked.length };
    },
    async historyBatch() {
      return [{ history: Array.from({ length: 13 }, (_, i) => ({ date: ymd(Date.now() - i * DAY), price: 200_000 })) }];
    },
    async close() {},
  };
  const opts = { ...cfg, judge: { pastDays: 180, minDays: 10 }, live: { refreshHours: 24, maxTries: 3, routesPerRun: 25 } };
  const r = await collectVerify({ cfg: opts, client: api, log: () => {} });
  const asked = (d) => api.asked.filter((x) => x === d).length;
  assert.equal(asked('FUK'), 1, '첫 표의 일반가가 나머지 저장값보다 싸면 더 볼 것 없다');
  assert.equal(asked('CJU'), 3, '후보가 남아도 세 번까지만');
  assert.equal(r.routes, 2);
  assert.equal(r.failed, 1);

  const fuk = computeDeals({ tripType: 'RT' }).rows.find((x) => x.destination === 'FUK');
  assert.equal(fuk.price, 100_000, '오늘 값은 그래프가 아니라 직접 확인한 값');
  assert.equal(fuk.pastDays, 12);
  assert.equal(fuk.verdict, '기록상 최저');
  assert.deepEqual(verifyQueue(opts).due.map((x) => x.destination), ['YNT'], '실패한 노선만 다시 확인한다');
});

test('1박 2일은 다녀올 수 있는 항공편만 인정한다', async () => {
  const { bestOvernight, overnightRoute, stayRange } = await import('../src/overnight.js');
  const rules = { stayNights: [1, 2, 14], overnight: { maxFlightHours: 4.5, minGroundHours: 18 } };
  assert.ok(overnightRoute(rules, { origin: 'ICN', destination: 'FUK' }));
  assert.ok(!overnightRoute(rules, { origin: 'ICN', destination: 'BKK' }));
  assert.deepEqual(stayRange(rules, { origin: 'ICN', destination: 'FUK' }), [1, 14]);
  assert.deepEqual(stayRange(rules, { origin: 'ICN', destination: 'CDG' }), [2, 14]);

  const late = { fare: 100, out: ['202703031755', '202703031930'], back: ['202703041300', '202703041430'], flights: [] };   // 현지 17.5시간
  const red = { fare: 90, out: ['202703030900', '202703031100'], back: ['202703042330', '202703050110'], flights: [] };      // 모레 새벽에 도착
  const good = { fare: 120, out: ['202703030630', '202703030755'], back: ['202703041300', '202703041430'], flights: [] };
  const best = bestOvernight([late, red, good], '2027-03-04', rules);
  assert.equal(best.fare, 120);
  assert.equal(best.ground, 29.1);
  assert.equal(bestOvernight([late, red], '2027-03-04', rules), null);
});

test('국내선은 편도끼리 짝지어 1박을 만든다', async () => {
  const { pairUp } = await import('../src/sources/naver.js');
  const f = (no, fare, at) => ({ no, fare, at });
  const pairs = pairUp(
    [f('A1', 50, ['202701120700', '202701120810']), f('A1', 40, ['202701120700', '202701120810']), f('A2', 30, ['202701122100', '202701122210'])],
    [f('B1', 20, ['202701131900', '202701132010'])],
  );
  assert.deepEqual(pairs.map((p) => p.fare).sort(), [50, 60], '같은 항공편은 싼 운임 하나만');
});

test('쉬는 동안에는 저장값 묶음 대신 검색을 돌린다', () => {
  assert.notEqual(nextWork(cfg, Date.now() + 48 * 3_600_000).mode, 'verify');
  assert.ok(['verify', 'overnight', null].includes(nextWork(cfg, Date.now() + 48 * 3_600_000, { skip: ['calendar', 'range', 'direct'] }).mode));
});

test('직항만 — 직항 격자끼리 비교하고, 확인한 직항 일반가를 쓴다', async () => {
  const day = (d) => ymd(Date.now() + d * DAY);
  const t = (dest, d) => ({ origin: 'ICN', destination: dest, tripType: 'RT', departDate: day(d), returnDate: day(d + 3), stayNights: 3, daysAhead: d, currency: 'KRW', source: 'naver', capturedAt: new Date().toISOString(), capturedDate: day(0) });
  for (let d = 20; d < 40; d++) {
    insertSnapshot({ ...t('FUK', d), price: 200_000 + d, stops: d === 30 ? 1 : 0 });
    insertDirect({ ...t('FUK', d), price: 300_000 + d });
    insertSnapshot({ ...t('YNT', d), price: 250_000 + d, stops: 1 });          // 연태는 직항이 없다
  }
  // 30일 뒤 표: 제일 싸지만 경유. 확인해 보니 같은 날 직항 일반가는 32만
  saveLiveFare(t('FUK', 30), { general: 150_000, stops: [1, 0], direct: 320_000, checkedAt: new Date().toISOString() });
  saveLiveFare(t('FUK', 21), { general: 301_000, stops: [0, 0], direct: 301_000, checkedAt: new Date().toISOString() });

  const all = computeDeals({ tripType: 'RT' }).rows.find((r) => r.destination === 'FUK');
  assert.equal(all.price, 150_000);
  assert.deepEqual(all.stops, [1, 0]);
  assert.equal(all.direct, 320_000, '같은 날 직항 일반가도 함께 안다');

  const ns = computeDeals({ tripType: 'RT', nonstop: true }).rows;
  assert.deepEqual(ns.map((r) => r.destination), ['FUK'], '직항이 없는 곳은 빠진다');
  assert.equal(ns[0].price, 301_000, '확인한 직항 일반가');
  assert.deepEqual(ns[0].stops, [0, 0]);
  assert.ok(ns[0].nonstop && ns[0].advice !== '지금 사기 좋음', '직항은 지난 기록이 없어 최고 판정까지는 주지 않는다');

  const m = routeMatrix('FUK', 'RT', { origin: 'ICN' });
  const cell = m.cells.find((c) => c.departDate === day(30));
  assert.deepEqual(cell.stops, [1, 0]);
  assert.equal(cell.direct, 320_000);
  assert.equal(m.cells.find((c) => c.departDate === day(25)).outStops, 0, '확인 전 칸은 가는 편 경유만 안다');
  assert.equal(m.cells.find((c) => c.departDate === day(25)).direct, 300_025, '그날 직항 격자 값');
  assert.ok(routeMatrix('FUK', 'RT', { origin: 'ICN', nonstop: true }).cells.every((c) => c.price >= 300_000));

  // 사이트 자료로 싸도 같은 답
  const { pack, unpack } = await import('../src/bundle.js');
  const { latestCells } = await import('../src/analyze.js');
  const { liveFares, partnerFares } = await import('../src/db.js');
  const b = JSON.parse(JSON.stringify(pack({ cfg, cells: latestCells(['ICN'], null, 3), direct: latestCells(['ICN'], null, 3, true), live: liveFares(''), partner: partnerFares(''), history: [] })));
  const store = unpack(b);
  assert.equal(store.cells(['ICN'], 'FUK', 3, true).length, 20);
  assert.equal(store.cells(['ICN'], 'FUK', 3).find((c) => c.depart_date === day(30)).stops, 1);
  const l = store.live('').get(['ICN', 'FUK', 'RT', day(30), day(33)].join('|'));
  assert.deepEqual([l.stops, l.direct], [[1, 0], 320_000]);
});
