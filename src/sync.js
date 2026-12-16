// 여러 PC 가 모은 것을 사이트를 거쳐 합친다. 10분마다 한 번 들른다.
//
//   1) 올리기   이 PC 가 새로 안 것 (db.js 의 outbox)
//   2) 들르기   다른 PC 들이 올린 것의 목록과, 이 PC 가 맡을 몫을 듣는다
//   3) 받기     남의 기록을 이 PC 의 DB 에 합친다
//   4) 펴내기   합친 결과로 화면 자료를 새로 만든다 (방금 누가 했으면 건너뛴다)
//
// 사이트가 안 되어도 수집은 계속한다. 못 올린 것은 outbox 에 남아 다음에 간다.
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  applyOps, allRouteScans, outboxBatch, clearOutbox, getSync, setSync, seedOutbox, currentHistory, liveFares, partnerFares, prevListedPrices,
} from './db.js';
import { latestCells } from './analyze.js';
import { pack, FORMAT } from './bundle.js';
import { parseOps } from './ops.js';
import { loadConfig, allRoutes } from './config.js';
import { partnerToken } from './sources/travelpayouts.js';

const zip = promisify(gzip);
const unzip = promisify(gunzip);
const ROWS_PER_PUSH = 40_000;

/**
 * 이 PC 의 이름표. DB 를 다른 PC 로 복사해 가도 서로 다른 PC 로 알아보게 컴퓨터 이름을 함께 본다.
 * 클라우드 수집기(GitHub Actions)는 돌 때마다 컴퓨터 이름이 바뀌므로 FDR_DEVICE 로 고정한다.
 * 그러지 않으면 돌 때마다 새 PC 로 잡혀, 꺼진 이전 것이 25분 동안 노선 몫을 붙잡고 있는다.
 */
const deviceName = () => process.env.FDR_DEVICE_NAME?.trim() || hostname();
function deviceId() {
  const fixed = process.env.FDR_DEVICE?.trim();
  if (fixed) return fixed.slice(0, 80);
  const saved = getSync('device');
  if (saved?.startsWith(`${hostname()}:`)) return saved;
  const id = `${hostname()}:${randomUUID().slice(0, 8)}`;
  setSync('device', id);
  return id;
}

/** 지금 DB 로 만든 화면 자료 (압축) */
export async function buildBundle(cfg = loadConfig()) {
  const origins = [...new Set([cfg.origin, ...allRoutes(cfg).map((r) => r.origin)])];
  const since = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const b = pack({
    cfg,
    cells: latestCells(origins, null, cfg.freshnessDays ?? 3),
    direct: latestCells(origins, null, cfg.freshnessDays ?? 3, true),
    live: liveFares(since(cfg.live?.validHours ?? 36)),
    partner: partnerFares(since(8 * 24).slice(0, 10)),
    history: currentHistory(),
    prev: prevListedPrices(origins, null),            // 지난 수집 대비 ▲▼ 를 사이트에서도 보이게
    scans: allRouteScans(),
  });
  return zip(Buffer.from(JSON.stringify(b)), { level: 9 });
}

/** 화면 자료(bundle.js pack) 를 DB 에 적용할 기록으로 바꾼다. 날짜별 저장값(routes)은 묶음이 채우므로 넣지 않는다. */
export function bundleOps(b) {
  const DAY = 86_400_000;
  const base = Date.parse(b.base) / DAY;
  const dayOf = (n) => new Date((base + n) * DAY).toISOString().slice(0, 10);
  const ticket = (k) => {
    const [origin, destination, tripType, departDate, returnDate] = k.split('|');
    return { origin, destination, tripType, departDate, returnDate: returnDate || null };
  };
  const ops = [];
  for (const [k, d, prices] of b.past ?? []) {
    let n = 0;
    ops.push(['g', ticket(k), d.map((x, i) => ({ date: dayOf(n += x), price: prices[i] }))]);
  }
  for (const [k, general, checkedAt, trip, stops, direct] of b.live ?? []) {
    ops.push(['l', ticket(k), { general, checkedAt, trip: trip || null, stops: stops || null, direct: direct == null || direct < 0 ? null : direct }]);
  }
  for (const [scope, key, at, completedAt, plan] of b.scans ?? []) {
    const [origin, destination, tripType] = key.split('|');
    ops.push(['r', scope, { origin, destination, tripType }, { ok: Boolean(completedAt), plan, at, completedAt }]);
  }
  return ops;
}

export class SiteSync {
  constructor({
    url = process.env.FDR_SITE_URL, key = process.env.FDR_UPLOAD_KEY, device = null,
    publishMinutes = 10, isCollecting = () => true, onShare = () => {}, log = console.log, fetch = globalThis.fetch,
  } = {}) {
    this.url = url?.trim().replace(/\/+$/, '') || null;
    this.key = key?.trim() || null;
    this.device = device;
    Object.assign(this, { publishMinutes, isCollecting, onShare, log, fetch });
    this.state = { on: Boolean(this.url && this.key), url: this.url, at: null, error: null, share: null, devices: [], waiting: 0, pushed: 0, pulled: 0 };
    this.running = null;
  }

