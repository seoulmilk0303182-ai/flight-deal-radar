// 네이버가 정확히 어떤 조건에서 응답을 끊는지 측정한다.
//
//   node tools/probe-limit.js            연속 호출을 늘려가며 처음 막히는 지점을 찾는다
//   node tools/probe-limit.js --recover  막힌 뒤 언제 풀리는지 잰다
//
// 알아내려는 것:
//   1) 몇 번째 호출부터 막히나 (개수 기준인가)
//   2) 속도를 늦추면 더 갈 수 있나 (속도 기준인가)
//   3) 막힌 뒤 얼마나 지나야 풀리나
import { NaverFlights } from '../src/sources/naver-chrome.js';

const args = process.argv.slice(2);
const has = (n) => args.includes(`--${n}`);

const addDays = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
const DESTS = ['NRT', 'KIX', 'FUK', 'CTS', 'OKA', 'TPE', 'HKG', 'BKK', 'DAD', 'SGN',
  'CEB', 'SIN', 'KUL', 'DPS', 'MNL', 'HAN', 'PVG', 'PEK', 'CAN', 'SZX'];

const mk = (i) => ({
  origin: 'ICN',
  destination: DESTS[i % DESTS.length],
  tripType: 'RT',
  departDate: addDays(10 + (i % 90)),
});

const fmt = (ms) => `${Math.floor(ms / 60000)}분 ${Math.round((ms % 60000) / 1000)}초`;

/** 한 묶음 보내고 성공/실패를 센다 */
async function burst(client, from, size) {
  const jobs = Array.from({ length: size }, (_, k) => mk(from + k));
  try {
    const out = await client.minPricesBatch(jobs);
    return {
      ok: out.filter((r) => !r.error).length,
      fail: out.filter((r) => r.error).length,
      firstErr: out.find((r) => r.error)?.error ?? null,
    };
  } catch (e) {
    return { ok: 0, fail: size, firstErr: e.message };
  }
}

async function findLimit() {
  console.log('=== 연속 호출 한계 측정 ===');
  console.log('묶음 20건씩, 배치 사이 간격 없이 최대한 빨리 보낸다.\n');

  const client = new NaverFlights({ delayMs: 0, jitterMs: 0, retries: 0, callTimeoutMs: 12_000 });
  const t0 = Date.now();
  let sent = 0;
  let consecutiveBad = 0;

  for (let round = 1; round <= 60; round++) {
    const r = await burst(client, sent, 20);
    sent += 20;
    const el = Date.now() - t0;
    const rate = Math.round((sent / el) * 60000);
    console.log(
      `${String(sent).padStart(4)}회 · ${fmt(el).padStart(9)} · ${String(rate).padStart(4)}회/분 · ` +
      `성공 ${String(r.ok).padStart(2)}/20${r.fail ? `  ← ${r.firstErr}` : ''}`,
    );
    if (r.fail >= 15) {
      consecutiveBad++;
      if (consecutiveBad >= 2) {
        console.log(`\n▶ 차단 시작: 약 ${sent - 40}~${sent}회 지점 · 경과 ${fmt(el)} · 평균 ${rate}회/분`);
        await client.close();
        return { sent, elapsed: el };
      }
    } else {
      consecutiveBad = 0;
    }
  }
  await client.close();
  console.log('\n▶ 1,200회까지 막히지 않았습니다');
  return { sent, elapsed: Date.now() - t0 };
}

async function findRecovery() {
  console.log('=== 차단 해제 시점 측정 ===');
  console.log('2분마다 5건씩 찔러보며 언제 다시 200 이 오는지 본다.\n');

  const client = new NaverFlights({ delayMs: 300, jitterMs: 0, retries: 0, callTimeoutMs: 12_000 });
  const t0 = Date.now();
  for (let i = 1; i <= 30; i++) {
    const r = await burst(client, 1000 + i * 7, 5);
    const el = Date.now() - t0;
    console.log(`${fmt(el).padStart(9)} · 성공 ${r.ok}/5${r.fail ? `  ← ${r.firstErr}` : ''}`);
    if (r.ok >= 4) {
      console.log(`\n▶ 해제됨: 차단 후 약 ${fmt(el)} 만에 복구`);
      break;
    }
    await new Promise((res) => setTimeout(res, 120_000));
  }
  await client.close();
}

if (has('recover')) await findRecovery();
else await findLimit();
