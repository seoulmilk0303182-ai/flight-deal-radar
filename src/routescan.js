// 노선 단위 수집 — 날짜 격자를 적은 호출로 채운다.
//
// 예전에는 목적지 × 출발일 하루마다 한 번씩 불렀다 (199곳 × 100일 = 19,900회).
// 네이버가 받아주는 속도는 정해져 있으므로, 빨라지려면 호출 수를 줄이는 수밖에 없다.
//
// minPricesByDate 에 체류 범위만 주고 출발일을 비우면 모든 출발일이 한꺼번에 온다.
// 다만 응답은 출발일 순으로 ROW_CAP 행에서 잘린다. 그래서 이렇게 한다.
//   1) 체류 전체(2~14박)를 한 번 부른다. 안 잘렸으면 그 노선은 끝.
//   2) 잘렸으면 받은 만큼의 밀도로 "몇 박씩 묶으면 안 잘릴지" 를 계산해 나눠 부른다.
//   3) 그 조각을 저장해 두고 다음번엔 처음부터 그대로 부른다.
import { allRoutes } from './config.js';
import { airport } from './airports.js';
import { overnightRoute, stayRange } from './overnight.js';
import { computeDeals, cheapestTickets } from './analyze.js';
import { fetchPartnerFares, partnerToken } from './sources/travelpayouts.js';
import { ROW_CAP } from './sources/naver.js';
import { NaverFlights } from './sources/naver-chrome.js';
import {
  getDb, insertSnapshot, startRun, endRun, getRouteScans, markRouteScan,
  saveGeneralHistory, saveLiveFare, savePartnerFares, insertDirect,
} from './db.js';

const DAY = 86_400_000;
const PACK_LIMIT = Math.floor(ROW_CAP * 0.9);    // 한 조각에 담을 예상 행 수. 조금 남겨 둔다.
const diffDays = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

// 여러 PC 가 함께 모을 때 이 PC 의 몫. 노선 이름으로 나누므로 서로 묻지 않아도 겹치지 않는다.
// 사람이 시킨 수집(force)은 몫과 상관없이 시킨 대로 한다.
//
// 이름으로 나눈 몫은 노선 수만 비슷할 뿐 일의 양까지 같지는 않다 (조각이 1개인 노선도, 7개인 노선도 있다).
// PC 마다 빠르기도 다르다 (로그인 안 한 수집 도구는 검색을 절반만 한다). 그래서 자기 몫을 다 끝낸 PC 는
// 남의 몫 중 **오래 밀린 노선** 을 거든다 (stealAfterMinutes, 기본 40분).
//   · 남이 맡은 노선은 그 PC 가 끝낸 기록이 사이트를 거쳐 오기까지(10분마다) 기다려야 하므로 바로 집지 않는다.
//   · 주인은 오래된 것부터, 거드는 쪽은 주인이 가장 나중에 할 것부터 집는다. 둘이 같은 노선에서 만날 일이 드물다.
//   · 같은 인터넷이라 대기 중인 PC(index < 0)는 거들지 않는다. 한도를 함께 쓰기 때문이다.
let share = { index: 0, count: 1, partner: true };
export function setShare(s) { share = { index: 0, count: 1, partner: true, ...s }; }

