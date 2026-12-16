// 네이버항공권이 실제로 주고받는 요청/응답을 관찰해 리포트로 덤프한다.
// 어댑터를 추측으로 짜지 않기 위한 정찰 도구.
//   node tools/probe-naver.js                     헤드리스
//   node tools/probe-naver.js --show              창을 띄워서 눈으로 확인
//   node tools/probe-naver.js --dest=FUK --days=30
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from '../src/config.js';

const args = process.argv.slice(2);
const opt = (n, d) => {
  const f = args.find((a) => a.startsWith(`--${n}`));
  if (!f) return d;
  const [, v] = f.split('=');
  return v ?? true;
};

const DEST = String(opt('dest', 'FUK'));
const DAYS = Number(opt('days', 30));
const SHOW = Boolean(opt('show', false));
const OUT = resolve(ROOT, 'data', 'probe');
mkdirSync(OUT, { recursive: true });

const ymd = (d) => new Date(d).toISOString().slice(0, 10).replace(/-/g, '');
const dep = ymd(Date.now() + DAYS * 86400000);
const ret = ymd(Date.now() + (DAYS + 4) * 86400000);
const url = `https://flight.naver.com/flights/international/ICN-${DEST}-${dep}/${DEST}-ICN-${ret}?adult=1&fareType=Y`;

console.log('[probe] ', url);

// 설치된 실제 Chrome 을 쓰고 UA 를 덮어쓰지 않는다.
// UA 와 sec-ch-ua(클라이언트 힌트)가 어긋나면 그 자체가 봇 신호가 된다.
const browser = await chromium.launch({
  headless: !SHOW,
  channel: 'chrome',
});
const ctx = await browser.newContext({
  locale: 'ko-KR',
  timezoneId: 'Asia/Seoul',
  viewport: { width: 1440, height: 950 },
});
const page = await ctx.newPage();

const captured = [];
let bodySeq = 0;

page.on('requestfailed', (req) => {
  captured.push({ phase: 'failed', url: req.url(), method: req.method(), error: req.failure()?.errorText });
});

page.on('request', (req) => {
  if (req.resourceType() === 'xhr' || req.resourceType() === 'fetch') {
    captured.push({
      phase: 'request', method: req.method(), url: req.url(),
      postData: req.postData()?.slice(0, 4000) ?? null,
      headers: req.headers(),
    });
  }
});

page.on('response', async (res) => {
  const req = res.request();
  if (req.resourceType() !== 'xhr' && req.resourceType() !== 'fetch') return;
  const ct = res.headers()['content-type'] ?? '';
  let body = null;
  let priceHits = null;
  // SSE(text/event-stream) 로 결과를 흘려주므로 json 만 보면 놓친다.
  if (ct.includes('json') || ct.includes('event-stream') || res.url().includes('searchFlights')) {
    try {
      // charset 이 없으면 Playwright 가 latin1 로 디코딩해 한글이 깨진다. 버퍼에서 직접 UTF-8 로 읽는다.
      const text = (await res.body()).toString('utf8');
      body = text;
      if (/searchFlights|graphql/.test(res.url())) {
        mkdirSync(resolve(OUT, 'bodies'), { recursive: true });
        const n = String(++bodySeq).padStart(2, '0');
        const tag = res.url().includes('searchFlights') ? 'searchFlights' : 'graphql';
        writeFileSync(resolve(OUT, 'bodies', `${n}-${tag}.txt`), text, 'utf8');
      }
      // 가격처럼 보이는 키를 찾아 어떤 응답이 운임을 담고 있는지 판별
      const keys = [...new Set(text.match(/"[A-Za-z_]*(?:fare|price|amount|Fare|Price|Amount)[A-Za-z_]*"/g) ?? [])];
      priceHits = keys.slice(0, 40);
    } catch { /* 본문 소비 실패는 무시 */ }
  }
  captured.push({
    phase: 'response', status: res.status(), url: res.url(),
    contentType: ct, bytes: body?.length ?? null, priceHits,
    bodyHead: body?.slice(0, 1500) ?? null,
    bodyFull: body && body.length < 400_000 ? body : null,
  });
});

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });

// 검색은 비동기라 결과가 채워질 때까지 기다린다.
let domPrice = null;
for (let i = 0; i < 40; i++) {
  await page.waitForTimeout(1500);
  domPrice = await page.evaluate(() => {
    const t = document.body.innerText;
    const m = t.match(/([0-9]{1,3}(?:,[0-9]{3})+)\s*원/g);
    return m ? m.slice(0, 12) : null;
  });
  if (domPrice?.length) break;
}

const title = await page.title();
const text = await page.evaluate(() => document.body.innerText.slice(0, 4000));

writeFileSync(resolve(OUT, 'network.json'), JSON.stringify(captured, null, 1), 'utf8');
writeFileSync(resolve(OUT, 'page.txt'), text, 'utf8');
writeFileSync(resolve(OUT, 'page.html'), await page.content(), 'utf8');
await page.screenshot({ path: resolve(OUT, 'page.png'), fullPage: false });

console.log('\n[title]', title);
console.log('[DOM 가격 후보]', domPrice);
console.log('\n[가격 키를 포함한 JSON 응답]');
for (const c of captured) {
  if (c.phase === 'response' && c.priceHits?.length) {
    console.log(`  ${c.status} ${c.bytes}B ${c.url.slice(0, 120)}`);
    console.log(`      keys: ${c.priceHits.slice(0, 12).join(', ')}`);
  }
}
console.log('\n[모든 XHR 요청]');
for (const c of captured) {
  if (c.phase === 'request') console.log(`  ${c.method} ${c.url.slice(0, 140)}${c.postData ? ` (body ${c.postData.length}B)` : ''}`);
}
console.log(`\n덤프 위치: ${OUT}`);

await browser.close();
