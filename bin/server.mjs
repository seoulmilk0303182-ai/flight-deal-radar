// 서버를 창 없이 켜고 끈다.
//   npm run start:hidden   콘솔 창 없이 켠다. 명령을 친 터미널은 닫아도 된다
//   npm run stop           끈다
// 바탕화면 단추(bin/desktop-buttons.ps1)는 --popup 을 붙여, 결과를 몇 초 뒤 저절로 닫히는 알림으로 보여 준다.
// 로그는 data/server.log (직전 실행분은 server.prev.log), 오류는 data/server-error.log
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig, ROOT } from '../src/config.js';

const URL_ = `http://localhost:${loadConfig().serverPort}`;
const LOG = resolve(ROOT, 'data/server.log');
const ERR = resolve(ROOT, 'data/server-error.log');
const POPUP = process.argv.includes('--popup');
const q = (s) => `'${s.replaceAll("'", "''")}'`;             // PowerShell 문자열

/** 결과를 알린다. 단추로 눌렀을 때는 볼 터미널이 없으므로 알림 창을 쓴다. */
function say(text, { hint = '', failed = false } = {}) {
  (failed ? console.error : console.log)(text + (hint && `\n${hint}`));
  if (failed) process.exitCode = 1;
  if (!POPUP) return;
  // 48 경고 · 64 정보, 4096 은 다른 창 뒤에 숨지 않게 한다
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    `[void](New-Object -ComObject WScript.Shell).Popup(${q(text.slice(0, 600))}, ${failed ? 0 : 4}, '항공권 수집', ${4096 + (failed ? 48 : 64)})`],
  { stdio: 'ignore', windowsHide: true });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** 떠 있으면 그 서버의 상태, 아니면 null */
async function status() {
  try {
    const r = await fetch(`${URL_}/api/status`, { signal: AbortSignal.timeout(5000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

async function until(check, seconds) {
  for (let i = 0; i < seconds * 2; i++) {
    if (await check()) return true;
    await wait(500);
  }
  return false;
}

async function start() {
  if (await status()) return say(`이미 켜져 있습니다.\n${URL_}`);
  mkdirSync(resolve(ROOT, 'data'), { recursive: true });
  if (existsSync(LOG)) renameSync(LOG, resolve(ROOT, 'data/server.prev.log'));

  // Start-Process 로 띄우면 '숨긴 콘솔' 을 갖는다. node 의 detached 는 콘솔이 아예 없어서
  // 자식 프로그램이 뜰 때마다 새 콘솔 창이 번쩍일 수 있다.
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    `Start-Process -FilePath ${q(process.execPath)} -ArgumentList 'src/server.js' -WorkingDirectory ${q(ROOT)} `
    + `-WindowStyle Hidden -RedirectStandardOutput ${q(LOG)} -RedirectStandardError ${q(ERR)}`],
  // 출력을 파이프로 받으면 서버가 그 파이프를 물려받아, 서버가 꺼질 때까지 이 명령이 끝나지 않는다.
  { stdio: 'ignore', windowsHide: true });
  if (r.status === 0 && await until(status, 20)) {
    return say(`수집을 시작했습니다.\n${URL_}`, { hint: '끄려면: npm run stop' });
  }
  say(`켜지 못했습니다.\n${existsSync(ERR) ? readFileSync(ERR, 'utf8') : ''}`, { failed: true });
}

async function stop() {
  const s = await status();
  if (!s) return say('이미 꺼져 있습니다.');
  if (!s.pid) {
    return say('예전 버전의 서버라 여기서 끌 수 없습니다. 그 서버를 띄운 창에서 꺼 주세요.', { failed: true });
  }
  process.kill(s.pid);
  if (await until(async () => !(await status()), 10)) say('수집을 정지했습니다.');
  else say('아직 꺼지지 않았습니다. 잠시 뒤 다시 눌러 주세요.', { failed: true });
}

const COMMANDS = { start, stop };
const command = COMMANDS[process.argv[2]];
if (command) await command();
else { console.error('사용법: node bin/server.mjs start | stop'); process.exitCode = 1; }
