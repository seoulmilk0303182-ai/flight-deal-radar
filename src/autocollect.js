// 백그라운드 수집 — 차단당하지 않는 선에서 최대한 빨리.
//
// 차단 기준은 추측하지 않고 직접 쟀다 (tools/probe-limit.js, probe-sustain.js):
//   · 쉰 뒤 첫 묶음은 약 330회까지 통과한다. 3초에 320회를 몰아쳐도 전부 성공하므로
//     초당 속도가 아니라 누적 횟수 기준이다.
//   · 막힌 뒤 2분 지나 확인했을 때는 이미 통과했다. 다만 --recover 가 2분 간격으로
//     찔러보므로 그보다 잘게는 못 쟀다. "정확히 2분" 이 아니라 "2분 안" 이다.
//   · 하지만 260회 묶음을 150초 간격으로 반복하면 매번 30~48%가 실패한다.
//
// 즉 "한도가 리셋된다" 가 아니라 **토큰 버킷** 이다.
//   용량 ~330개, 초당 얼마씩 다시 채워진다. 쉬고 오면 가득 차 있으니 한 번은 크게 받을 수 있지만,
//   계속 받으려면 채워지는 속도만큼만 가능하다.
//
// 그래서 조절은 아주 단순하게 한다: **직전 묶음에서 실제로 통과한 건수가 곧 충전량이다.**
//   다음 묶음 = 직전 성공 건수 × 0.95 (약간의 여유)
//   한 번도 안 막혔으면 아직 천장을 못 본 것이므로 10% 올려본다
// 이렇게 두면 몇 주기 안에 그때그때의 실제 충전 속도로 수렴한다.
import { collect } from './collect.js';
import { loadConfig } from './config.js';
import { routeQueue, verifyQueue, partnerQueue } from './routescan.js';

// 먼저 넓게 훑고 나서 촘촘한 격자를 채운다.
//   calendar : 노선당 1호출로 1년치 출발일 최저가
//   range    : 노선당 몇 호출로 앞으로 180일 × 체류 전부
//   partner  : Travelpayouts 대조 가격 (토큰이 있을 때만)
//   verify   : 노선마다 제일 싼 표를 실제로 검색해 일반가 확인 + 그 표의 지난 일반가
//   overnight: 1박 2일로 다녀올 만한 노선의 1박 표를 따로 확인 (항공편 시각까지)
// 모두 최근에 받은 노선은 건너뛴다. 전부 최신이면 아무것도 부르지 않고 쉰다.
// direct   : 직항만 거른 날짜 격자. 다른 일을 다 끝낸 뒤에 한다
const MODES = ['calendar', 'range', 'partner', 'verify', 'overnight', 'direct'];
const QUEUES = {
  partner: partnerQueue, verify: verifyQueue,
  overnight: (cfg, o) => verifyQueue(cfg, { ...o, overnight: true }),
};
// 저장값 조회와 실제 검색은 네이버의 한도가 따로다. 한쪽이 쉬는 동안 다른 쪽을 돌린다.
const BURST_MODES = ['calendar', 'range', 'direct'];
const SEARCH_MODES = ['verify', 'overnight'];

/**
 * 지금 할 일과, 할 일이 없다면 다음 일이 생기는 시각.
 * 내 몫이 남은 일을 먼저 고른다. 어느 일에도 내 몫이 없을 때만 밀린 남의 몫을 거든다(help).
 */
export function nextWork(cfg, now = Date.now(), { skip = [] } = {}) {
  let wakeAt = Infinity;
  let help = null;
  for (const mode of MODES) {
    if (skip.includes(mode)) continue;
    const q = QUEUES[mode]?.(cfg, { now }) ?? routeQueue(cfg, { mode, now });
    if (q.mine ?? q.due.length) return { mode, due: q.due.length };
    if (q.due.length) help ??= { mode, due: q.due.length, help: true };
    if (q.nextDueAt) wakeAt = Math.min(wakeAt, q.nextDueAt);
  }
  return help ?? { mode: null, due: 0, wakeAt };
}

