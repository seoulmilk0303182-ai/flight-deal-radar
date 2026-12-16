// 국내선: 실제 화면의 편도 최저가 합 = minPricesByDate 의 왕복 최저가인지 확인한다.
//   node tools/probe-domestic.js 2027-01-11 2027-01-13
import { chromium } from 'playwright';

const [dep, ret] = process.argv.slice(2);
const c = (d) => d.replace(/-/g, '');
const browser = await chromium.launch({ headless: false, channel: 'chrome' });
const page = await (await browser.newContext({ locale: 'ko-KR', timezoneId: 'Asia/Seoul', viewport: { width: 1280, height: 1000 } })).newPage();

/** 편도 화면을 끝까지 내리며 보이는 운임을 모아 최저가를 낸다 */
async function cheapest(leg, date) {
  await page.goto(`https://flight.naver.com/flights/domestic/${leg}-${c(date)}?adult=1&fareType=YC`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(10_000);
  const seen = new Set();
  for (let i = 0; i < 60; i++) {
    const text = await page.evaluate(() => document.body.innerText);
    for (const m of text.matchAll(/편도\s*([\d,]+)원/g)) seen.add(Number(m[1].replace(/,/g, '')));
    await page.mouse.move(500, 700);
    await page.mouse.wheel(0, 1500);
    await page.waitForTimeout(250);
  }
  const list = [...seen].sort((a, b) => a - b);
  console.log(`${leg} ${date} · 운임 ${list.length}종 · 최저 ${list.slice(0, 5).join(', ')}`);
  return list[0];
}
const a = await cheapest('GMP-CJU', dep);
const b = await cheapest('CJU-GMP', ret);
console.log(`화면 왕복 합계 ${a + b}원`);
await browser.close();
