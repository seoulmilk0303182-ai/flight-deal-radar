// 칸마다 언제 받은 값인지 — 이번 수집에서 받았나, 지난번보다 올랐나, 사이트 자료로 풀어도 같은가.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';

const DB = join(tmpdir(), `fdr-fresh-${process.pid}.db`);
process.env.FDR_DB = DB;
process.env.TRAVELPAYOUTS_TOKEN = '';
process.env.FDR_SITE_URL = '';

const { insertSnapshot, saveLiveFare, markRouteScan, prevListedPrices, allRouteScans, liveFares, getDb } = await import('../src/db.js');
const { ymd, addDays } = await import('../src/collect.js');
const { computeDeals, routeMatrix, latestCells, useStore } = await import('../src/analyze.js');
const { loadConfig } = await import('../src/config.js');
const { pack, unpack, FORMAT } = await import('../src/bundle.js');

process.on('exit', () => { try { rmSync(DB, { force: true }); } catch {} });

const TODAY = ymd(new Date());
const daysFrom = (n) => ymd(addDays(new Date(), n));
const ret = (d, n) => ymd(addDays(`${d}T00:00:00Z`, n));
const DEP = daysFrom(40);
const DEP2 = daysFrom(45);

function put({ departDate, stayNights, price, capturedDate = TODAY }) {
  insertSnapshot({
    origin: 'ICN', destination: 'NRT', tripType: 'RT', currency: 'KRW', source: 'naver',
    capturedAt: `${capturedDate}T00:00:00Z`, capturedDate, departDate, returnDate: ret(departDate, stayNights),
    stayNights, daysAhead: 40, price,
  });
}

getDb();
// 3박: 이틀 전 30만 → 오늘 28만 (내림)
put({ departDate: DEP, stayNights: 3, price: 300_000, capturedDate: daysFrom(-2) });
put({ departDate: DEP, stayNights: 3, price: 280_000 });
// 4박: 어제만 받고 오늘은 못 받음 (지난 값)
put({ departDate: DEP, stayNights: 4, price: 260_000, capturedDate: daysFrom(-1) });
// 5박: 오늘 처음 받음
put({ departDate: DEP, stayNights: 5, price: 270_000 });
// 다른 날 3박: 어제 31만 → 오늘 30만, 확인한 일반가는 35만
put({ departDate: DEP2, stayNights: 3, price: 310_000, capturedDate: daysFrom(-1) });
put({ departDate: DEP2, stayNights: 3, price: 300_000 });
saveLiveFare({ origin: 'ICN', destination: 'NRT', tripType: 'RT', departDate: DEP2, returnDate: ret(DEP2, 3) }, { general: 350_000, checkedAt: new Date().toISOString() });
const SCANNED = new Date(Date.now() - 3 * 3_600_000).toISOString();
markRouteScan('range', { origin: 'ICN', destination: 'NRT', tripType: 'RT' }, { ok: true, at: SCANNED });
markRouteScan('verify', { origin: 'ICN', destination: 'NRT', tripType: 'RT' }, { ok: true });   // 확인 검색은 수집 시각으로 치지 않는다

const cellOf = (m, dep, n) => m.cells.find((c) => c.departDate === dep && c.stayNights === n);

/** PC 와 사이트가 같은 답을 내야 하는 부분 */
function checkMatrix(m) {
  assert.equal(m.routeAsOf, TODAY);
  assert.equal(m.scannedAt, SCANNED, '날짜별 가격을 다 받은 시각');

  const down = cellOf(m, DEP, 3);
  assert.deepEqual([down.status, down.prevPrice, down.changed], ['fresh', 300_000, -20_000], '지난 수집보다 2만원 내림');

  const old = cellOf(m, DEP, 4);
  assert.equal(old.status, 'stale', '최근 수집에서 다시 받지 못한 칸');
  assert.equal(old.changed, null, '지난 값은 올랐다 내렸다 하지 않는다');

  const first = cellOf(m, DEP, 5);
  assert.deepEqual([first.status, first.prevPrice, first.changed], ['fresh', null, null], '처음 받은 값');

  const checked = cellOf(m, DEP2, 3);
  assert.equal(checked.price, 350_000, '확인한 표는 일반가를 보여준다');
  assert.equal(checked.listedPrice, 300_000);
  assert.equal(checked.changed, -10_000, '지난 수집과는 저장값끼리 견준다');
  assert.ok(checked.verified && checked.checkedAt);
}

test('격자 칸마다 이번 수집에서 받았는지, 지난 수집보다 올랐는지 알려 준다', () => {
  checkMatrix(routeMatrix('NRT', 'RT', { origin: 'ICN', departFrom: DEP, departTo: DEP2 }));
  const prev = prevListedPrices(['ICN'], 'NRT');
  assert.equal(prev.size, 2, '앞선 수집이 있는 표만');
  assert.deepEqual(prevListedPrices(['ICN']), prev, '목적지를 안 줘도 같은 값');
});

test('표의 줄에도 노선을 마지막으로 받은 시각이 붙는다', () => {
  const row = computeDeals({ tripType: 'RT' }).rows.find((r) => r.destination === 'NRT');
  assert.equal(row.collectedAt, SCANNED);
});

// 이 시험은 계산기를 사이트 자료로 바꿔 끼우므로 맨 끝에 둔다.
test('사이트 자료로 싸고 풀어도 같은 답 — 지난 수집 값이 없는 옛 자료도 풀린다', () => {
  const cfg = loadConfig();
  const parts = {
    cfg, cells: latestCells(['ICN'], null, cfg.freshnessDays ?? 3), live: liveFares('0000'),
    partner: new Map(), history: [], scans: allRouteScans(),
  };
  const b = JSON.parse(JSON.stringify(pack({ ...parts, prev: prevListedPrices(['ICN']) })));
  assert.equal(b.v, FORMAT);
  assert.ok(b.routes[0].pp.includes(300_000));
  useStore(unpack(b));
  checkMatrix(routeMatrix('NRT', 'RT', { origin: 'ICN', departFrom: DEP, departTo: DEP2 }));

  const old = JSON.parse(JSON.stringify(pack(parts)));
  assert.equal(old.routes[0].pp, undefined, 'prev 를 안 주면 싣지 않는다');
  useStore(unpack(old));
  const m = routeMatrix('NRT', 'RT', { origin: 'ICN', departFrom: DEP, departTo: DEP2 });
  assert.deepEqual([cellOf(m, DEP, 3).status, cellOf(m, DEP, 3).prevPrice, cellOf(m, DEP, 3).changed], ['fresh', null, null]);
  assert.equal(cellOf(m, DEP, 4).status, 'stale');
});
