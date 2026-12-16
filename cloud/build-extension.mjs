// 크롬 수집 도구를 묶는다 → dist/flight-collector.zip
// 모으는 코드는 src/ 의 것을 그대로 쓰고, DB·설정처럼 크롬에 없는 것만 extension/shim/ 으로 바꿔 끼운다.
// 누구나 받을 수 있는 파일이므로 열쇠나 비밀번호는 넣지 않는다.
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, posix } from 'node:path';

const CORE = ['airports.js', 'autocollect.js', 'bundle.js', 'deals.js', 'ops.js', 'overnight.js', 'routes.js', 'routescan.js', 'season.js', 'sources/naver.js'];
const SHIM = ['analyze.js', 'collect.js', 'config.js', 'db.js', 'sources/naver-chrome.js', 'sources/travelpayouts.js'];

/** 설정 파일의 '_주석' 들을 뺀다 */
const strip = (v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_')).map(([k, x]) => [k, strip(x)])) : v);

/** @returns {string} 묶기 전의 폴더 (시험할 때 크롬에 바로 올린다) */
export function buildExtension({ root, out, dist, site }) {
  const dir = resolve(out, 'flight-collector');
  const read = (...p) => readFileSync(resolve(...p), 'utf8');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(resolve(dir, 'core/sources'), { recursive: true });

  for (const f of ['background.js', 'popup.html', 'popup.js', 'icon.png']) cpSync(resolve(root, 'extension', f), resolve(dir, f));
  for (const f of CORE) cpSync(resolve(root, 'src', f), resolve(dir, 'core', f));
  for (const f of SHIM) cpSync(resolve(root, 'extension/shim', f), resolve(dir, 'core', f));
  writeFileSync(resolve(dir, 'core/config.data.js'), `export default ${JSON.stringify(strip(JSON.parse(read(root, 'config.json'))))};\n`);
  writeFileSync(resolve(dir, 'site.js'), `export const SITE = ${JSON.stringify(site)};\n`);

  // 빠뜨린 파일이 있으면 설치한 뒤에야 알게 된다. 여기서 걸러낸다.
  const have = new Set([...CORE, ...SHIM, 'config.data.js']);
  for (const f of [...CORE, ...SHIM]) {
    for (const [, from] of read(dir, 'core', f).matchAll(/^(?:import|export) [^;]*?from '([^']+)'/gm)) {
      if (!from.startsWith('.') || !have.has(posix.join(posix.dirname(f), from))) throw new Error(`core/${f} 가 묶음에 없는 ${from} 를 씁니다`);
    }
  }

  const manifest = JSON.parse(read(root, 'extension/manifest.json'));
  manifest.host_permissions.push(`${site}/*`);
  writeFileSync(resolve(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  mkdirSync(dist, { recursive: true });
  writeFileSync(resolve(dist, 'flight-collector.json'), JSON.stringify({ version: manifest.version }));
  const zip = resolve(dist, 'flight-collector.zip');
  rmSync(zip, { force: true });
  // 탐색기가 압축을 풀 때 파일 이름으로 폴더를 만든다. 안에 폴더를 또 넣으면 겉의 빈 폴더를 고르게 된다.
  // Windows 10 부터 들어 있는 tar 는 zip 도 만든다. Git 의 tar 가 먼저 잡히지 않게 자리를 못 박는다.
  const r = spawnSync(`${process.env.SystemRoot}\\System32\\tar.exe`, ['-a', '-cf', zip, '-C', dir, ...readdirSync(dir)], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('수집 도구를 묶지 못했습니다');
  return dir;
}
