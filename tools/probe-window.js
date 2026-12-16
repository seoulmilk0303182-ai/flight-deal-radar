// 수집용 Chrome 창이 정말 화면 밖에 놓이는지, 그래도 렌더링은 정상인지 확인한다.
//   node tools/probe-window.js
// 네이버를 호출하지 않으므로 언제 돌려도 안전하다.
import { chromium } from 'playwright';

for (const off of [true, false]) {
  const b = await chromium.launch({
    headless: false,
    channel: 'chrome',
    args: off ? ['--window-position=-32000,-32000'] : [],
  });
  const p = await b.newPage();
  await p.goto('about:blank');
  const pos = await p.evaluate(() => ({ x: window.screenX, y: window.screenY, w: window.outerWidth }));
  // 창이 살아 있고 렌더링도 되는지 함께 확인한다 — 밀어냈다고 죽으면 안 된다.
  const alive = await p.evaluate(() => document.readyState);
  console.log(`offscreen=${String(off).padEnd(5)} 창위치 x=${pos.x} y=${pos.y} 폭=${pos.w} · 문서상태=${alive}`);
  await b.close();
}
