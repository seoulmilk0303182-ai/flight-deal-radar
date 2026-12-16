// 사이트를 Cloudflare 에 올린다. 처음에도, 고친 뒤 다시 올릴 때도 같은 명령이다.
//   npm run site:login     한 번만 (브라우저에서 직접 로그인)
//   npm run site:deploy
// 열쇠와 비밀번호가 없으면 만들어 .env 에 적는다. 화면에는 찍지 않는다.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { randomBytes, randomInt } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, ROOT } from '../src/config.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENV = resolve(ROOT, '.env');
const WRANGLER = resolve(HERE, 'node_modules/wrangler/bin/wrangler.js');

function wrangler(args, { input } = {}) {
  const r = spawnSync(process.execPath, [WRANGLER, ...args], {
    cwd: HERE, encoding: 'utf8', input, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
}
function must(what, r) {
  if (r.ok) { console.log(`✓ ${what}`); return r.out; }
  console.error(`✗ ${what}\n${r.out}`);
  process.exit(1);
}
function remember(key, value, note) {
  if (process.env[key]) return;
  const tail = existsSync(ENV) && !readFileSync(ENV, 'utf8').endsWith('\n') ? '\n' : '';
  appendFileSync(ENV, `${tail}\n# ${note}\n${key}=${value}\n`);
  process.env[key] = value;
}

if (!existsSync(WRANGLER)) { console.error('먼저 한 번: npm install --prefix cloud'); process.exit(1); }
loadEnv();
// whoami 는 로그인하지 않았어도 성공으로 끝난다
if (/not authenticated/i.test(wrangler(['whoami']).out)) { console.error('Cloudflare 에 로그인되어 있지 않습니다. 먼저: npm run site:login'); process.exit(1); }

// 헷갈리는 글자(0·o·1·l·i)를 뺀 12자리. 폰에서 한 번만 치면 된다.
const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
remember('FDR_UPLOAD_KEY', randomBytes(24).toString('hex'), '수집 PC 가 사이트에 올릴 때 쓰는 열쇠 (남에게 주지 마세요)');
remember('FDR_SITE_PASSWORD', Array.from({ length: 12 }, () => letters[randomInt(letters.length)]).join(''), '사이트를 볼 때 넣는 비밀번호. 바꾸면 npm run site:deploy');

must('화면 파일', { ok: spawnSync(process.execPath, [resolve(HERE, 'build.mjs')], { stdio: 'inherit' }).status === 0, out: '' });
const out = must('사이트 올리기', wrangler(['deploy']));
must('저장소 준비', wrangler(['d1', 'execute', 'DB', '--remote', '--yes', '--file', 'schema.sql']));
must('열쇠 등록', wrangler(['secret', 'bulk'], { input: JSON.stringify({ UPLOAD_KEY: process.env.FDR_UPLOAD_KEY, VIEW_PASSWORD: process.env.FDR_SITE_PASSWORD }) }));

const open = /"PUBLIC":\s*"1"/.test(readFileSync(resolve(HERE, 'wrangler.jsonc'), 'utf8'));
const url = /https:\/\/[a-z0-9.-]+\.workers\.dev/.exec(out)?.[0];
if (url) remember('FDR_SITE_URL', url, '사이트 주소. 있으면 수집한 것을 여기에 올리고 다른 PC 와 나눠 모은다');
console.log(`\n사이트 → ${url ?? process.env.FDR_SITE_URL ?? '(위 출력에서 주소를 확인하세요)'}\n${open ? '비밀번호 없이 누구나 볼 수 있습니다.' : '비밀번호는 .env 의 FDR_SITE_PASSWORD 에 있습니다.'}\n수집 서버를 다시 켜면 올리기 시작합니다: npm run stop → npm run start:hidden`);
