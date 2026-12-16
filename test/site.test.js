// 여러 PC → 사이트 → 브라우저. 사이트 서버 코드(cloud/worker.js)를 그대로 돌려 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import worker, { shareOf } from '../cloud/worker.js';
import { localEnv } from '../cloud/local.mjs';

const KEY = 'test-upload-key';
const dir = mkdtempSync(join(tmpdir(), 'fdr-site-'));
const env = localEnv({ UPLOAD_KEY: KEY, VIEW_PASSWORD: 'test-view' });
let ip = '203.0.113.1';
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const r = await worker.fetch(new Request(`http://x${req.url}`, { method: req.method, headers: { ...req.headers, 'cf-connecting-ip': ip }, body: chunks.length ? Buffer.concat(chunks) : undefined }), env);
  res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${server.address().port}`;
process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });

/** PC 한 대 — DB 가 따로인 별도 프로세스에서 code 를 돌리고 마지막에 찍은 JSON 을 받는다 */
const pc = (name, code, siteUrl = SITE) => new Promise((resolve, reject) => {
  const p = spawn(process.execPath, ['--input-type=module', '-e', `
    const { insertSnapshot, saveLiveFare, saveGeneralHistory, markRouteScan, getDb, outboxBatch, setSync, getSync } = await import('./src/db.js');
    const { computeDeals } = await import('./src/analyze.js');
    const { SiteSync } = await import('./src/sync.js');
    const ymd = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
    const put = (destination, days, stay, price) => insertSnapshot({ capturedAt: new Date().toISOString(), capturedDate: ymd(0), origin: 'ICN', destination, tripType: 'RT',
      departDate: ymd(days), returnDate: ymd(days + stay), daysAhead: days, stayNights: stay, price, currency: 'KRW', source: 'naver:range' });
    const ticket = (destination, days, stay) => ({ origin: 'ICN', destination, tripType: 'RT', departDate: ymd(days), returnDate: ymd(days + stay) });
    const sync = new SiteSync({ device: '${name}', publishMinutes: 0, log: () => {} });
    const price = (d) => { const r = computeDeals({ tripType: 'RT' }).rows.find((x) => x.destination === d); return r ? [r.price, r.verified] : null; };
    let out; ${code}
    console.log(JSON.stringify(out ?? null)); process.exit();`], {
    cwd: new URL('..', import.meta.url), env: { ...process.env, FDR_DB: join(dir, `${name}.db`), FDR_SITE_URL: siteUrl, FDR_UPLOAD_KEY: KEY, TRAVELPAYOUTS_TOKEN: '' },
  });
  let so = ''; let se = '';
  p.stdout.on('data', (d) => { so += d; }); p.stderr.on('data', (d) => { se += d; });
  p.on('close', () => { try { resolve(JSON.parse(so.trim().split('\n').at(-1))); } catch { reject(new Error(se || so)); } });
});
const get = (path, headers = {}) => fetch(SITE + path, { headers });

test('한 PC 가 모은 것이 다른 PC 와 사이트에 합쳐진다', async () => {
  const a = await pc('A', `put('NRT', 30, 3, 300000); put('NRT', 31, 3, 280000); saveLiveFare(ticket('NRT', 31, 3), { general: 310000, checkedAt: new Date().toISOString() });
    markRouteScan('range', { origin: 'ICN', destination: 'NRT', tripType: 'RT' }, { ok: true, plan: [[1, 14, 2]] });
    out = { s: await sync.run(), left: outboxBatch(9).length };`);
  assert.equal(a.s.error, null);
  assert.equal(a.left, 0, '올린 것은 편지함에서 지운다');

  ip = '198.51.100.7';
  const b = await pc('B', `put('BKK', 40, 4, 400000); const s = await sync.run();
    out = { s, nrt: price('NRT'), scan: getDb().prepare("SELECT completed_at FROM route_scan WHERE destination = 'NRT'").get(), left: outboxBatch(9).length };`);
  assert.equal(b.s.error, null);
  assert.deepEqual(b.nrt, [310000, true], 'A 가 확인한 일반가가 B 에도 있다');
  assert.ok(b.scan.completed_at, 'A 가 방금 받은 노선은 B 도 받은 것으로 안다');
  assert.equal(b.left, 0, '받은 것을 되돌려 올리지 않는다');
  assert.equal(b.s.share.count, 2, '다른 인터넷이면 둘이 나눠 맡는다');

  ip = '203.0.113.1';
  const a2 = await pc('A', "await sync.run(); out = price('BKK');");
  assert.deepEqual(a2, [400000, false]);
});

test('사이트는 비밀번호를 넣은 사람에게만 자료를 준다', async () => {
  assert.equal((await get('/api/data')).status, 401);
  assert.equal((await get('/api/state')).status, 401);
  assert.equal((await get('/api/data', { Cookie: `view=${'0'.repeat(64)}` })).status, 401);
  const login = (password) => fetch(`${SITE}/api/login`, { method: 'POST', body: JSON.stringify({ password }) });
  assert.equal((await login('틀림')).status, 401);
  const cookie = (await login('test-view')).headers.get('set-cookie').split(';')[0];
  const r = await get('/api/data', { Cookie: cookie });
  const b = JSON.parse(gunzipSync(Buffer.from(await r.arrayBuffer())));
  assert.deepEqual(b.routes.map((x) => x.key).sort(), ['ICN|BKK|RT', 'ICN|NRT|RT'], '두 PC 의 노선이 다 있다');
  assert.equal((await get('/api/data', { Cookie: cookie, 'If-None-Match': r.headers.get('etag') })).status, 304, '안 바뀌었으면 다시 보내지 않는다');

  const noPassword = { ...env, VIEW_PASSWORD: undefined };
  assert.equal((await worker.fetch(new Request('http://x/api/data'), noPassword)).status, 401, '비밀번호를 안 정했으면 열지 않는다');
});

test('올리기 열쇠가 없으면 올릴 수 없다', async () => {
  for (const path of ['/api/push', '/api/hello', '/api/publish']) {
    assert.equal((await fetch(SITE + path, { method: 'POST', body: '{}' })).status, 401);
    assert.equal((await fetch(SITE + path, { method: 'POST', body: '{}', headers: { Authorization: 'Bearer test-view' } })).status, 401, '보는 비밀번호로는 못 올린다');
  }
  assert.equal((await get('/api/batch/1')).status, 401);
});

test('사이트가 꺼져 있으면 보관했다가 나중에 올린다', async () => {
  const c = await pc('C', `setSync('seeded', 'http://127.0.0.1:9'); put('CDG', 50, 7, 900000); out = { error: (await sync.run()).error, left: outboxBatch(9).length };`, 'http://127.0.0.1:9');
  assert.ok(c.error);
  assert.equal(c.left, 1);
});

test('같은 표는 나중에 확인한 값이 이긴다 — 어느 PC 것을 먼저 받든', async () => {
  const r = await pc('D', `const { applyOps } = await import('./src/db.js'); put('HKG', 20, 3, 200000);
    const old = ['l', ticket('HKG', 20, 3), { general: 250000, checkedAt: new Date(Date.now() - 3600000).toISOString() }];
    const now = ['l', ticket('HKG', 20, 3), { general: 230000, checkedAt: new Date().toISOString() }];
    applyOps([now, old, ['새종류', 1]]); out = [price('HKG'), outboxBatch(9).length];`);
  assert.deepEqual(r, [[230000, true], 1], '받은 기록은 다시 적지 않고, 모르는 종류는 건너뛴다');
});

test('몫 나누기 — 같은 인터넷은 한 대만, 꺼진 PC 의 몫은 남은 PC 가', async () => {
  const d = (id, net, auto = 1, partner = 0) => ({ id, net, auto, partner });
  const home = [d('a', '집'), d('b', '집', 1, 1), d('c', '회사')];
  assert.deepEqual(shareOf(home, 'a'), { index: 0, count: 2, standby: false, partner: false });
  assert.deepEqual(shareOf(home, 'b'), { index: -1, count: 2, standby: true, partner: true });
  assert.deepEqual(shareOf(home, 'c'), { index: 1, count: 2, standby: false, partner: false });
  assert.equal(shareOf(home.slice(1), 'b').index, 0, 'a 가 꺼지면 b 가 이어받는다');
  assert.deepEqual(shareOf([d('a', '집', 0)], 'a'), { index: -1, count: 1, standby: false, partner: false }, '자동 수집을 끈 PC 는 맡지 않는다');

  const { inShare } = await import('../src/routescan.js');
  const { loadConfig, allRoutes } = await import('../src/config.js');
  const routes = allRoutes(loadConfig());
  for (const count of [1, 2, 3]) {
    const sizes = Array.from({ length: count }, (_, index) => routes.filter((r) => inShare(r, { index, count })).length);
    assert.equal(sizes.reduce((x, y) => x + y), routes.length, '빠지거나 겹치는 노선이 없다');
    assert.ok(Math.min(...sizes) > routes.length / count * 0.7, `고르게 나뉜다 (${sizes})`);
  }
});

test('수집 도구 — 승인 없이 바로 올리고, 주인이 내보내면 막힌다', async () => {
  const token = 'ab'.repeat(32);
  const as = (key, path, o = {}) => fetch(SITE + path, { ...o, headers: { Authorization: `Bearer ${key}` } });
  const post = (key, path, body) => as(key, path, { method: 'POST', body: JSON.stringify(body) });
  assert.equal((await post(token, '/api/hello', { auto: true })).status, 401, '등록 전에는 못 쓴다');
  assert.equal((await post('short', '/api/join', { name: 'x' })).status, 400);
  assert.equal((await post(token, '/api/join', { name: '  ' })).status, 400, '이름이 있어야 한다');
  const j = await (await post(token, '/api/join', { name: '거실 <b>노트북</b>' })).json();
  assert.equal(j.state, 'ok', '승인 없이 바로 받는다');

  // 바로 올릴 수 있고, 수집에 필요한 자료도 받는다
  const data = await as(token, '/api/data');
  assert.equal(data.status, 200, '비밀번호가 걸린 사이트라도 수집에 필요한 자료는 받는다');
  assert.ok(Number(data.headers.get('x-through')) > 0);
  const b = JSON.parse(gunzipSync(Buffer.from(await data.arrayBuffer())));
  assert.ok(b.scans.some(([scope, key]) => scope === 'range' && key === 'ICN|NRT|RT'), '어느 노선을 방금 받았는지 함께 온다');

  // 주인 화면에는 바로 '모으는 PC' 로 뜬다
  const { members } = await (await as(KEY, '/api/members')).json();
  const me = members.find((m) => m.code === j.code);
  assert.deepEqual([me.name, me.ok], ['거실 <b>노트북</b>', true]);
  assert.equal((await as(token, '/api/members')).status, 403, '올리는 PC 가 남을 관리할 수는 없다');

  const h = await (await post(token, '/api/hello', { device: 'A', name: 'A', auto: true, after: 0 })).json();
  assert.ok(h.devices.every((d) => d.name === ''), '남의 PC 이름은 주인만 본다');
  assert.equal(h.batches.some((x) => x.mine), false, '다른 PC 인 척할 수 없다');
  await post(token, '/api/publish?through=999999999&v=1', {});
  const { id: head } = await env.DB.prepare('SELECT MAX(id) AS id FROM batch').first();
  assert.equal(JSON.parse((await env.DB.prepare("SELECT v FROM site WHERE k = 'bundle'").first()).v).through, head, '없는 번호로 뒤의 자료를 막을 수 없다');

  // 주인이 내보내면 바로 막히고, 다시 등록해도 막혀 있다
  await post(KEY, '/api/members', { id: me.id, ok: false });
  assert.equal((await post(token, '/api/push', {})).status, 401);
  assert.equal((await (await post(token, '/api/join', {})).json()).state, 'no');

  // 한 인터넷에서 끝없이 늘릴 수는 없다 (8대까지)
  for (let i = 0; i < 8; i++) assert.equal((await post((10 + i).toString().repeat(32), '/api/join', { name: 'x' })).status, 200);
  assert.equal((await post('99'.repeat(32), '/api/join', { name: 'x' })).status, 429, '한 곳에서 끝없이 늘릴 수 없다');
});

test('이상한 기록은 받지 않는다', async () => {
  const { validOp, parseOps } = await import('../src/ops.js');
  const t = { origin: 'ICN', destination: 'NRT', tripType: 'RT', departDate: '2027-03-01', returnDate: '2027-03-04' };
  const now = new Date().toISOString();
  assert.ok(validOp(['l', t, { general: 300000, checkedAt: now }]));
  assert.ok(!validOp(['l', t, { general: 300000, checkedAt: '2099-01-01T00:00:00.000Z' }]), '먼 미래로 찍으면 영영 안 지워진다');
  assert.ok(!validOp(['l', t, { general: 1, checkedAt: now }]));
  assert.ok(!validOp(['l', { ...t, destination: '<img' }, { general: 300000, checkedAt: now }]));
  assert.ok(!validOp(['l', t, { general: 300000, checkedAt: now, trip: { out: ['<b>', 'x'], back: [], ground: 20 } }]));
  assert.ok(!validOp(['r', 'range', { ...t }, { ok: true, at: '2099-01-01T00:00:00.000Z' }]));
  assert.ok(!validOp(null) && !validOp(['모름', 1]));
  assert.equal(parseOps(`망가진 줄\n${JSON.stringify(['l', t, { general: 300000, checkedAt: now }])}\n[]`).length, 1);
});

test('묶음 하나가 망가져도 그 뒤의 것을 받는다', async () => {
  const bad = await fetch(`${SITE}/api/push`, { method: 'POST', body: '압축이 아님', headers: { Authorization: `Bearer ${KEY}`, 'X-Device': 'Z' } });
  assert.equal(bad.status, 200);
  await pc('E', "put('SIN', 60, 5, 500000); out = await sync.run();");
  const a = await pc('A', "const s = await sync.run(); out = [s.error, price('SIN')];");
  assert.deepEqual(a, [null, [500000, false]]);
});

test.after(() => server.close());