const IDLE_SLACK_MS = 10 * 60_000;
const MAX_SLEEP_MS = 60 * 60_000;

export class AutoCollector {
  /** @param {boolean} [o.oneLimit] 저장값 조회와 실제 검색이 한도를 함께 쓰는가 (쿠키 없이 부르는 수집 도구가 그렇다) */
  constructor({ log = console.log, oneLimit = false } = {}) {
    const cfg = loadConfig();
    const a = cfg.auto ?? {};

    this.cfg = cfg;

    this.log = log;
    this.oneLimit = oneLimit;
    this.burst = a.burstStart ?? 200;              // 한 묶음 호출 수
    this.burstMin = a.burstMin ?? 60;
    this.burstMax = a.burstMax ?? 260;             // 실측 한계 ~330 보다 여유
    this.restMs = (a.restSeconds ?? 150) * 1000;   // 실측 해제 ~120초 보다 여유
    this.restMinMs = (a.restMinSeconds ?? 120) * 1000;
    this.restMaxMs = (a.restMaxSeconds ?? 600) * 1000;
    this.blockRestMs = (a.blockRestSeconds ?? 300) * 1000;
    this.streak = 0;                               // 연달아 막힌 횟수

    this.on = false;
    this.timer = null;
    this.running = false;
    this.nextMode = MODES[0];                      // null 이면 전부 최신
    this.nextAt = null;
    this.lastRun = null;
    this.progress = null;
    this.lastPassed = null;                        // 직전 주기에 통과한 건수 = 추정 충전량
    this.burstReadyAt = 0;                         // 이때까지는 저장값 묶음을 쉰다
    this.searchReadyAt = 0;                        // 이때까지는 실제 검색을 쉰다
    this.searchRestMs = (cfg.live?.restSeconds ?? 60) * 1000;
    this.blockedAt = null;                         // 마지막으로 막힌 시각
    this.blockedUntil = null;                      // 이때쯤 풀린다 (실측 해제 ~2분 + 여유)
    this.stats = { runs: 0, calls: 0, rows: 0, failed: 0, blocked: 0, startedAt: null };
    this.isBusy = () => false;                     // 수동 수집 중인지 물어보는 훅
  }

  start() {
    if (this.on) return this.status();
    this.on = true;
    this.stats.startedAt ??= new Date().toISOString();
    this.#schedule(2_000);
    this.log(`[자동수집] 시작 — 묶음 ${this.burst}회 / 휴식 ${Math.round(this.restMs / 1000)}초 (실측 한계 330회, 해제 2분)`);
    return this.status();
  }

  /** 쉬는 중이면 지금 다시 할 일을 찾아본다. 막혀서 쉬는 중이면 그대로 둔다. */
  wake() {
    if (this.on && !this.running && !this.blockState().blocked) this.#schedule(2_000);
  }

  stop() {
    this.on = false;
    clearTimeout(this.timer);
    this.timer = null;
    this.nextAt = null;
    this.log('[자동수집] 중지');
    return this.status();
  }

  /** 막힌 뒤 쉴 시간. 쉬고 와도 또 막히면 두 배씩, 길게는 한 시간까지 물러난다. */
  get blockFor() { return Math.min(Math.max(this.blockRestMs, MAX_SLEEP_MS), this.blockRestMs * 2 ** Math.max(0, this.streak - 1)); }