/** 노선 이름의 해시로 정한 담당 칸 (0 ~ count-1) */
export function bucketOf({ origin, destination }, count) {
  let h = 2166136261;
  for (const ch of `${origin}|${destination}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h ^ (h >>> 15)) >>> 0) % count;
}

/** 이 PC 가 보기에 그 노선은 'mine'(내 몫) · 'other'(남의 몫, 밀리면 거든다) · null(손대지 않음) */
export function ownerOf(route, { index, count } = share) {
  if (index == null || index < 0) return null;
  if (count <= 1) return index === 0 ? 'mine' : null;
  return bucketOf(route, count) === index ? 'mine' : 'other';
}
export const inShare = (route, s = share) => ownerOf(route, s) === 'mine';

const stealAfterMs = (cfg) => (cfg.share?.stealAfterMinutes ?? 40) * 60_000;

/**
 * 받을 때가 된 노선을 줄세운다. 내 몫이 먼저(오래 시도 안 한 것부터), 그다음 거들 남의 몫(주인이 나중에 할 것부터).
 * @param {Array} all  { ...노선, owner, attemptedAt, dueAt }
 * @returns {{due:Array, mine:number, total:number, nextDueAt:number|null}}
 */
function lineUp(all, { force, now, grace }) {
  const mine = [];
  const help = [];
  const waiting = [];
  all.forEach((r, i) => {
    // 남의 몫은 받을 때가 지나고도 한참(grace) 밀렸을 때만, 그리고 주인이 방금 손댄 것(막혀서 실패 등)은 건드리지 않는다.
    const at = r.owner === 'mine' || force ? r.dueAt : Math.max(r.dueAt, Date.parse(r.attemptedAt) || 0) + grace;
    if (force || at <= now) (r.owner === 'other' && !force ? help : mine).push({ ...r, i });
    else waiting.push(at);
  });
  mine.sort((a, b) => a.attemptedAt.localeCompare(b.attemptedAt) || a.i - b.i);   // 처음엔 설정 순서대로
  help.sort((a, b) => b.attemptedAt.localeCompare(a.attemptedAt) || b.i - a.i);   // 주인과 반대 끝에서
  const own = all.filter((r) => r.owner === 'mine' || force).length;
  return {
    due: [...mine, ...help].map(({ i, ...r }) => ({ ...r, stolen: r.owner === 'other' && !force })),
    mine: mine.length, total: own + help.length,
    nextDueAt: waiting.length ? Math.min(...waiting) : null,
  };
}

const keyOf = (r) => `${r.origin}|${r.destination}|${r.tripType}`;

/** 잘린 응답이라도 필요한 기간을 다 덮었으면 다시 부를 필요가 없다. */
export function covers({ rows, truncated }, [lo, hi], to) {
  if (!truncated || lo === hi) return true;      // 한 종류의 체류는 1년이 곧 한도라 더 못 쪼갠다
  return rows.some((r) => r.departDate > to);
}

/** 예상 행 수를 보며 이웃한 체류끼리 묶는다. counts 는 [박, 행수] 오름차순. */
function pack(counts) {
  const parts = [];
  for (const [n, c] of counts) {
    const last = parts.at(-1);
    if (last && last[2] + c <= PACK_LIMIT) { last[1] = n; last[2] += c; } else parts.push([n, n, c]);
  }
  return parts;
}

/** 잘린 범위를 어떻게 나눌지. 받은 구간의 밀도가 끝까지 이어진다고 보고 어림한다. */
export function splitRange([lo, hi], rows, from, to) {
  const last = rows.reduce((m, r) => (r.departDate > m ? r.departDate : m), from);
  const scale = (diffDays(from, to) + 1) / Math.max(1, diffDays(from, last) + 1);
  const counts = [];
  for (let n = lo; n <= hi; n++) {
    counts.push([n, Math.ceil(rows.filter((r) => r.stayNights === n).length * scale)]);
  }
  const parts = pack(counts);
  if (parts.length > 1) return parts.map(([a, b]) => [a, b]);
  const mid = Math.floor((lo + hi) / 2);         // 어림이 빗나가도 반드시 작아지게
  return [[lo, mid], [mid + 1, hi]];
}

/** 실제로 받은 행 수로 다음번 조각을 정리한다. 헐거운 조각끼리는 합친다. */
export function tidyPlan(leaves) {
  const out = [];
  for (const [lo, hi, n] of [...leaves].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && last[1] + 1 === lo && last[2] + n <= PACK_LIMIT) { last[1] = hi; last[2] += n; } else out.push([lo, hi, n]);
  }
  return out;
}

/** 저장된 조각이 지금 설정의 체류 범위와 딱 맞을 때만 다시 쓴다. */
function usablePlan(plan, lo, hi) {
  if (!plan?.length || plan.at(-1)[1] !== hi) return null;
  const parts = plan.map(([a, b]) => [a, b]);
  if (parts[0][0] === lo + 1) parts.unshift([lo, lo]);      // 1박이 새로 들어왔다. 나머지 조각은 그대로 쓴다
  return parts[0][0] === lo ? parts : null;
}

const refreshHours = (cfg, mode) => cfg[mode]?.refreshHours ?? (mode === 'calendar' || mode === 'direct' ? 24 : 12);

/**
 * 수집 대상 노선을 오래된 것부터 줄세운다.
 * @returns {{due:Array, total:number, nextDueAt:number|null}} due 는 지금 받을 때가 된 노선
 */
export function routeQueue(cfg, {
  mode, routes = allRoutes(cfg), scope = mode, force = false, now = Date.now(),
} = {}) {
  const scans = getRouteScans(scope);
  const ttl = refreshHours(cfg, mode) * 3_600_000;
  const all = routes.map((r) => ({ ...r, owner: force ? 'mine' : ownerOf(r) })).filter((r) => r.owner)
    .flatMap((r) => (cfg.tripTypes ?? ['RT']).map((tripType) => {
      const s = scans.get(keyOf({ ...r, tripType }));
      return {
        ...r, tripType, plan: s?.plan ?? null, attemptedAt: s?.attemptedAt ?? '',
        // 모으는 체류 범위가 넓어졌으면(예: 1박 추가) 최근에 받은 노선이라도 다시 받는다.
        dueAt: s?.completedAt && !(s.plan?.length && s.plan[0][0] > stayRange(cfg, r)[0]) ? Date.parse(s.completedAt) + ttl : 0,
      };
    }));
  return lineUp(all, { force, now, grace: stealAfterMs(cfg) });
}

const OVERNIGHT = { stayMin: 1, stayMax: 1 };
const EMPTY = { planned: 0, done: 0, routes: 0, rows: 0, filled: 0, failed: 0, nextIndex: 0, remaining: 0, stoppedEarly: null, blocked: false };

export function openNaver(cfg, log = () => {}) {
  const n = cfg.naver ?? {};
  return new NaverFlights({
    delayMs: n.delayMs ?? 500, jitterMs: n.jitterMs ?? 400,
    callTimeoutMs: n.callTimeoutMs ?? 15_000,
    headless: n.headless ?? false, offscreen: n.offscreen ?? false,
    onWarn: (m) => log(`  [!] ${m}`),
  });
}

/** 마지막으로 끝낸 지 hours 시간이 지난 노선들. 안 해 본 곳, 오래된 곳부터. 내 몫을 먼저, 밀린 남의 몫은 뒤에. */
function dueRoutes(scope, hours, rows, { force, now, grace = Infinity }) {
  const scans = getRouteScans(scope);
  const all = rows.map((r) => {
    const s = scans.get(keyOf(r));
    return { owner: 'mine', ...r, attemptedAt: s?.attemptedAt ?? '', dueAt: s?.completedAt ? Date.parse(s.completedAt) + hours * 3_600_000 : 0 };
  });
  return lineUp(all, { force, now, grace });
}

/**
 * 실제 검색으로 일반가를 확인할 노선들. 확인한 적 없는 곳 중에서는 보통 날보다 많이 싼 곳부터.
 * overnight 이면 1박 2일로 다녀올 만한 노선만, 1박 표만 본다.
 */
export function verifyQueue(cfg, {
  only = null, origin = null, regions = null, within = {}, overnight = false, force = false, now = Date.now(),
} = {}) {
  if (overnight) {
    if (!cfg.stayNights?.includes(1)) return { due: [], total: 0, nextDueAt: null };
    within = { ...within, ...OVERNIGHT };
  }
  const rows = (cfg.tripTypes ?? ['RT'])
    .filter((tripType) => !overnight || tripType === 'RT')
    .flatMap((tripType) => computeDeals({ tripType, origin, regions, ...within }).rows)
    .map((r) => ({ ...r, owner: force ? 'mine' : ownerOf(r) }))
    .filter((r) => r.owner && (!only || r.destination === only) && (!overnight || overnightRoute(cfg, r)))
    .sort((a, b) => (a.vsExpectedPct ?? 0) - (b.vsExpectedPct ?? 0));
  return dueRoutes(overnight ? 'overnight' : 'verify', cfg.live?.refreshHours ?? 24, rows, { force, now, grace: stealAfterMs(cfg) });
}

export function partnerQueue(cfg, { only = null, force = false, now = Date.now() } = {}) {
  const rows = partnerToken() && (force || share.partner)
    ? allRoutes(cfg).filter((r) => !only || r.destination === only).map((r) => ({ ...r, tripType: 'RT' })) : [];
  return dueRoutes('partner', cfg.partner?.refreshHours ?? 24, rows, { force, now });
}

/**
 * 노선마다 실제로 검색해 일반가를 확인하고, 그 표의 지난 일반가도 받는다.
 *
 * 저장값이 제일 싼 표가 실제로도 제일 싸다는 보장이 없다 (두바이: 저장 60만 → 실제 87만).
 * 그래서 싼 순서로 확인하다가, 확인한 일반가보다 저장값이 싼 표가 더 없으면 멈춘다.
 * 저장값은 카드 할인가까지 포함한 최저라 일반가가 그보다 싼 일은 드물다. 최대 maxTries 개.
 */
export async function collectVerify({
  cfg, only = null, origin = null, regions = null, force = false, maxRoutes = null, within = {}, overnight = false,
  untilDone = false, log = console.log, onProgress = null, client = null, keepOpen = false,
}) {
  const { due, total } = verifyQueue(cfg, { only, origin, regions, within, overnight, force });
  if (!due.length) return EMPTY;
  const live = cfg.live ?? {};
  const list = due.slice(0, maxRoutes ?? live.routesPerRun ?? 60);
  const mode = overnight ? 'overnight' : 'verify';
  const tickets = overnight ? { ...within, ...OVERNIGHT } : within;
  const reuseMs = (live.reuseMinutes ?? 60) * 60_000;
  const api = client ?? openNaver(cfg, log);
  const runId = startRun(`naver:${mode}`);
  const t0 = Date.now();
  const failures = [];
  let calls = 0;
  let failed = 0;
  let consecFail = 0;
  let finished = 0;
  let stoppedEarly = null;
  const workers = Math.min(list.length, live.concurrency ?? 5);
  // 네이버는 검색을 50건쯤에서 끊는다. 하던 노선은 마저 하므로 조금 일찍 새 노선을 멈춘다.
  const perRound = live.searchesPerRun ?? 36;
  const restMs = (live.restSeconds ?? 60) * 1000;
  const asked = () => api.searches ?? calls;
  log(`[네이버항공권·${mode}] 노선 ${list.length}곳의 일반가를 실제 검색으로 확인합니다 (동시 ${workers}건)`);

  const checkRoute = async (route) => {
    let best = null;
    let ok = true;
    let tries = 0;
    // 방금 확인한 표는 횟수에 넣지 않는다. 그래서 다시 누를 때마다 다음 후보로 내려간다.
    for (const t of cheapestTickets(route, 20, tickets)) {
      // 저장값이 1% 안쪽으로만 싼 표는 실제로는 거의 싸지 않다.
      if (best && t.price >= best.general * 0.99) break;
      if (t.general && Date.now() - Date.parse(t.checkedAt) < reuseMs) {      // 방금 확인한 표다
        if (!best || t.general < best.general) best = { ...t, fresh: true };
        continue;
      }
      if (++tries > (live.maxTries ?? 3)) break;
      calls++;
      try {
        const { general, lowest, trip, stops, direct } = await api.liveGeneral(t, cfg);
        consecFail = 0;
        saveLiveFare(t, { general, trip, stops, direct, checkedAt: new Date().toISOString() });
        if (general && (!best || general < best.general)) best = { ...t, general, lowest, fresh: false };
      } catch (e) {
        failed++; consecFail++; ok = false;
        failures.push(`${route.origin}-${route.destination}: ${e.message}`);
        break;
      }
    }
    // '직항만' 으로 볼 때 쓸 값. 직항이 제일 싼 날을 하나 확인한다. 위에서 이미 그날을 확인했으면 건너뛴다.
    // 1박은 항공편 시각까지 고르므로 직항 비교에서 뺀다.
    if (ok && !overnight) {
      const [d] = cheapestTickets(route, 1, { ...tickets, nonstop: true });
      if (d && !(d.general && Date.now() - Date.parse(d.checkedAt) < reuseMs)) {
        calls++;
        try {
          const { general, trip, stops, direct } = await api.liveGeneral(d, cfg);
          saveLiveFare(d, { general, trip, stops, direct, checkedAt: new Date().toISOString() });
        } catch (e) {
          failed++; failures.push(`${route.destination} 직항: ${e.message}`);
        }
      }
    }
    // 지난 가격 그래프는 항공편 시각을 따지지 않은 최저가다. 시각 때문에 더 비싼 표를 골랐으면 견줄 수 없다.
    if (best && !best.fresh && !(best.lowest < best.general)) {
      calls++;
      const [h] = await api.historyBatch([best], cfg.judge?.pastDays ?? 180).catch((e) => [{ error: e.message }]);
      // 오늘 값은 방금 직접 확인한 것이 더 정확하다.
      const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
      if (h.error) { failed++; failures.push(`${route.destination} 지난 가격: ${h.error}`); }
      else saveGeneralHistory(best, h.history.filter((x) => x.date < today));
    }
    // 날짜나 체류를 골라 확인한 것은 그 노선의 최저가를 확인한 것이 아니다.
    if (!Object.values(within).some((v) => v != null)) markRouteScan(mode, route, { ok, plan: best ? [best.departDate, best.returnDate] : null });
    if (ok) finished++;
    onProgress?.({
      mode, done: total - due.length + finished, total, rows: finished, failed, calls,
      etaSec: Math.round(((Date.now() - t0) / 1000 / Math.max(1, finished)) * (list.length - finished)),
    });
    if (consecFail >= 4) stoppedEarly = `연속 ${consecFail}건 실패`;
  };

  try {
    let next = 0;
    for (;;) {
      await api.open?.();
      const from = asked();
      await Promise.all(Array.from({ length: workers }, async () => {
        while (next < list.length && !stoppedEarly && asked() - from < perRound) await checkRoute(list[next++]);
      }));
      if (!untilDone || stoppedEarly || next >= list.length) break;
      await api.close();                          // 쉬는 동안 창을 띄워 둘 이유가 없다
      onProgress?.({ mode, resting: Math.round(restMs / 1000), done: total - due.length + finished, total, rows: finished, failed, calls, etaSec: null });
      await new Promise((r) => setTimeout(r, restMs));
    }
  } finally {
    if (!keepOpen) await api.close();
    endRun(runId, {
      routes: calls, inserted: finished, failed,
      note: `routes=${finished}/${list.length}${stoppedEarly ? ` STOP:${stoppedEarly}` : ''} ${failures.slice(0, 6).join(' | ')}`.trim(),
    });
  }
  log(`[완료] 일반가 ${finished}/${list.length}곳 확인 · 검색 ${calls}회 · 실패 ${failed}건 · ${((Date.now() - t0) / 1000).toFixed(0)}초`);
  return { ...EMPTY, planned: calls, done: calls - failed, routes: finished, rows: finished, failed, remaining: due.length - finished, stoppedEarly, blocked: Boolean(stoppedEarly) };
}

/** Travelpayouts 대조 가격. 노선당 1호출, 네이버와 무관하다. */
export async function collectPartner({ cfg, only = null, force = false, log = console.log, onProgress = null, fetchFares = fetchPartnerFares }) {
  const { due, total } = partnerQueue(cfg, { only, force });
  if (!due.length) return EMPTY;
  const runId = startRun('travelpayouts');
  const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  let rows = 0;
  let done = 0;
  let consecFail = 0;
  const failures = [];
  for (const r of due) {
    try {
      const list = await fetchFares({ ...r, date, fx: cfg.fx });
      savePartnerFares(list);
      rows += list.length; done++; consecFail = 0;
    } catch (e) {
      failures.push(`${r.origin}-${r.destination}: ${e.message}`);
      consecFail++;
    }
    markRouteScan('partner', r, { ok: consecFail === 0 });
    onProgress?.({ mode: 'partner', done: total - due.length + done, total, rows, failed: failures.length, calls: done + failures.length, etaSec: null });
    if (consecFail >= 3) break;                  // 토큰이 틀렸거나 한도에 걸렸다
    await new Promise((res) => setTimeout(res, cfg.partner?.delayMs ?? 400));
  }
  endRun(runId, { routes: done, inserted: rows, failed: failures.length, note: failures.slice(0, 6).join(' | ') });
  log(`[완료] Travelpayouts ${done}/${due.length}노선 · ${rows.toLocaleString('ko-KR')}건${failures.length ? ` · 실패 ${failures.length} (${failures[0]})` : ''}`);
  return { ...EMPTY, planned: done + failures.length, done, routes: done, rows, failed: failures.length, remaining: due.length - done, partnerDown: consecFail >= 3 };
}

/**
 * 노선들을 예산만큼 수집한다.
 *
 * @param {object} o
 * @param {'range'|'calendar'} o.mode  range=날짜 격자, calendar=1년치 출발일별 최저가
 * @param {boolean} [o.force]  최근에 받은 노선도 다시 받을지 (사람이 누른 수집)
 * @param {string}  [o.from]   출발일 범위. 생략하면 오늘부터 range.horizonDays 일
 * @param {object}  [o.client] 테스트용 가짜 클라이언트
 */
export async function collectRoutes({
  cfg, mode = 'range', only = null, origin = null, regions = null, limit = Infinity,
  from = null, to = null, force = false, maxCalls = null,
  log = console.log, onProgress = null, client = null, keepOpen = false,
}) {
  const n = cfg.naver ?? {};
  const db = getDb();
  const capturedAt = new Date().toISOString();
  const ymd = (t) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  const today = ymd(Date.now());
  const windowed = Boolean(from) && mode === 'range';
  const end = windowed ? (to || from) : ymd(Date.now() + (cfg.range?.horizonDays ?? 180) * DAY);
  const start = windowed ? from : today;
  const scope = windowed ? `range:${start}:${end}` : mode;

  const wanted = regions?.length ? new Set(regions) : null;
  let routes = allRoutes(cfg).filter((r) => !wanted || wanted.has(airport(r.destination).region));
  if (only) {
    routes = allRoutes(cfg).filter((r) => r.destination === only && (!origin || r.origin === origin));
    if (!routes.length) routes = [{ origin: origin ?? cfg.origin, destination: only }];
  }
  routes = routes.slice(0, limit);

  const { due, total } = routeQueue(cfg, { mode, routes, scope, force });
  const budget = maxCalls ?? n.maxCallsPerRun ?? 240;
  if (!due.length) return EMPTY;                 // 받을 게 없으면 Chrome 도 띄우지 않는다

  const api = client ?? openNaver(cfg, log);
  // 기간을 따로 고른 수집도 평소에 알아낸 조각에서 출발하면 헛걸음이 준다.
  const known = windowed ? getRouteScans('range') : null;

  log(`[네이버항공권·${mode}] 노선 ${due.length}곳 (전체 ${total}) · ${start} ~ ${end} · 호출 최대 ${budget}회 · Chrome 창이 열립니다 (닫지 마세요)`);

  const runId = startRun(`naver:${mode}`);
  const chunk = Math.max(1, n.concurrency ?? 5);
  const t0 = Date.now();
  const fresh = total - due.length;
  const waiting = [...due];
  const tasks = [];
  const failures = [];
  let calls = 0;
  let rows = 0;
  let failed = 0;
  let consecFail = 0;
  let finished = 0;
  let stoppedEarly = null;

  const begin = (r) => {
    const [lo, hi] = stayRange(cfg, r);
    const route = { ...r, lo, hi, open: 0, ok: true, leaves: [] };
    const yearly = mode === 'calendar' || r.tripType === 'OW';   // 편도는 한 번이면 1년치가 다 온다
    const parts = yearly ? [null]
      : (usablePlan(r.plan, lo, hi) ?? usablePlan(known?.get(keyOf(r))?.plan, lo, hi) ?? [[lo, hi]]);
    for (const nights of parts) { route.open++; tasks.push({ route, nights }); }
  };

  const direct = mode === 'direct';             // 직항만 거른 격자. 따로 둔다
  const save = (task, list) => {
    for (const r of list) {
      (direct ? insertDirect : insertSnapshot)({
        capturedAt, capturedDate: today,
        origin: task.route.origin, destination: task.route.destination, tripType: task.route.tripType,
        departDate: r.departDate, returnDate: r.returnDate, stayNights: r.stayNights,
        daysAhead: diffDays(today, r.departDate),
        price: r.price, currency: cfg.currency,
        carrier: null, stops: r.stops ?? null, durationMin: null, source: `naver:${mode}`,
      });
    }
    rows += list.length;
  };

  const settle = (task, res) => {
    const { route, nights } = task;
    route.open--;
    if (res.error) {
      failed++; consecFail++; route.ok = false;
      failures.push(`${route.origin}-${route.destination}: ${res.error}`);
      if (failed <= 3) log(`  [실패] ${route.origin}-${route.destination}: ${res.error}`);
    } else {
      consecFail = 0;
      const keep = res.rows.filter((r) => route.tripType === 'OW'
        || (r.stayNights != null && r.stayNights >= route.lo && r.stayNights <= route.hi));
      if (!nights) {
        save(task, keep);
      } else {
        const inWindow = keep.filter((r) => r.departDate >= start && r.departDate <= end);
        if (covers(res, nights, end)) {
          save(task, inWindow);
          route.leaves.push([...nights, inWindow.length]);
        } else {
          // 이미 시작한 노선은 예산을 조금 넘기더라도 끝낸다. 반쪽만 받으면 다음에 처음부터 다시 해야 한다.
          const parts = splitRange(nights, res.rows, today, end);
          route.open += parts.length;
          tasks.unshift(...parts.map((p) => ({ route, nights: p })));
        }
      }
    }
    if (route.open === 0) {
      markRouteScan(scope, route, {
        ok: route.ok, plan: route.ok && route.leaves.length ? tidyPlan(route.leaves) : null,
      });
      if (route.ok) finished++;
    }
  };

  try {
    while (!stoppedEarly) {
      while (tasks.length < chunk && waiting.length && calls + tasks.length < budget) begin(waiting.shift());
      if (!tasks.length) break;
      const group = tasks.splice(0, chunk);
      calls += group.length;

      let results;
      try {
        results = await api.minPricesBatch(group.map(({ route, nights }) => ({
          origin: route.origin, destination: route.destination, tripType: route.tripType,
          byDeparture: !nights, nights, nonStop: direct || cfg.nonStopOnly,
        })));
      } catch (e) {                               // 페이지가 통째로 죽은 경우
        results = group.map(() => ({ error: e.message }));
        await api.close();                        // 다음 묶음에서 새로 띄운다
      }

      // 통신을 기다리는 동안 DB 를 잠그지 않도록, 쓰는 순간에만 트랜잭션을 연다.
      db.exec('BEGIN');
      try {
        group.forEach((task, i) => settle(task, results[i]));
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }

      const secPerCall = (Date.now() - t0) / 1000 / calls;
      const callsLeft = Math.min(Math.max(0, budget - calls), finished ? Math.ceil((calls / finished) * (due.length - finished)) : Infinity);
      onProgress?.({
        mode, done: fresh + finished, total, rows, failed, calls,
        etaSec: Math.round(callsLeft * secPerCall),
      });
      if (consecFail >= (n.abortAfterConsecutiveFailures ?? 8)) {
        stoppedEarly = `연속 ${consecFail}건 실패 — 요청이 차단된 것으로 판단해 중단합니다`;
        log(`  [중단] ${stoppedEarly}`);
      }
    }
  } finally {
    if (!keepOpen) await api.close();
    endRun(runId, {
      routes: calls, inserted: calls - failed, failed,
      note: `rows=${rows} routes=${finished}/${due.length}${stoppedEarly ? ` STOP:${stoppedEarly}` : ''} ${failures.slice(0, 6).join(' | ')}`.trim(),
    });
  }

  const remaining = due.length - finished;
  const blocked = Boolean(stoppedEarly) || (calls > 0 && failed >= calls * 0.5);
  log(`[완료] 노선 ${finished}/${due.length} · 호출 ${calls}회 · ${rows.toLocaleString('ko-KR')}행 · 실패 ${failed}건 · ${((Date.now() - t0) / 1000).toFixed(0)}초`);
  if (remaining) log(`[진행] 노선 ${remaining}곳이 남았습니다. 다음 실행이 이어받습니다.`);
  if (blocked) log('[안내] 요청이 차단된 것으로 보입니다. 잠시 뒤 다시 실행하세요.');
  return { planned: calls, done: calls - failed, routes: finished, rows, filled: 0, failed, nextIndex: 0, remaining, stoppedEarly, blocked };
}
