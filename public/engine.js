// 사이트의 계산기. 화면과 따로 도는 일꾼(Web Worker)이라 계산하는 동안에도 화면이 멈추지 않는다.
// 계산 코드(core/)는 PC 가 쓰는 src/ 의 것을 그대로 복사한 것이다 — cloud/build.mjs
import { answer } from './core/api.js';
import { unpack } from './core/bundle.js';
import { useStore } from './core/deals.js';

let info = null;

async function load() {
  const res = await fetch('/api/data');
  if (res.status === 401) return { login: true };
  if (!res.ok) return { error: (await res.json().catch(() => ({}))).error ?? '자료를 불러오지 못했습니다' };
  const b = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).json();
  useStore(unpack(b));
  info = {
    updatedAt: b.at, readOnly: true, partnerReady: true,
    config: b.config, counts: { destinations: b.routes.length },
  };
  return { ok: true };
}

self.onmessage = async ({ data: { id, load: wanted, path } }) => {
  try {
    if (wanted) return self.postMessage({ id, result: await load() });
    const url = new URL(path, self.location.origin);
    self.postMessage({ id, result: url.pathname === '/api/status' ? info : answer(url.pathname, url.searchParams) });
  } catch (e) {
    self.postMessage({ id, error: e.message });
  }
};
