// PC 프로그램용 — 실제 Chrome 을 띄워 flight.naver.com 페이지 안에서 naver.js 의 요청을 보낸다.
import { chromium } from 'playwright';
import { NaverFlights as Core } from './naver.js';

const HOME = 'https://flight.naver.com/';

// 보통은 PC 에 깔린 Chrome 을 쓴다. 리눅스 ARM 서버(오라클 Ampere 등)에는 Chrome 이 없어서
// FDR_BROWSER_CHANNEL=chromium 으로 Playwright 가 받아 둔 Chromium 을 쓴다. 어느 쪽이든 창을 띄운다
// (headless 는 네이버가 막는다). 화면이 없는 서버에서는 가상 화면(xvfb-run) 위에서 띄운다.
const CHANNEL = process.env.FDR_BROWSER_CHANNEL?.trim() ?? 'chrome';
const EXTRA_ARGS = (process.env.FDR_BROWSER_ARGS ?? '').split(/\s+/).filter(Boolean);

export class NaverFlights extends Core {
  async launch() {
    this.browser = await chromium.launch({
      headless: this.headless,
      ...(CHANNEL ? { channel: CHANNEL } : {}),
      args: [...(this.offscreen ? ['--window-position=-32000,-32000'] : []), ...EXTRA_ARGS],
    });
    this.ctx = await this.browser.newContext({
      locale: 'ko-KR', timezoneId: 'Asia/Seoul', viewport: { width: 1280, height: 800 },
    });
    // 광고·트래킹은 받아봐야 느리기만 하다. 상대 서버 부담도 줄인다.
    await this.ctx.route(/veta\.naver\.com|tivan\.naver\.com|siape\./, (r) => r.abort());
    const page = this.offscreen ? await this.#quietPage() : await this.ctx.newPage();
    await page.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    return page;
  }

  /**
   * 포커스를 가져오지 않고 페이지를 연다.
   * 화면 밖에 있어도 새 창은 포커스를 빼앗는다. 묶음마다 열리므로, 그때마다 전체 화면 게임이나
   * 영상이 내려가고 치던 글자가 끊겼다. background 로 만들면 쓰던 창이 그대로 앞에 남는다.
   */
  async #quietPage() {
    const cdp = await this.browser.newBrowserCDPSession();
    const { browserContextIds } = await cdp.send('Target.getBrowserContexts');
    const [page] = await Promise.all([
      this.ctx.waitForEvent('page', { timeout: 15_000 }),
      cdp.send('Target.createTarget', {
        url: 'about:blank', browserContextId: browserContextIds.at(-1), newWindow: true, background: true,
      }),
    ]);
    await cdp.detach();
    return page;
  }

  async close() {
    await this.ctx?.close().catch(() => {});
    await this.browser?.close().catch(() => {});
    this.browser = this.ctx = this.page = null;
  }
}
