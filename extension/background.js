// 수집 도구의 본체. 모으는 일은 PC 프로그램과 같은 코드(core/)가 하고, 여기서는
// 사이트에 신청하고, 몫을 받고, 모은 것을 주고받는 일만 한다.
import { SITE } from './site.js';
import { AutoCollector } from './core/autocollect.js';
import { setShare } from './core/routescan.js';
import { loadConfig, useSiteConfig, setLoggedIn, allRoutes } from './core/config.js';
import { pack, unpack, FORMAT } from './core/bundle.js';
import { parseOps } from './core/ops.js';
import { latestCells } from './core/analyze.js';
import * as db from './core/db.js';

const VERSION = chrome.runtime.getManifest().version;
const MINUTE = 60_000;
const ROUND = 10 * MINUTE;            // 사이트에 들르는 간격
const PUSH = 20 * MINUTE;             // 올리는 간격. 무료 저장 횟수를 여러 PC 가 나눠 쓴다
const PUBLISH = 25 * MINUTE;          // 화면 자료는 주인 PC 가 만든다. 그 PC 가 꺼졌을 때만 대신 만든다
const ROWS_PER_PUSH = 40_000;
const NOT_READY = '사이트 자료를 준비하는 중입니다. 잠시 뒤 다시 해 봅니다.';
const isPrice = ([kind]) => kind === 's' || kind === 'l' || kind === 'd';

// ---- 이 크롬에 남겨 두는 것: 열쇠, 이름, 켜짐, 허용됐는지(state), 보낸 건수
let saved = null;
async function load() { return saved ??= { on: false, sent: 0, ...(await chrome.storage.local.get()) }; }
async function save(change) { Object.assign(await load(), change); await chrome.storage.local.set(change); }

const live = { share: null, error: null, at: 0, pushedAt: 0, update: null, updateAt: 0, login: false };
let auto = null;
let loaded = false;
let cursor = 0;
const mine = new Set();               // 이번에 켜진 뒤 내가 올린 묶음. 다시 받을 필요가 없다

async function call(path, { body, headers = {}, ...o } = {}) {
  const res = await fetch(SITE + path, {
    ...o, body, credentials: 'omit', headers: { Authorization: `Bearer ${saved.token}`, ...headers }, signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const why = await res.json().then((j) => j.error, () => null);
    throw Object.assign(new Error(why ?? `사이트 응답 ${res.status}`), { status: res.status });
  }
  return res;
}
const post = (path, body) => call(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}).then((r) => r.json());
const pipe = (data, t) => new Response(new Blob([data]).stream().pipeThrough(t));
const zip = (text) => pipe(text, new CompressionStream('gzip')).arrayBuffer();
const unzip = (buf) => pipe(buf, new DecompressionStream('gzip')).text();

// 이 크롬이 네이버에 로그인돼 있는지. 쿠키가 있는지만 보고, 값은 읽지 않으며 어디로도 보내지 않는다.
// 로그인돼 있으면 네이버가 조회·검색 한도를 따로 줘서 더 빨리 모을 수 있다.
async function naverLoggedIn() {
  try {
    for (const name of ['NID_AUT', 'NID_SES']) {
      const c = await chrome.cookies.get({ url: 'https://flight-api.naver.com', name });
      if (c?.value) return true;
    }
  } catch { /* cookies 권한이 없거나 막혔으면 로그인 안 한 것으로 본다 */ }
  return false;
}

// 쉬는 동안 크롬이 이 도구를 재우면 묶음 사이의 기다림이 끊긴다. 모으는 동안만 깨워 둔다.
let awake = null;
function startCollecting(loggedIn = false) {
  if (auto?.on) return;
  if (auto && auto.loggedIn !== loggedIn) auto = null;   // 로그인 상태가 바뀌었으면 속도 설정을 다시 잡는다
  setLoggedIn(loggedIn);
  auto ??= Object.assign(new AutoCollector({ log: () => {}, oneLimit: !loggedIn }), { loggedIn });
  auto.start();
  awake ??= setInterval(() => chrome.runtime.getPlatformInfo(), 20_000);
}
function stopCollecting() {
  if (auto?.on) auto.stop();
  clearInterval(awake);
  awake = null;
}

async function loadSite() {
  const res = await call('/api/data', { cache: 'no-store' });
  const b = JSON.parse(await unzip(await res.arrayBuffer()));
  if (!b.scans) throw Object.assign(new Error(NOT_READY), { status: 503 });
  useSiteConfig(b.config);
  db.fill(b, unpack(b));
  cursor = Number(res.headers.get('X-Through')) || 0;
  loaded = true;
}

async function push() {
  while (db.pending()) {
    const ops = db.takeOps(ROWS_PER_PUSH);
    const body = await zip(ops.map((o) => JSON.stringify(o)).join('\n'));
    const { id } = await call('/api/push', { method: 'POST', body }).then((r) => r.json());
    mine.add(id);
    db.dropOps(ops.length);
    await save({ sent: saved.sent + ops.filter(isPrice).length });
  }
  live.pushedAt = Date.now();
}

