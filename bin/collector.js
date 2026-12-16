// 화면 없이 수집만 돈다 — 내 PC 가 아닌 곳(GitHub Actions · 오라클 클라우드)에서 쓴다.
//
//   node bin/collector.js                 끝없이 돈다 (오라클처럼 늘 켜 두는 서버)
//   node bin/collector.js --hours 2.5     길게는 2.5시간. 할 일이 없으면 그보다 일찍 끝낸다 (GitHub Actions)
//   node bin/collector.js --hours 2.5 --stay   할 일이 없어도 시간을 채운다
//
// 하는 일은 대시보드 서버(src/server.js)의 수집 부분과 같다.
//   1) 사이트에 들러 남이 모은 기록과 이 기계의 몫을 받는다   (sync.js)
//   2) 자동 수집을 돌린다                                      (autocollect.js — 차단 기준·속도 조절이 그대로다)
//   3) 10분마다 다시 들러 모은 것을 올린다
//   4) 끝낼 때 "이제 안 모읍니다" 라고 알리고 마지막으로 올린다. 그래야 다른 PC 가 이 기계의 몫을 바로 이어받는다.
//
// 모은 것이 갈 곳이 있어야 하므로 FDR_SITE_URL · FDR_UPLOAD_KEY 가 필요하다 (.env 또는 환경변수).
// 화면이 없는 리눅스에서는 xvfb-run 으로 감싸 띄운다. headless 는 네이버가 막기 때문이다.
import { appendFileSync } from 'node:fs';
import { loadConfig } from '../src/config.js';
import { AutoCollector } from '../src/autocollect.js';
import { SiteSync } from '../src/sync.js';
import { setShare } from '../src/routescan.js';
import { getDb } from '../src/db.js';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i < 0 ? null : args[i + 1]; };
const hours = Number(opt('hours') ?? process.env.FDR_RUN_HOURS ?? 0);
const stayAll = args.includes('--stay');
const deadline = hours > 0 ? Date.now() + hours * 3_600_000 : Infinity;
const SYNC_MS = 10 * 60_000;

const t = () => new Date().toLocaleTimeString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false });
const log = (m) => console.log(`${t()} ${m}`);

const cfg = loadConfig();
const auto = new AutoCollector({ log });
let collecting = true;
let lastShare = null;
const site = new SiteSync({
  isCollecting: () => collecting,
  onShare: (s) => {
    setShare(s);
    const now = JSON.stringify(s);
    if (now !== lastShare) {
      log(`[몫] ${s.standby ? '대기 — 같은 인터넷의 다른 PC 가 모읍니다' : s.index < 0 ? '맡은 몫 없음' : `${s.count}대 중 ${s.index + 1}번째`}`);
      auto.wake();                                    // 몫이 바뀌면 쉬다가도 바로 할 일을 다시 본다
    }
    lastShare = now;
  },
  log,
});

if (!site.state.on) {
  console.error('FDR_SITE_URL 과 FDR_UPLOAD_KEY 가 필요합니다. 모은 것을 사이트에 올려야 이 기계가 꺼져도 남습니다.');
  process.exit(2);
}

const sync = async (why) => {
  const s = await site.run();
  log(`[사이트] ${why} — ${s.error ? `실패: ${s.error}` : `올림 ${s.pushed.toLocaleString('ko-KR')}건 · 받음 ${s.pulled.toLocaleString('ko-KR')}건 · 수집 PC ${s.devices.filter((d) => d.auto).length}대`}`);
};

let stopping = false;
async function finish(why, code = 0) {
  if (stopping) return;
  stopping = true;
  log(`[끝] ${why}`);
  if (code && process.env.GITHUB_ACTIONS) console.log(`::error::${why}`);
  auto.stop();
  // 돌던 묶음은 마저 끝낸다. 반쯤 받고 끊으면 다음에 그 노선을 처음부터 다시 받는다.
  for (let i = 0; auto.running && i < 180; i++) await new Promise((r) => setTimeout(r, 1000));
  collecting = false;                                 // 이 기계의 몫을 다른 PC 에 돌려준다
  await sync('마지막으로 올리기');
  report();
  try { getDb().exec('PRAGMA wal_checkpoint(TRUNCATE)'); getDb().close(); } catch {}
  process.exit(code);
}

