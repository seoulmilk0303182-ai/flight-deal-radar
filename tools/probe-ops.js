// 네이버 항공권이 쓰는 GraphQL operation 을 전부 훑는다.
// 목표: 출발일별 최저가를 한 번에 주는 "달력" 쿼리가 있는지 찾기.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from '../src/config.js';

const OUT = resolve(ROOT, 'data', 'probe-ops');
mkdirSync(OUT, { recursive: true });

const compact = (d) => d.replace(/-/g, '');
const addDays = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const dep = compact(addDays(30));
const ret = compact(addDays(34));

const browser = await chromium.launch({ headless: false, channel: 'chrome' });
const ctx = await browser.newContext({ locale: 'ko-KR', timezoneId: 'Asia/Seoul', viewport: { width: 1440, height: 950 } });
await ctx.route(/veta\.naver\.com|tivan\.naver\.com|siape\./, (r) => r.abort());
const page = await ctx.newPage();

const ops = new Map(); // operationName -> {count, vars, host, sampleKeys}

async function record(res) {
  const url = res.url();
  if (!/graphql/.test(url)) return;
  let post = null;
  try { post = JSON.parse(res.request().postData() ?? 'null'); } catch { /* 배치일 수 있다 */ }
  const list = Array.isArray(post) ? post : [post];
  let body = null;
  try { body = JSON.parse((await res.body()).toString('utf8')); } catch { /* 비JSON */ }

  for (const p of list) {
    if (!p?.operationName) continue;
    const name = p.operationName;
    if (!ops.has(name)) {
      ops.set(name, {
        count: 0,
        host: new URL(url).host,
        variables: p.variables ?? null,
        query: p.query ?? null,
        dataKeys: null,
      });
    }
    const e = ops.get(name);
    e.count++;
    if (!e.dataKeys && body?.data) e.dataKeys = Object.keys(body.data);
    if (!e.sample && body?.data) e.sample = JSON.stringify(body.data).slice(0, 700);
  }
}
page.on('response', (r) => { record(r).catch(() => {}); });

const url = `https://flight.naver.com/flights/international/ICN-FUK-${dep}/FUK-ICN-${ret}?adult=1&fareType=Y`;
console.log('[1] 결과 페이지 로드');
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
await page.waitForTimeout(12_000);

// 날짜 선택기를 열면 달력용 쿼리가 나가는지 본다.
console.log('[2] 날짜 선택기 열기 시도');
for (const sel of ['button:has-text("가는날")', '[class*="date"] button', 'button[class*="Date"]', 'text=/\\d{2}\\.\\d{2}\\./']) {
  try {
    const el = page.locator(sel).first();
    if (await el.count()) { await el.click({ timeout: 3000 }); await page.waitForTimeout(5000); break; }
  } catch { /* 다음 셀렉터 */ }
}
await page.waitForTimeout(5000);

console.log('\n=== 발견된 operation ===');
const rows = [...ops.entries()].sort((a, b) => b[1].count - a[1].count);
for (const [name, e] of rows) {
  console.log(`\n▸ ${name}  (${e.count}회, ${e.host})`);
  console.log(`  data 키: ${e.dataKeys?.join(', ') ?? '-'}`);
  console.log(`  변수: ${JSON.stringify(e.variables)?.slice(0, 260)}`);
}

writeFileSync(resolve(OUT, 'ops.json'), JSON.stringify(Object.fromEntries(ops), null, 1), 'utf8');
console.log(`\n덤프: ${OUT}\\ops.json`);
await browser.close();