async function publish(bundle) {
  if (bundle && (bundle.v > FORMAT || cursor <= bundle.through || Date.now() - bundle.at < PUBLISH)) return;
  const cfg = loadConfig();
  const ago = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const origins = [...new Set([cfg.origin, ...allRoutes(cfg).map((r) => r.origin)])];
  const b = pack({
    cfg,
    cells: latestCells(origins, null, cfg.freshnessDays ?? 3),
    direct: latestCells(origins, null, cfg.freshnessDays ?? 3, true),
    live: db.liveFares(ago(cfg.live?.validHours ?? 36)),
    partner: db.partnerFares(ago(8 * 24).slice(0, 10)),
    history: db.currentHistory(),
    scans: db.allRouteScans(),
  });
  await call(`/api/publish?through=${cursor}&v=${FORMAT}`, { method: 'POST', body: await zip(JSON.stringify(b)) });
}

/** 사이트에 한 번 들른다 */
async function round() {
  if (!saved.on) return;
  if (saved.state !== 'ok') {
    const j = await post('/api/join', { name: saved.name });
    await save({ state: j.state, code: j.code, ...(j.state === 'no' ? { on: false } : {}) });
    if (j.state !== 'ok') return;
  }
  let h;
  for (;;) {
    h = await post('/api/hello', { auto: true, partner: false, after: cursor });
    live.share = h.share;
    setShare(h.share);
    if (h.share.index < 0) {                           // 같은 인터넷의 다른 PC 가 모으고 있다
      stopCollecting();
      if (db.pending()) await push();
      return;
    }
    if (!loaded) { await loadSite(); continue; }
    if (!h.batches.length) break;
    for (const { id } of h.batches) {
      if (!mine.has(id)) {
        const body = await call(`/api/batch/${id}`).then((r) => r.arrayBuffer());
        db.applyOps(await unzip(body).then((text) => parseOps(text), () => []));
      }
      cursor = id;
    }
  }
  live.login = await naverLoggedIn();
  startCollecting(live.login);
  if (db.pending() && (Date.now() - live.pushedAt >= PUSH || !auto.nextMode)) await push();
  await publish(h.bundle);
}

let running = null;
function visit() {
  return running ??= (async () => {
    try {
      await round();
      live.error = null;
      live.at = Date.now();
    } catch (e) {
      if (e.status === 401) { stopCollecting(); await save({ state: null }); }      // 허용이 풀렸다. 다음에 다시 묻는다
      live.error = e.status ? e.message : '사이트에 연결하지 못했습니다. 잠시 뒤 다시 해 봅니다.';
      live.at = Date.now() - ROUND + 2 * MINUTE;
    }
    await checkUpdate();
    running = null;
    badge();
  })();
}

async function checkUpdate() {
  if (Date.now() - live.updateAt < 6 * 60 * MINUTE) return;
  const v = await fetch(`${SITE}/flight-collector.json`, { cache: 'no-store', credentials: 'omit' })
    .then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!v) return;
  live.updateAt = Date.now();
  live.update = v.version !== VERSION ? v.version : null;
}

function badge() {
  chrome.action.setBadgeText({ text: !saved.on ? '' : saved.state !== 'ok' ? '대기' : live.error || live.update ? '!' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
}

/** 1분마다, 그리고 크롬이 켜질 때. 재워졌다 깨어난 것이면 여기서 다시 이어진다. */
async function tick() {
  await load();
  if (!saved.on) return;
  const since = Date.now() - live.at;
  const full = db.pending() > 0 && !auto?.running && Date.now() - live.pushedAt >= PUSH;      // 크롬이 꺼지면 사라지므로 오래 들고 있지 않는다
  if (since >= (saved.state === 'ok' && !(full && !live.error) ? ROUND : 50_000)) await visit();
}
chrome.alarms.create('tick', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(tick);
chrome.runtime.onStartup.addListener(tick);

const ACTIONS = {
  async start({ name }) {
    const random = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await save({ token: saved.token ?? random(), name: saved.name ?? String(name ?? '').trim().slice(0, 30), on: true });
    await visit();
    if (!saved.state) await save({ on: false, name: null });          // 신청이 안 됐다. 처음 화면으로 돌린다
  },
  async stop() {
    await save({ on: false });
    await running;
    stopCollecting();
    if (saved.state === 'ok') {                                        // 내 몫을 바로 다른 PC 에 넘긴다
      if (db.pending()) await push().catch(() => {});
      await post('/api/hello', { auto: false, partner: false, after: cursor }).catch(() => {});
    }
    live.at = 0;
    badge();
  },
};

async function status() {
  // 창을 열어 놓고 허용을 기다리는 중이면 더 자주 물어본다
  if (saved.on && saved.state === 'waiting' && Date.now() - live.at > 8_000) visit();
  const s = auto?.on ? auto.status() : null;
  return {
    site: SITE, update: live.update, error: live.error,
    on: saved.on, state: saved.state ?? null, name: saved.name ?? null, code: saved.code ?? null,
    sent: saved.sent + db.takeOps(Infinity).filter(isPrice).length,
    login: live.login,
    standby: live.share ? live.share.index < 0 : false,
    work: s && { running: s.running, mode: s.nextMode, blocked: s.block.blocked, nextAt: s.nextAt },
  };
}

chrome.runtime.onMessage.addListener((msg, _from, reply) => {
  load().then(() => ACTIONS[msg.do]?.(msg)).then(status).then(reply);
  return true;                         // 답은 나중에 간다
});
tick();
