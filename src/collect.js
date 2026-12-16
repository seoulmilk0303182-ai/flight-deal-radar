// 가격 수집기.
//   node src/collect.js                        오래된 노선부터 날짜 격자 채우기 (range)
//   node src/collect.js --date=2026-10-07      그 날짜 출발편만 전체 목적지 조회 (scan)
//   node src/collect.js --dest=NRT             한 목적지만 (range)
//   node src/collect.js --mode=calendar        목적지별 1년치 출발일 달력
//   node src/collect.js --mode=verify          노선별 최저가를 실제 검색으로 확인 (일반가)
//   node src/collect.js --mode=partner         Travelpayouts 대조 가격 (.env 토큰 필요)
//   node src/collect.js --mode=depth --dest=NRT  빠진 체류일수까지 보충 (느림)
//   node src/collect.js --limit=10             목적지 10개만
//   node src/collect.js --dry-run              계획만 출력
//   node src/collect.js --mock                 가짜 데이터
import { loadConfig, convert, allRoutes, originFor } from './config.js';
import { Amadeus } from './amadeus.js';
import { NaverFlights } from './sources/naver-chrome.js';
import { collectRoutes, collectVerify, collectPartner, verifyQueue, openNaver, routeQueue } from './routescan.js';
import {
  getDb, insertSnapshot, upsertMetrics, usageThisMonth, startRun, endRun,
  getCursor, setCursor,
} from './db.js';
import { distanceFromOrigin, airport } from './airports.js';
import { stayRange } from './overnight.js';

const DAY = 86_400_000;

// 날짜는 전부 한국 시각 기준. UTC 로 찍으면 자정~오전 9시 사이에 하루가 밀린다.
export const ymd = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
export const addDays = (base, n) => new Date(new Date(base).getTime() + n * DAY);

/**
 * 목적지 × 출발일 × 체류박수 조합으로 조회 계획을 만든다.
 *
 * 두 가지 용도로 쓴다.
 *  - 넓게(scan): 모든 목적지를 적은 조합으로 훑어 "어디가 싼가" 를 본다.
 *  - 깊게(depth): 목적지 하나를 촘촘히 훑어 "언제 며칠 가는 게 좋은가" 를 본다.
 */
export function buildPlan(cfg, {
  today = new Date(), limit = Infinity, only = null, mode = 'depth', regions = null,
} = {}) {
  const offsets = mode === 'scan' ? (cfg.scan?.offsets ?? cfg.departOffsets) : cfg.departOffsets;
  const stays = mode === 'scan' ? (cfg.scan?.stays ?? cfg.stayNights) : cfg.stayNights;
  return planFor(cfg, pickRoutes(cfg, { only, limit, regions }), offsets, stays, today);
}

/** 화면에서 권역을 골라뒀으면 그 권역 목적지만 받는다. */
export function pickRoutes(cfg, { only = null, limit = Infinity, regions = null } = {}) {
  if (only) return [{ origin: originFor(cfg, only), destination: only }];
  const wanted = regions?.length ? new Set(regions) : null;
  return allRoutes(cfg)
    .filter((r) => !wanted || wanted.has(airport(r.destination).region))
    .slice(0, limit);
}

function planFor(cfg, routes, offsets, stays, today) {
  const plan = [];
  for (const { origin, destination } of routes) {
    for (const offset of offsets) {
      const departDate = ymd(addDays(today, offset));
      for (const tripType of cfg.tripTypes) {
        if (tripType === 'OW') {
          plan.push({ origin, destination, tripType, departDate, returnDate: null, daysAhead: offset, stayNights: null });
        } else {
          for (const nights of stays) {
            plan.push({
              origin, destination, tripType, departDate,
              returnDate: ymd(addDays(today, offset + nights)),
              daysAhead: offset, stayNights: nights,
            });
          }
        }
      }
    }
  }
  return plan;
}

// ---------------------------------------------------------------- mock 생성기

function hash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}

/**
 * 결정론적 가짜 가격. 거리 기반 기본가에 성수기·잔여일수·요일·노이즈를 곱한다.
 * 실제 항공권 가격 곡선의 모양(단거리는 거리당 단가가 비싸고, 임박할수록 오름)을 흉내낸다.
 */