  /**
   * 막혔다고 기록한다. 자동 수집뿐 아니라 사람이 누른 수집이 막혔을 때도 서버가 불러준다.
   *
   * 주의: 이건 **우리가 다시 시도할 시각** 이지 네이버가 푸는 시각이 아니다.
   * 네이버가 언제 푸는지는 알 수 없고, 애초에 토큰 버킷이라 "풀리는 순간" 이라는 게 없다.
   * 기다린 초만큼 토큰이 차오를 뿐이다 (실측 충전 속도 ≈ 1개/초).
   * 그래서 blockRestMs 는 측정값이 아니라 "이만큼 쉬면 충분히 찼겠다" 는 정책값이다.
   * 실측으로 아는 건 두 가지뿐이다 — 용량 ~330개, 그리고 2분 뒤 첫 확인 때는 이미 통과했다는 것.
   * (probe-limit.js --recover 가 2분 간격으로 찔러봐서 그보다 잘게는 재지 못했다.)
   */
  noteBlocked(fromAuto = false) {
    const now = Date.now();
    this.blockedAt = new Date(now).toISOString();
    this.blockedUntil = new Date(now + this.blockFor).toISOString();
    if (!fromAuto) {
      this.stats.blocked++;
      // 사람이 막아 놨으면 자동 수집도 그만큼 비켜 있어야 한다.
      if (this.on && !this.running) this.#schedule(this.blockFor);
    }
    return this.blockState();
  }

  /** 지금 막혀 있는지 + 해제까지 남은 초 */
  blockState() {
    if (!this.blockedUntil) return { blocked: false, at: null, until: null, secondsLeft: 0 };
    const left = Math.round((new Date(this.blockedUntil) - Date.now()) / 1000);
    return {
      blocked: left > 0,
      at: this.blockedAt,
      until: this.blockedUntil,
      secondsLeft: Math.max(0, left),
      totalSeconds: Math.round(this.blockFor / 1000),
      note: '네이버 해제 시각이 아니라 우리 재시도 간격 (토큰 버킷 — 기다린 만큼 차오른다)',
    };
  }

  /** 지금 설정으로 낼 수 있는 시간당 호출 수 (묶음 소요 ~20초 가정) */
  get ratePerHour() {
    const cycleSec = this.burst / 12 + this.restMs / 1000;   // 12회/초쯤 나온다
    return Math.round((this.burst / cycleSec) * 3600);
  }

  status() {
    return {
      on: this.on,
      running: this.running,
      progress: this.running ? this.progress : null,
      burst: this.burst,
      burstMax: this.burstMax,
      lastPassed: this.lastPassed,
      restSeconds: Math.round(this.restMs / 1000),
      ratePerHour: this.ratePerHour,
      nextAt: this.nextAt,
      nextMode: this.nextMode,
      block: this.blockState(),
      lastRun: this.lastRun,
      stats: this.stats,
    };
  }

