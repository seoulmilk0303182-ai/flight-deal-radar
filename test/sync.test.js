// 빈 DB 로 처음 붙는 클라우드 수집기가 화면 자료로 지난 가격·확인한 값·수집 시각을 채우는지
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';

const DB = join(tmpdir(), `fdr-sync-${process.pid}.db`);
process.env.FDR_DB = DB;
process.env.FDR_SITE_URL = '';

const { getDb, applyOps, pastFares, liveFares, getRouteScans } = await import('../src/db.js');
const { pack } = await import('../src/bundle.js');
const { bundleOps } = await import('../src/sync.js');

process.on('exit', () => { try { getDb().close(); rmSync(DB, { force: true }); } catch {} });

test('화면 자료를 DB 기록으로 되돌린다 — 지난 가격 · 확인한 일반가 · 노선별 수집 시각', () => {
  const ymd = (d) => new Date(Date.now() + d * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  const cell = { origin: 'ICN', destination: 'FUK', trip_type: 'RT', depart_date: ymd(30), return_date: ymd(33), stay_nights: 3, days_ahead: 30, price: 200_000, captured_date: ymd(0), stops: 0 };
  const key = `ICN|FUK|RT|${ymd(30)}|${ymd(33)}`;
  const checkedAt = new Date().toISOString();
  const b = JSON.parse(JSON.stringify(pack({
    cfg: { origin: 'ICN', currency: 'KRW' },
    cells: [cell],
    live: new Map([[key, { general: 210_000, checkedAt, trip: null, stops: [0, 0], direct: 210_000 }]]),
    partner: new Map(),
    history: [-40, -20, -3].map((d, i) => ({ origin: 'ICN', destination: 'FUK', trip_type: 'RT', depart_date: ymd(30), return_date: ymd(33), date: ymd(d), price: 250_000 - i * 10_000 })),
    scans: [['range', 'ICN|FUK|RT', checkedAt, checkedAt, [[2, 14, 300]]]],
  })));

  applyOps(bundleOps(b));
  const t = { origin: 'ICN', destination: 'FUK', tripType: 'RT', departDate: ymd(30), returnDate: ymd(33) };
  const past = pastFares(t, { since: ymd(-60), before: ymd(1) });
  assert.deepEqual(past.slice(0, 3).map((p) => p.price), [250_000, 240_000, 230_000], '30일보다 오래된 지난 가격도 들어온다');
  assert.equal(liveFares(ymd(-1)).get(key).general, 210_000);
  assert.deepEqual(liveFares(ymd(-1)).get(key).stops, [0, 0]);
  const scan = getRouteScans('range').get('ICN|FUK|RT');
  assert.equal(scan.completedAt, checkedAt, '방금 받은 노선을 또 받지 않게 수집 시각도 들어온다');
  assert.deepEqual(scan.plan, [[2, 14, 300]]);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 0, '받은 것을 다시 올리지 않는다');
});