export function mockPrice({ origin, destination, tripType, departDate, capturedDate, daysAhead }) {
  const km = distanceFromOrigin(destination, origin) ?? 3000;
  const base = 45_000 + 62 * km ** 0.92;                       // 거리 체감 곡선
  const rt = tripType === 'RT' ? 1.78 : 1;
  const month = Number(departDate.slice(5, 7));
  const peak = [1.0, 0.92, 0.95, 0.98, 1.0, 1.05, 1.28, 1.32, 1.0, 1.02, 0.94, 1.15][month - 1];
  const urgency = daysAhead <= 7 ? 1.35 : daysAhead <= 21 ? 1.12 : daysAhead <= 60 ? 1.0 : 0.94;
  const dow = [1.06, 0.97, 0.95, 0.96, 1.02, 1.12, 1.08][new Date(`${departDate}T00:00:00Z`).getUTCDay()];
  const routeBias = 0.85 + 0.3 * hash32(`route:${destination}:${tripType}`);
  const drift = 1 + 0.13 * Math.sin(new Date(`${capturedDate}T00:00:00Z`).getTime() / (DAY * 47));
  const noise = 0.88 + 0.24 * hash32(`${destination}|${tripType}|${departDate}|${capturedDate}`);
  return Math.round((base * rt * peak * urgency * dow * routeBias * drift * noise) / 100) * 100;
}

function mockRow(job, capturedDate, currency) {
  const price = mockPrice({ ...job, capturedDate });
  const carriers = ['KE', 'OZ', 'LJ', 'TW', '7C', 'BX', 'RS', 'ZE'];
  return {
    price, currency,
    carrier: carriers[Math.floor(hash32(`c:${job.destination}:${capturedDate}`) * carriers.length)],
    stops: hash32(`s:${job.destination}:${job.departDate}`) > 0.62 ? 1 : 0,
    durationMin: Math.round(60 + (distanceFromOrigin(job.destination, job.origin) ?? 3000) / 12),
  };
}

// ------------------------------------------------------------------ 수집 실행

/** 설정·환경·CLI 플래그를 종합해 실제로 쓸 소스를 정한다. */
export function resolveSource(cfg, { mock = false, source = null } = {}) {
  if (mock) return 'mock';
  const want = source ?? cfg.source ?? 'naver';
  if (want === 'amadeus' && !Amadeus.fromEnv()) return 'mock';   // 키 없으면 mock 으로 안전 강등
  return want;
}