  /** @param {boolean} [resting] 쉬는 중인 일도 넣을지 — 화면에 '다음에 할 일' 을 알릴 때 */
  #work(resting = false) {
    const now = Date.now();
    return nextWork(this.cfg, now, {
      skip: [...(now < (this.partnerRetryAt ?? 0) ? ['partner'] : []), ...(!resting && now < this.burstReadyAt ? BURST_MODES : []),
        ...(!resting && now < this.searchReadyAt ? SEARCH_MODES : [])],
    });
  }

  #schedule(ms) {
    clearTimeout(this.timer);
    this.nextAt = new Date(Date.now() + ms).toISOString();
    this.timer = setTimeout(() => this.#tick(), ms);
    this.timer.unref?.();
  }

  async #tick() {
    if (!this.on) return;

    // 사람이 직접 수집하는 중이면 비켜준다. 둘이 겹치면 차단만 앞당긴다.
    if (this.running || this.isBusy()) return this.#schedule(20_000);

    const work = this.#work();
    this.nextMode = work.mode ?? this.#work(true).mode;
    if (!work.mode) {
      const resting = [this.burstReadyAt, this.searchReadyAt].filter((t) => t > Date.now());
      if (resting.length) return this.#schedule(Math.min(...resting) - Date.now() + 500);
    }
    if (!work.mode) {
      // 노선이 하나씩 만기되는 대로 깨면 한두 건 때문에 창을 띄우게 된다. 조금 모아서 받는다.
      const ms = Number.isFinite(work.wakeAt) ? work.wakeAt - Date.now() : 0;
      return this.#schedule(Math.min(MAX_SLEEP_MS, Math.max(this.restMs, ms + IDLE_SLACK_MS)));
    }

    this.running = true;
    const { mode } = work;

    try {
      const r = await collect({
        mode, force: false, maxCalls: this.burst, log: () => {},
        onProgress: (p) => { this.progress = p; },
      });

      this.stats.runs++;
      this.stats.calls += r.planned ?? 0;
      this.stats.rows += r.rows ?? 0;
      this.stats.failed += r.failed ?? 0;
      this.lastRun = {
        at: new Date().toISOString(), mode,
        done: r.done, rows: r.rows, failed: r.failed,
        remaining: r.remaining, blocked: Boolean(r.blocked),
      };

      if (r.partnerDown) {                         // 토큰 문제는 기다린다고 풀리지 않는다. 한 시간 뒤에나 다시.
        this.partnerRetryAt = Date.now() + 3_600_000;
        this.log('[자동수집] Travelpayouts 응답 실패 — 한 시간 동안 건너뜁니다');
      }

      // 통과한 건수 = 이번 주기에 실제로 채워져 있던 토큰. 그게 다음 묶음의 크기다.
      const passed = Math.max(0, (r.planned ?? 0) - (r.failed ?? 0));
      const failRate = r.planned ? (r.failed ?? 0) / r.planned : 0;
      this.lastPassed = passed;
      if (r.planned) this.streak = r.blocked ? this.streak + 1 : 0;

      if (SEARCH_MODES.includes(mode)) {
        // 검색이 끊겨도 저장값 조회는 멀쩡하다. 검색만 길게 쉬고 묶음 크기는 건드리지 않는다.
        if (r.blocked) this.stats.blocked++;
        this.searchReadyAt = Date.now() + (r.blocked ? this.blockFor : this.oneLimit ? this.restMs : this.searchRestMs);
        if (this.oneLimit) this.burstReadyAt = this.searchReadyAt;
        this.#schedule(3_000);
      } else if (r.blocked) {
        this.stats.blocked++;
        this.noteBlocked(true);
        this.burst = Math.max(this.burstMin, Math.floor(this.burst * 0.5));
        this.restMs = Math.min(this.restMaxMs, Math.round(this.restMs * 1.3));
        this.log(`[자동수집] 막힘 — 묶음 ${this.burst}회 / 휴식 ${Math.round(this.restMs / 1000)}초로 낮추고 ${Math.round(this.blockFor / 1000)}초 쉽니다`);
        this.#schedule(this.blockFor);
      } else if (QUEUES[mode]) {
        this.#schedule(3_000);                     // Travelpayouts 는 네이버 한도와 무관하다
      } else if (failRate > 0.03) {
        // 실패가 섞였다 = 천장을 넘었다. 통과한 만큼으로 맞춘다.
        this.burst = Math.max(this.burstMin, Math.floor(passed * 0.95));
        this.burstReadyAt = Date.now() + this.restMs;
        if (this.oneLimit) this.searchReadyAt = this.burstReadyAt;
        this.#schedule(2_000);
      } else {
        // 한 건도 안 막혔다 = 아직 천장을 못 봤다. 조금 밀어본다.
        this.burst = Math.min(this.burstMax, Math.ceil(this.burst * 1.1));
        this.burstReadyAt = Date.now() + this.restMs;
        if (this.oneLimit) this.searchReadyAt = this.burstReadyAt;
        this.#schedule(2_000);
      }
    } catch (e) {
      this.lastRun = { at: new Date().toISOString(), mode, error: e.message };
      this.log(`[자동수집] 실패: ${e.message}`);
      this.streak++;
      this.noteBlocked(true);
      this.#schedule(this.blockFor);
    } finally {
      this.running = false;
      this.progress = null;
      this.nextMode = this.#work().mode ?? this.#work(true).mode;
    }
  }
}