  async #call(path, { body, headers = {}, ...o } = {}) {
    const res = await this.fetch(`${this.url}${path}`, {
      ...o, body, headers: { Authorization: `Bearer ${this.key}`, ...headers }, signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const why = await res.json().then((j) => j.error).catch(() => null);
      throw Object.assign(new Error(why ?? `사이트 응답 ${res.status}`), { status: res.status });
    }
    return res;
  }

  /** 수집 도구를 단 PC 들. change 를 주면 허용하거나({id, ok:true}) 내보낸다. */
  async members(change = null) {
    const r = await this.#call('/api/members', change
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) } : {}).then((x) => x.json());
    this.state.waiting = r.members.filter((m) => !m.ok).length;
    return r;
  }

  /** 한 번 들른다. 겹쳐 부르면 하던 것을 기다린다. */
  run() {
    if (!this.state.on) return Promise.resolve(this.state);
    return this.running ??= this.#round()
      .then(() => { this.state.at = new Date().toISOString(); this.state.error = null; })
      .catch((e) => {
        this.state.error = e.status ? e.message : '사이트에 연결하지 못했습니다';
        this.log(`[사이트] ${e.message}`);
      })
      .then(() => { this.running = null; return this.state; });
  }

  /**
   * 빈 DB 로 처음 붙는 기계(클라우드 수집기)는 사이트에 지금 걸린 화면 자료부터 받아 둔다.
   * 사이트는 기록 묶음을 30일만 보관하므로, 묶음만 받으면 그보다 오래된 '같은 표의 지난 가격' 이 빠진다.
   * 그 상태로 화면 자료를 펴내면 판정이 '기록 부족' 으로 무너진다. 화면 자료에는 지금 보이는 표들의
   * 지난 가격 · 확인한 일반가 · 노선별 수집 시각이 다 들어 있으니 그것으로 메운다. 나머지는 묶음이 채운다.
   */
  async #bootstrap() {
    try {
      const raw = Buffer.from(await this.#call('/api/data').then((r) => r.arrayBuffer()));
      const ops = bundleOps(JSON.parse((await unzip(raw, { maxOutputLength: 512 * 1024 * 1024 })).toString('utf8')));
      applyOps(ops);
      this.log(`[사이트] 빈 DB — 화면 자료로 ${ops.length.toLocaleString('ko-KR')}건을 먼저 채웠습니다`);
    } catch (e) {
      if (e.status !== 404) this.log(`[사이트] 화면 자료로 채우지 못했습니다 (${e.message}) — 기록 묶음만 받습니다`);
    }
    setSync('bootstrapped', 1);
  }

  async #round() {
    this.device ??= deviceId();
    const cfg = loadConfig();
    if (getSync('seeded') !== this.url) {                  // 처음 연결하는 사이트면 지금까지 모은 것도 나눈다
      seedOutbox(latestCells([...new Set(allRoutes(cfg).map((r) => r.origin))], null, cfg.freshnessDays ?? 3));
      setSync('cursor', 0);
      setSync('seeded', this.url);
    }
    if (!allRouteScans().length && !getSync('bootstrapped')) await this.#bootstrap();

    for (;;) {
      const rows = outboxBatch(ROWS_PER_PUSH);
      if (!rows.length) break;
      const body = await zip(Buffer.from(rows.map((r) => r.data).join('\n')));
      await this.#call('/api/push', { method: 'POST', body, headers: { 'X-Device': encodeURIComponent(this.device) } });
      clearOutbox(rows.at(-1).id);
      this.state.pushed += rows.length;
    }

    let h;
    for (;;) {
      const after = Number(getSync('cursor') ?? 0);
      h = await this.#call('/api/hello', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device: encodeURIComponent(this.device), name: deviceName(), auto: this.isCollecting(), partner: Boolean(partnerToken()), after }),
      }).then((r) => r.json());
      this.state.share = h.share;
      this.state.devices = h.devices;
      this.state.waiting = h.waiting ?? 0;
      this.onShare(h.share);
      if (!h.batches.length) break;
      for (const b of h.batches) {
        if (b.mine) { setSync('cursor', b.id); continue; }
        const body = Buffer.from(await this.#call(`/api/batch/${b.id}`).then((r) => r.arrayBuffer()));
        // 망가진 묶음 하나 때문에 그 뒤의 것까지 못 받으면 안 된다. 그것만 건너뛴다.
        const ops = await unzip(body, { maxOutputLength: 256 * 1024 * 1024 }).then((t) => parseOps(t.toString('utf8')), () => []);
        applyOps(ops, () => setSync('cursor', b.id));
        this.state.pulled += ops.length;
      }
    }

    const through = Number(getSync('cursor') ?? 0);
    const cur = h.bundle;
    if (process.env.FDR_NO_PUBLISH === '1') return;        // 시험으로 붙일 때 — 받기만 하고 화면 자료는 건드리지 않는다
    const due = !cur || cur.v < FORMAT || (through > cur.through && Date.now() - cur.at >= this.publishMinutes * 60_000 - 30_000);
    if (due) await this.#call(`/api/publish?through=${through}&v=${FORMAT}`, { method: 'POST', body: await buildBundle(cfg) });
  }
}