export async function collect({
  mock = false, limit = Infinity, dryRun = false, source = null,
  mode = null, only = null, origin = null, departDate = null, log = console.log, onProgress = null,
  maxCalls = null, departFrom = null, departTo = null, stayMin = null, stayMax = null, regions = null, force = true,
} = {}) {
  const cfg = loadConfig();
  const within = { departFrom: departFrom ?? departDate, departTo: departFrom ? departTo || departFrom : departDate, stayMin, stayMax };
  getDb();
  const src = resolveSource(cfg, { mock, source });

  if (src === 'naver') {
    // 며칠만 고른 수집은 날짜마다 부르는 게 싸고, 그보다 길면 기간을 통째로 받는 게 싸다.
    const days = departFrom ? daysBetween(departFrom, departTo || departFrom) + 1 : (departDate ? 1 : null);
    const pick = mode ?? (days != null && days <= SHORT_SPAN ? 'scan' : 'range');
    if (pick === 'partner') return collectPartner({ cfg, only, force, log, onProgress });
    const check = { cfg, only, origin, regions, within, log, onProgress };
    if (pick === 'verify' || pick === 'overnight') {
      const overnight = pick === 'overnight';        // 1박 2일 표만 따로
      if (dryRun) {
        const { due, total } = verifyQueue(cfg, { overnight });
        log(`[계획·${pick}] 노선 ${total}곳 중 ${due.length}곳의 일반가를 확인할 때가 됐습니다`);
        return { planned: due.length, inserted: 0, failed: 0 };
      }
      // 사람이 시킨 확인(force)은 한도 때문에 나눠서라도 끝까지 한다.
      return collectVerify({ ...check, overnight, force, untilDone: force, maxRoutes: Number.isFinite(limit) ? limit : null });
    }
    const routed = pick === 'range' || pick === 'calendar' || pick === 'direct';
    if (routed && dryRun) {
      const { due, total } = routeQueue(cfg, { mode: pick });
      log(`[계획·${pick}] 노선 ${total}곳 중 ${due.length}곳이 받을 때가 됐습니다 (나머지는 최근에 받음)`);
      return { planned: due.length, inserted: 0, failed: 0 };
    }
    if (!dryRun) {
      // 사람이 누른 수집(mode 생략)은 그 조건의 일반가 확인까지 이어서 한다.
      const andVerify = !mode || (routed && only);
      const client = andVerify && routed ? openNaver(cfg, log) : null;
      try {
        const r = routed
          ? await collectRoutes({
            // 한 시간 안에 받은 노선은 다시 받지 않는다. 다시 누르면 남은 노선과 일반가 확인으로 넘어간다.
            cfg: mode || only ? cfg : { ...cfg, range: { ...cfg.range, refreshHours: 1 } }, force: mode || only ? force : false,
            mode: pick, only, origin, regions, limit, log, onProgress, maxCalls,
            from: departFrom ?? departDate, to: departTo, client, keepOpen: Boolean(client),
          })
          : await collectViaNaver({ cfg, limit, log, mode: pick, only, origin, departDate, onProgress, maxCalls, departFrom, departTo, regions });
        if (!andVerify || r.blocked) return r;
        const v = await collectVerify({ ...check, force: true, untilDone: true, client, keepOpen: Boolean(client) });
        return { ...r, planned: r.planned + v.planned, done: r.done + v.done, failed: r.failed + v.failed, verified: v.routes, blocked: v.blocked };
      } finally {
        await client?.close();
      }
    }
  }

  const client = src === 'amadeus' ? Amadeus.fromEnv() : null;
  const useMock = src === 'mock';

  const today = new Date();
  const capturedDate = ymd(today);
  const capturedAt = today.toISOString();
  const plan = buildPlan(cfg, { today, limit, mode: mode ?? 'scan', only });

  if (dryRun) {
    log(`[계획·${mode ?? 'scan'}] 목적지 ${new Set(plan.map((p) => p.destination)).size}곳 · 조회 ${plan.length}건`);
    for (const p of plan.slice(0, 15)) {
      log(`  ${p.origin}→${p.destination} ${p.tripType} ${p.departDate}${p.returnDate ? ` ~ ${p.returnDate}` : ''}`);
    }
    if (plan.length > 15) log(`  ... 외 ${plan.length - 15}건`);
    return { planned: plan.length, inserted: 0, failed: 0 };
  }

  if (!useMock) {
    const used = usageThisMonth();
    const projected = Number(used.calls) + plan.length + (cfg.usePriceMetrics ? cfg.destinations.length : 0);
    log(`[쿼터] 이번 달 ${used.calls}회 사용 · 이번 실행 예상 +${plan.length}회 (예산 ${cfg.monthlyCallBudget})`);
    if (projected > cfg.monthlyCallBudget) {
      log(`[경고] 월 호출 예산을 초과합니다(${projected} > ${cfg.monthlyCallBudget}). config.json 의 destinations/departOffsets 를 줄이세요.`);
    }
  }

  const runId = startRun(useMock ? 'mock' : 'amadeus');
  let inserted = 0;
  let failed = 0;
  const failures = [];

  for (const job of plan) {
    try {
      let offer;
      if (useMock) {
        offer = mockRow(job, capturedDate, cfg.currency);
      } else {
        const raw = await client.cheapestOffer({
          origin: job.origin,
          destination: job.destination,
          departureDate: job.departDate,
          returnDate: job.returnDate ?? undefined,
          adults: cfg.adults,
          currency: cfg.currency,
          nonStop: cfg.nonStopOnly,
          max: cfg.maxOffersPerCall,
        });
        if (!raw) { failed++; failures.push(`${job.destination} ${job.departDate}: 오퍼 없음`); continue; }
        const price = convert(raw.price, raw.currency, cfg.currency, cfg.fx);
        if (price == null) {
          failed++; failures.push(`${job.destination}: ${raw.currency} 환율 미설정`); continue;
        }
        offer = { ...raw, price, currency: cfg.currency };
      }

      insertSnapshot({
        capturedAt, capturedDate,
        origin: job.origin, destination: job.destination, tripType: job.tripType,
        departDate: job.departDate, returnDate: job.returnDate,
        daysAhead: job.daysAhead, stayNights: job.stayNights,
        price: offer.price, currency: offer.currency, carrier: offer.carrier,
        stops: offer.stops, durationMin: offer.durationMin,
        source: useMock ? 'mock' : 'amadeus:offers',
      });
      inserted++;
      if (inserted % 10 === 0) log(`  ...${inserted}/${plan.length} 수집`);
    } catch (e) {
      failed++;
      failures.push(`${job.destination} ${job.departDate}: ${e.message}`);
    }
  }

  // 가격 사분위수(과거 예약 기반 baseline) — 목적지당 1회, 첫 출발일 기준
  if (!useMock && cfg.usePriceMetrics) {
    const firstOffset = cfg.departOffsets[0];
    const departDate = ymd(addDays(today, firstOffset));
    const staleBefore = new Date(Date.now() - 7 * DAY).toISOString();
    const fresh = getDb().prepare(
      `SELECT destination FROM price_metrics
        WHERE origin=? AND depart_date=? AND fetched_at > ?`,
    ).all(cfg.origin, departDate, staleBefore).map((r) => r.destination);
    const freshSet = new Set(fresh);

    for (const destination of cfg.destinations.slice(0, limit)) {
      if (freshSet.has(destination)) continue;
      for (const tripType of cfg.tripTypes) {
        try {
          const m = await client.priceMetrics({
            origin: cfg.origin, destination, departureDate: departDate,
            currency: cfg.currency, oneWay: tripType === 'OW',
          });
          if (!m) continue;
          const scale = (v) => (v == null ? null : convert(v, m.currency, cfg.currency, cfg.fx));
          upsertMetrics({
            origin: cfg.origin, destination, departDate, tripType, currency: cfg.currency,
            minimum: scale(m.minimum), q1: scale(m.q1), median: scale(m.median),
            q3: scale(m.q3), maximum: scale(m.maximum),
          });
        } catch {
          // 사분위수는 지원 노선이 제한적 — 실패해도 수집 자체는 성공으로 본다.
        }
      }
    }
  }

  endRun(runId, { routes: plan.length, inserted, failed, note: failures.slice(0, 20).join(' | ') });
  log(`[완료] ${useMock ? 'MOCK' : 'Amadeus'} · 성공 ${inserted} · 실패 ${failed}`);
  if (failures.length) log(`[실패 예시] ${failures.slice(0, 5).join('\n           ')}`);
  return { planned: plan.length, inserted, failed };
}