/** GitHub Actions 의 실행 요약에 한 표로 남긴다. 네이버가 이 기계를 받아 주는지 한눈에 보려고. */
function report() {
  const s = auto.status();
  const lines = [
    `수집 ${s.stats.runs}묶음 · 호출 ${s.stats.calls}회 · ${s.stats.rows.toLocaleString('ko-KR')}행 · 실패 ${s.stats.failed}건 · 막힘 ${s.stats.blocked}번`,
    `사이트 올림 ${site.state.pushed.toLocaleString('ko-KR')}건 · 받음 ${site.state.pulled.toLocaleString('ko-KR')}건${site.state.error ? ` · 오류: ${site.state.error}` : ''}`,
  ];
  log(`[요약] ${lines.join(' / ')}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### 항공권 수집\n\n${lines.map((l) => `- ${l}`).join('\n')}\n\n| 시각 | 일 | 결과 |\n|---|---|---|\n${history.map((h) => `| ${h} |`).join('\n')}\n`);
  }
}

const history = [];
let lastRunAt = null;
let tries = 0;          // 묶음을 돌려 본 횟수
let worked = 0;         // 그중 한 건이라도 받은 횟수
function watch() {
  const s = auto.status();
  if (s.lastRun && s.lastRun.at !== lastRunAt) {
    lastRunAt = s.lastRun.at;
    const r = s.lastRun;
    const text = r.error ? `실패: ${r.error}` : `${r.done ?? 0}건 성공 · ${r.rows ?? 0}행 · 실패 ${r.failed ?? 0}${r.blocked ? ' · 막힘' : ''}${r.remaining ? ` · 남은 노선 ${r.remaining}` : ''}`;
    log(`[수집] ${r.mode} — ${text}`);
    history.push(`${t()} | ${r.mode} | ${text}`);
    if (r.mode !== 'partner') { tries++; if (!r.error && r.done > 0) worked++; }
  }
  if (stopping) return;
  // 브라우저가 안 뜨거나, 네이버가 이 기계(데이터센터 IP)를 처음부터 받아 주지 않으면 기다려도 소용없다.
  // 사용 시간만 쓰지 않게 일찍 접는다. 한 번이라도 받았으면 막힘은 평소처럼 쉬었다 다시 한다.
  if (tries >= 4 && worked === 0) {
    const r = s.lastRun ?? {};
    return finish(r.error ? `브라우저로 네이버를 열지 못했습니다: ${r.error}` : '네이버가 이 기계의 요청을 받아 주지 않습니다 (네 번 연달아 한 건도 못 받음)', 1);
  }
  if (Date.now() >= deadline) return finish(`정한 시간(${hours}시간)이 다 됐습니다`);
  // 다음 할 일이 끝낼 시각 뒤에나 생기면 기다릴 이유가 없다. 남은 일은 다음 실행이나 다른 PC 가 한다.
  const idle = !s.running && !s.nextMode && !s.block.blocked;
  const nextAt = s.nextAt ? Date.parse(s.nextAt) : Infinity;
  if (hours > 0 && !stayAll && idle && nextAt >= deadline) finish('할 일을 다 했습니다 (모두 최신)');
}

process.on('SIGTERM', () => finish('종료 신호를 받았습니다'));
process.on('SIGINT', () => finish('중지했습니다'));

log(`[시작] 노선 ${cfg.destinations?.length ?? 0}곳 · ${hours > 0 ? `길게는 ${hours}시간` : '끝없이'} · 브라우저 ${process.env.FDR_BROWSER_CHANNEL ?? 'chrome'}`);
// 남이 방금 모은 것을 또 모으지 않도록, 먼저 들러 기록과 몫을 받은 뒤에 시작한다.
// 처음 도는 기계는 지난 30일치 기록을 받느라 몇 분 걸릴 수 있다.
await sync('처음 맞추기');
auto.start();
setInterval(() => { if (!stopping) sync('10분마다 맞추기'); }, SYNC_MS).unref();
setInterval(watch, 15_000);
