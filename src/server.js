// 로컬 대시보드 서버 (의존성 없음).
//   node src/server.js   →  http://localhost:5137
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { loadConfig, allRoutes, ROOT } from './config.js';
import { routeHistory } from './analyze.js';
import { getDb, dbVersion, lastRun, usageThisMonth } from './db.js';
import { collect } from './collect.js';
import { AutoCollector } from './autocollect.js';
import { answer, BadRequest } from './api.js';
import { SiteSync } from './sync.js';
import { setShare } from './routescan.js';
import { partnerToken } from './sources/travelpayouts.js';
import { networkInterfaces } from 'node:os';

const cfg = loadConfig();
const PUBLIC = resolve(ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const json = (res, code, body) => {
  const s = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(s);
};

// 화면이 4초마다 상태를 묻는데, 아래 집계는 DB 전체를 훑는다. 바뀐 게 없으면 다시 세지 않는다.
let statsCache = { key: null, value: null };
function dbStats() {
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  const key = `${today}|${dbVersion()}`;
  if (statsCache.key === key) return statsCache.value;
  const db = getDb();
  const counts = db.prepare(
    `SELECT COUNT(*) AS rows, COUNT(DISTINCT captured_date) AS days,
            MIN(captured_date) AS first_day, MAX(captured_date) AS last_day,
            COUNT(DISTINCT destination) AS destinations
       FROM snapshot`,
  ).get();
  const bySource = db.prepare(
    `SELECT source, COUNT(*) AS n FROM snapshot GROUP BY source`,
  ).all();
  // 같은 날 같은 조합을 다시 받으면 덮어쓰므로 누적 행은 안 늘어난다.
  // 그래서 "오늘 몇 조합이 갱신됐는지" 를 따로 보여준다.
  const todayStats = db.prepare(`
    SELECT COUNT(*) AS combos, COUNT(DISTINCT destination) AS destinations
      FROM snapshot WHERE captured_date = ?
  `).get(today);
  statsCache = { key, value: { counts, bySource, today, todayStats } };
  return statsCache.value;
}

/** 체류 범위 (박). 한쪽만 줘도 된다. */
const staysOf = (url) => Object.fromEntries(['stayMin', 'stayMax'].map((k) => [k, Number(url.searchParams.get(k)) || null]));

/** 상세 조회의 출발지. 생략하면 목적지를 보고 정한다. */
const originOf = (url) => url.searchParams.get('origin')?.toUpperCase() || null;

// 여러 사람이 같은 화면을 볼 때, 각자 "지금 수집" 을 누르면 차단만 앞당긴다.
// FDR_READONLY=1 로 띄우면 보기만 되고 수집은 이 PC 에서만 조작한다.
const READONLY = process.env.FDR_READONLY === '1';

// 남에게 줄 주소를 따로 띄울 때 쓴다. 수집기는 이미 본 서버에서 돌고 있으므로
// 여기서 또 돌리면 같은 IP 예산을 둘이 나눠 쓰다 차단만 앞당긴다.
// 같은 DB 파일을 읽기만 하므로(WAL — 쓰기 하나 + 읽기 여럿) 안전하다.
const NO_AUTO = process.env.FDR_NO_AUTO === '1';

let collecting = false;
let progress = null;    // { done, total, rows, failed, etaSec, mode }
let lastResult = null;  // 마지막 수집 결과 — 화면에서 "무엇이 바뀌었는지" 보여준다

// 평소에 조금씩 모아두는 백그라운드 수집기. 몰아 받으면 차단되므로 이쪽이 기본이다.
const auto = new AutoCollector();
auto.isBusy = () => collecting;

// 사이트 주소를 넣었으면 다른 PC 들과 기록을 합치고 노선을 나눠 맡는다 (sync.js).
let starting = true;
let lastShare = null;
const site = new SiteSync({
  isCollecting: () => (starting ? Boolean(cfg.auto?.enabled) : auto.on),
  onShare: (s) => {
    setShare(s);
    if (JSON.stringify(s) !== lastShare) auto.wake();     // 몫이 바뀌면 쉬다가도 바로 할 일을 다시 본다
    lastShare = JSON.stringify(s);
  },
});
if (!NO_AUTO && site.state.on) {
  // 남이 방금 모은 것을 또 모으지 않도록, 한 번 들러 몫을 받은 뒤에 수집을 시작한다.
  site.run().then(() => { starting = false; if (cfg.auto?.enabled) auto.start(); });
  setInterval(() => site.run(), 10 * 60_000).unref();
} else if (cfg.auto?.enabled && !NO_AUTO) auto.start();

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  try {
    const answered = p.startsWith('/api/') && answer(p, url.searchParams);
    if (answered) return json(res, 200, answered);

    if (p.startsWith('/api/route/')) {
      const [, , , dest, tt] = p.split('/');
      if (!dest) return json(res, 400, { error: '목적지 코드가 필요합니다' });
      return json(res, 200, routeHistory(dest.toUpperCase(), (tt ?? 'RT').toUpperCase(), { origin: originOf(url) }));
    }

    if (p === '/api/status') {
      const { counts, bySource, today, todayStats } = dbStats();
      return json(res, 200, {
        pid: process.pid,            // npm run stop 이 어느 프로세스를 끌지 아는 데 쓴다
        config: {
          origin: cfg.origin, currency: cfg.currency, tripTypes: cfg.tripTypes,
          departOffsets: cfg.departOffsets, stayNights: cfg.stayNights,
          destinations: allRoutes(cfg).length, monthlyCallBudget: cfg.monthlyCallBudget,
          source: cfg.source ?? 'naver',
          expectedHorizonDays: cfg.expectedHorizonDays ?? 180,
          judge: { pastDays: cfg.judge?.pastDays ?? 180, minDays: cfg.judge?.minDays ?? 10 },
        },
        partnerReady: Boolean(partnerToken()),   // Travelpayouts 대조가 켜져 있는지
        hasCredentials: Boolean(process.env.AMADEUS_CLIENT_ID && process.env.AMADEUS_CLIENT_SECRET),
        counts, bySource, today, todayStats,
        lastRun: lastRun() ?? null, usageThisMonth: usageThisMonth(),
        readOnly: READONLY,
        collecting, progress, lastResult, auto: auto.status(),
        site: site.state,              // 사이트에 올리기 · 함께 모으는 PC 들
      });
    }

    if (READONLY && req.method === 'POST') {
      return json(res, 403, { error: '읽기 전용 모드입니다 — 수집은 이 대시보드를 띄운 PC 에서만 됩니다' });
    }

    if (p === '/api/auto' && req.method === 'POST') {
      const want = url.searchParams.get('on');
      const st = want === '0' || want === 'false' ? auto.stop() : auto.start();
      site.run().then(() => site.run());   // 내 몫을 다른 PC 가 맡게, 또는 다시 나누게 알린다
      return json(res, 200, st);
    }

    // 수집 도구를 단 PC 를 허용하거나 내보낸다. 다른 사이트가 몰래 누르지 못하게 이 화면에서 온 것만 받는다.
    if (p === '/api/members' && site.state.on) {
      if (req.method !== 'POST') return json(res, 200, await site.members());
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return json(res, 403, { error: '이 화면에서만 할 수 있습니다' });
      const id = url.searchParams.get('id');
      if (!id) return json(res, 400, { error: '어느 PC 인지 알 수 없습니다' });
      return json(res, 200, await site.members({ id, ok: url.searchParams.get('ok') === '1' }));
    }

    if (p === '/api/collect' && req.method === 'POST') {
      if (collecting) return json(res, 409, { error: '이미 수집 중입니다' });
      const mock = url.searchParams.get('mock') === '1';
      const only = url.searchParams.get('dest')?.toUpperCase() || null;
      const origin = originOf(url);
      const departDate = url.searchParams.get('departDate') || null;
      const departFrom = url.searchParams.get('departFrom') || null;
      const departTo = url.searchParams.get('departTo') || null;
      const regions = (url.searchParams.get('regions') || '').split(',').map((x) => x.trim()).filter(Boolean);
      const mode = url.searchParams.get('mode') || null;   // 생략하면 조건을 보고 고른다
      collecting = true;
      progress = { done: 0, total: null, rows: 0, failed: 0, etaSec: null, mode };
      lastResult = null;
      json(res, 202, { started: true, mock, mode, dest: only, departDate, departFrom, departTo, regions });
      collect({
        mock, mode, only, origin, departDate, departFrom, departTo,
        ...staysOf(url),
        regions: regions.length ? regions : null,
        log: (m) => console.log(m),
        onProgress: (p) => { progress = p; },
      })
        .then((r) => {
          lastResult = { ...r, mode, dest: only, departDate, departFrom, departTo, regions, at: new Date().toISOString() };
          // 사람이 누른 수집이 막혔을 때도 해제 타이머는 같은 곳에서 센다.
          // 자동 수집도 그 시간만큼 비켜서므로 차단이 길어지지 않는다.
          if (r.blocked) auto.noteBlocked();
        })
        .catch((e) => {
          console.error('[수집 실패]', e.message);
          lastResult = { error: e.message, mode, at: new Date().toISOString() };
          auto.noteBlocked();
        })
        .finally(() => { collecting = false; progress = null; });
      return;
    }

    if (p.startsWith('/api/')) return json(res, 404, { error: 'not found' });

    // --- 정적 파일
    const rel = p === '/' ? 'index.html' : normalize(p).replace(/^([/\\])+/, '');
    const file = join(PUBLIC, rel);
    if (!file.startsWith(PUBLIC)) { res.writeHead(403).end('forbidden'); return; }
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404'); return; }
    const buf = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(buf);
  } catch (e) {
    if (e instanceof BadRequest) return json(res, 400, { error: e.message });
    console.error(e);
    json(res, 500, { error: e.message });
  }
});

/** 같은 망의 다른 기기(폰·노트북)가 접속할 수 있는 주소들 */
function lanAddresses() {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

server.listen(cfg.serverPort, () => {
  const stays = cfg.stayNights ?? [];
  console.log(`\n  ✈  Flight Deal Radar  →  http://localhost:${cfg.serverPort}`);
  // 폰이나 다른 노트북에서 열려면 이 주소가 필요하다. 매번 찾아보지 않아도 되게 띄운다.
  for (const ip of lanAddresses()) {
    console.log(`     같은 와이파이의 다른 기기  →  http://${ip}:${cfg.serverPort}`);
  }
  if (READONLY) console.log('     읽기 전용 모드 — 수집 버튼이 잠깁니다');
  if (NO_AUTO) console.log('     자동 수집 끔 — 본 서버가 모은 것을 읽기만 합니다');
  console.log(`  소스 ${cfg.source ?? 'naver'} · 노선 ${allRoutes(cfg).length}곳 · 체류 ${stays[0]}~${stays.at(-1)}박\n`);
});