const daysBetween = (from, to) =>
  Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / DAY);

/** 이 일수 이하로 고른 기간은 하루에 한 번씩 부르는 편이 호출이 적다. */
const SHORT_SPAN = 4;

/**
 * 네이버항공권 — 출발일을 하나씩 지정하는 수집. 날짜를 콕 집었을 때만 쓴다.
 * 격자 전체를 채우는 건 호출이 훨씬 적은 routescan.js 가 맡는다.
 *
 *   scan  : 목적지 × 고른 출발일 → 각 출발일의 체류 전부
 *   depth : 목적지 1곳 × 연속 출발일 + 빠진 체류일수 보충
 */
export async function collectViaNaver({
  cfg, limit = Infinity, log = console.log, resume = true,
  mode = 'scan', only = null, origin = null, departDate = null, onProgress = null, maxCalls = null,
  departFrom = null, departTo = null, regions = null,
} = {}) {
  const today = new Date();
  const capturedDate = ymd(today);
  const capturedAt = today.toISOString();
  const n = cfg.naver ?? {};
  const db = getDb();

  const routes = only && origin
    ? [{ origin, destination: only }] : pickRoutes(cfg, { only, limit, regions });
  const wantStays = [...new Set(cfg.stayNights ?? [])].sort((a, b) => a - b);

  // 호출 목록. 한 항목이 여러 조합을 가져온다.
  let dates;
  if (departFrom) {
    const span = daysBetween(departFrom, departTo || departFrom) + 1;
    dates = Array.from({ length: span }, (_, i) => ymd(addDays(`${departFrom}T00:00:00Z`, i)));
  } else if (departDate) {
    dates = [departDate];
  } else if (mode === 'depth') {
    // 띄엄띄엄한 며칠이 아니라 연속 구간을 훑는다. 그래야 격자가 촘촘히 찬다.
    const from = cfg.depth?.fromOffset ?? 7;
    const span = cfg.depth?.days ?? 30;
    dates = Array.from({ length: span }, (_, i) => ymd(addDays(today, from + i)));
  } else {
    dates = (cfg.scan?.offsets ?? cfg.departOffsets).map((o) => ymd(addDays(today, o)));
  }
  const jobs = routes.flatMap((r) => dates.map((d) => ({ ...r, departDate: d })));

  // 네이버는 연속 호출 ~280회쯤에서 응답을 끊는다. 예산만큼만 돌고 커서를 남긴다.
  const budget = maxCalls ?? n.maxCallsPerRun ?? 240;
  const signature = JSON.stringify([mode, only, departDate, departFrom, departTo, routes.map((r) => `${r.origin}-${r.destination}`), cfg.departOffsets, cfg.scan, cfg.tripTypes]);
  const start = resume && jobs.length ? Math.min(getCursor(signature), jobs.length - 1) : 0;
  const slice = jobs.slice(start, start + budget);

  const client = new NaverFlights({
    delayMs: n.delayMs ?? 500,
    jitterMs: n.jitterMs ?? 400,
    callTimeoutMs: n.callTimeoutMs ?? 15_000,
    headless: n.headless ?? false,
    offscreen: n.offscreen ?? false,
    onWarn: (m) => log(`  [!] ${m}`),
  });

  const runId = startRun(`naver:${mode}`);
  let done = 0;
  let rows = 0;
  let filled = 0;
  let failed = 0;
  let consecFail = 0;
  let stoppedEarly = null;
  const pendingFills = [];
  const fillMissing = (cfg.depth?.fillMissing ?? true) && mode === 'depth';
  let lastDone = start - 1;
  const failures = [];

  const perCall = (n.delayMs ?? 500) + (n.jitterMs ?? 400) / 2 + 90;
  const scopeNote = [
    regions?.length ? regions.join('·') : null,
    departFrom ? `${departFrom}${departTo && departTo !== departFrom ? `~${departTo}` : ''} 출발` : null,
  ].filter(Boolean).join(' / ');
  log(`[네이버항공권·${mode}${scopeNote ? ` · ${scopeNote}` : ''}] 호출 ${slice.length}건${start ? ` (전체 ${jobs.length} 중 ${start + 1}번째부터)` : ''} · 예상 ${Math.max(1, Math.round((slice.length * perCall) / 60_000))}분 · Chrome 창이 열립니다 (닫지 마세요)`);

  const put = (origin, destination, tripType, r) => {
    insertSnapshot({
      capturedAt, capturedDate,
      origin, destination, tripType,
      departDate: r.departDate, returnDate: r.returnDate,
      stayNights: r.stayNights, daysAhead: daysBetween(capturedDate, r.departDate),
      price: r.price, currency: cfg.currency,
      carrier: null, stops: null, durationMin: null,
      source: `naver:${mode}`,
    });
    rows++;
  };

  const t0 = Date.now();
  const chunk = Math.max(1, n.concurrency ?? 5);
  try {
    db.exec('BEGIN');
    for (let i = 0; i < slice.length; i += chunk) {
      const group = slice.slice(i, i + chunk);
      try {
        for (const tripType of cfg.tripTypes) {
          // 한 번의 브라우저 왕복으로 group.length 건을 동시에 조회한다.
          const results = await client.minPricesBatch(group.map((job) => ({
            origin: job.origin,
            destination: job.destination,
            tripType,
            departDate: job.departDate,
            nonStop: cfg.nonStopOnly,
          })));

          for (const [k, res] of results.entries()) {
            const job = group[k];
            if (res.error) {
              failed++;
              consecFail++;
              failures.push(`${job.destination} ${job.departDate}: ${res.error}`);
              if (failed <= 3) log(`  [실패] ${job.destination} ${job.departDate}: ${res.error}`);
              continue;
            }
            // 당일 왕복(0박)이나 두 달짜리(56박)까지 딸려오므로 원하는 범위로 자른다.
            const usable = res.rows.filter((r) => {
              if (tripType === 'OW') return true;
              const [lo, hi] = stayRange(cfg, job);
              return r.stayNights != null && r.stayNights >= lo && r.stayNights <= hi;
            });
            for (const r of usable) put(job.origin, job.destination, tripType, r);
            done++;
            consecFail = 0;

            // depth 모드에서만, minPricesByDate 가 주지 않는 체류일수를 모아뒀다가
            // 아래에서 한꺼번에 보충한다. 한 건씩 순차로 부르면 그것만으로 몇 분이 간다.
            if (mode === 'depth' && tripType === 'RT' && fillMissing) {
              const have = new Set(usable.map((r) => r.stayNights));
              for (const nights of wantStays) {
                if (have.has(nights) || nights < stayRange(cfg, job)[0]) continue;
                pendingFills.push({
                  origin: job.origin, destination: job.destination, tripType,
                  departDate: job.departDate, stayNights: nights,
                  returnDate: ymd(addDays(`${job.departDate}T00:00:00Z`, nights)),
                  nonStop: cfg.nonStopOnly,
                });
              }
            }
          }
        }
      } catch (e) {
        // 배치 자체가 통째로 실패한 경우 (페이지 죽음 등)
        failed += group.length;
        consecFail += group.length;
        failures.push(`배치 ${group[0]?.destination}…: ${e.message}`);
        log(`  [실패] 배치 ${group.length}건: ${e.message}`);
      }

      lastDone = start + Math.min(i + chunk, slice.length) - 1;
      const seen = Math.min(i + chunk, slice.length);
      const pace = (Date.now() - t0) / seen;
      const left = Math.round((pace * (slice.length - seen)) / 1000);
      onProgress?.({ done: seen, total: slice.length, rows, failed, etaSec: left, mode });

      if (seen % (chunk * 5) < chunk || seen === slice.length) {
        db.exec('COMMIT');
        db.exec('BEGIN');
        log(`  ${seen}/${slice.length} · ${rows.toLocaleString('ko-KR')}행 · 실패 ${failed} · 남은 시간 약 ${Math.floor(left / 60)}분 ${left % 60}초`);
      }

      if (consecFail >= (n.abortAfterConsecutiveFailures ?? 8)) {
        stoppedEarly = `연속 ${consecFail}건 실패 — 요청이 차단된 것으로 판단해 중단합니다`;
        log(`  [중단] ${stoppedEarly}`);
        break;
      }
    }
    // 빠진 체류일수 보충 — 여기서 한꺼번에, 동시에.
    for (let i = 0; i < pendingFills.length && !stoppedEarly; i += chunk) {
      const group = pendingFills.slice(i, i + chunk);
      try {
        const out = await client.spotBatch(group);
        for (const [k, spot] of out.entries()) {
          if (!spot) continue;
          const j = group[k];
          put(j.origin, j.destination, j.tripType, {
            departDate: j.departDate, returnDate: j.returnDate,
            stayNights: j.stayNights, price: spot.price,
          });
          filled++;
        }
      } catch (e) {
        failures.push(`보충 ${group[0]?.destination}: ${e.message}`);
      }
      onProgress?.({
        done: slice.length, total: slice.length, rows, failed,
        etaSec: 0, mode, phase: 'fill',
        fillDone: Math.min(i + chunk, pendingFills.length), fillTotal: pendingFills.length,
      });
    }
    if (pendingFills.length) {
      db.exec('COMMIT');
      db.exec('BEGIN');
      log(`  보충 ${filled}/${pendingFills.length}건 (빠진 체류일수)`);
    }

    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* 이미 닫혔을 수 있다 */ }
    throw e;
  } finally {
    await client.close();
  }

  const nextIndex = lastDone + 1 >= jobs.length ? 0 : lastDone + 1;
  setCursor(signature, nextIndex);

  endRun(runId, {
    routes: slice.length, inserted: done, failed,
    note: `rows=${rows} filled=${filled} next=${nextIndex}${stoppedEarly ? ` STOP:${stoppedEarly}` : ''} ${failures.slice(0, 6).join(' | ')}`.trim(),
  });
  // 전부 실패했거나 절반 넘게 실패하면 개별 오류가 아니라 차단으로 본다.
  // 화면에서 "완료" 가 아니라 "막혔습니다" 로 안내해야 하기 때문.
  const blocked = Boolean(stoppedEarly)
    || (slice.length > 0 && (failed === slice.length || failed >= slice.length * 0.5));

  log(`[완료] 호출 ${done}/${slice.length} · ${rows.toLocaleString('ko-KR')}행${filled ? ` (보충 ${filled})` : ''} · 실패 ${failed}건 · ${((Date.now() - t0) / 1000).toFixed(0)}초`);
  if (nextIndex) log(`[진행] 전체 ${jobs.length}건 중 ${nextIndex}까지 완료. 다음 실행이 이어받습니다.`);
  if (blocked) log('[안내] 요청이 차단된 것으로 보입니다. 30분쯤 뒤 다시 실행하세요.');
  return { planned: slice.length, done, rows, filled, failed, nextIndex, stoppedEarly, blocked };
}
/** QoQ 비교를 바로 볼 수 있도록 과거 히스토리를 mock 으로 역채움. */
export async function seedDemo(days = 200, { log = console.log } = {}) {
  const cfg = loadConfig();
  getDb();
  const today = new Date();
  let inserted = 0;

  for (let back = days; back >= 0; back -= 1) {
    const capturedAt = new Date(today.getTime() - back * DAY);
    const capturedDate = ymd(capturedAt);
    const plan = buildPlan(cfg, { today: capturedAt });
    for (const job of plan) {
      const offer = mockRow(job, capturedDate, cfg.currency);
      insertSnapshot({
        capturedAt: capturedAt.toISOString(), capturedDate,
        origin: job.origin, destination: job.destination, tripType: job.tripType,
        departDate: job.departDate, returnDate: job.returnDate,
        daysAhead: job.daysAhead, stayNights: job.stayNights,
        price: offer.price, currency: offer.currency, carrier: offer.carrier,
        stops: offer.stops, durationMin: offer.durationMin,
        source: 'mock',
      });
      inserted++;
    }
    if (back % 50 === 0) log(`  ...${capturedDate} 까지 ${inserted}행`);
  }
  log(`[데모 시드 완료] ${days + 1}일치 · ${inserted}행`);
  return inserted;
}

// ------------------------------------------------------------------------ CLI

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
    process.argv[1]?.endsWith('collect.js')) {
  const args = process.argv.slice(2);
  const flag = (name) => args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  const val = (name, dflt) => {
    const f = flag(name);
    if (!f) return dflt;
    const [, v] = f.split('=');
    return v === undefined ? true : v;
  };

  const seed = flag('seed-demo');
  if (seed) {
    await seedDemo(Number(val('seed-demo', 200)) || 200);
  } else {
    const only = flag('dest') ? String(val('dest', '')).toUpperCase() : null;
    const date = flag('date') ? String(val('date', '')) : null;
    await collect({
      mock: Boolean(flag('mock')),
      source: flag('source') ? String(val('source', null)) : null,
      limit: Number(val('limit', Infinity)) || Infinity,
      dryRun: Boolean(flag('dry-run')),
      mode: flag('mode') ? String(val('mode', 'range')) : null,   // 생략하면 조건을 보고 고른다
      only,
      departDate: date,
    });
  }
}
