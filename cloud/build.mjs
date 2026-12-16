// 사이트 화면 파일을 cloud/dist 에 모은다. 화면은 public/, 계산은 src/ 의 것을 그대로 쓴다.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../src/config.js';
import { buildExtension } from './build-extension.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DIST = resolve(HERE, 'dist');
const CORE = ['api.js', 'bundle.js', 'deals.js', 'routes.js', 'season.js', 'airports.js'];

rmSync(DIST, { recursive: true, force: true });
mkdirSync(resolve(DIST, 'core'), { recursive: true });
for (const f of ['app.js', 'site.js', 'engine.js']) cpSync(resolve(ROOT, 'public', f), resolve(DIST, f));
for (const f of CORE) {
  const code = readFileSync(resolve(ROOT, 'src', f), 'utf8');
  const bad = [...code.matchAll(/^(?:import|export) .*from '([^']+)'/gm)].map((m) => m[1]).find((s) => !CORE.includes(s.replace('./', '')));
  if (bad) throw new Error(`src/${f} 가 브라우저에 없는 ${bad} 를 씁니다`);
  writeFileSync(resolve(DIST, 'core', f), code);
}
const html = readFileSync(resolve(ROOT, 'public/index.html'), 'utf8');
if (!html.includes('<html lang="ko">')) throw new Error('index.html 의 첫 줄이 바뀌었습니다');
writeFileSync(resolve(DIST, 'index.html'), html.replace('<html lang="ko">', '<html lang="ko" data-site="cloud">')
  .replace('<meta charset="utf-8" />', '<meta charset="utf-8" />\n<meta name="robots" content="noindex" />'));
writeFileSync(resolve(DIST, '_headers'), `/*
  X-Robots-Tag: noindex
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
`);
loadEnv();
const site = process.env.FDR_SITE_URL?.trim().replace(/\/+$/, '');
if (site) buildExtension({ root: ROOT, out: resolve(HERE, '.extension'), dist: DIST, site });
else console.log('사이트 주소를 아직 몰라 수집 도구는 뺐습니다. 한 번 더 올리면 들어갑니다.');
console.log('사이트 파일을 cloud/dist 에 만들었습니다');
