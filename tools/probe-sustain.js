// "몰아 받고 → 잠깐 쉬고" 를 반복해도 계속 되는지 확인한다.
//
// 앞선 측정으로 알아낸 것:
//   · 약 330회 연속 호출에서 막힌다 (속도와 무관하게 누적 횟수 기준)
//   · 막혀도 2분쯤 지나면 풀린다
// 그렇다면 "안전 묶음 → 짧은 휴식" 을 반복하는 게 가장 빠르다. 실제로 그런지 본다.
import { NaverFlights } from '../src/sources/naver-chrome.js';

const args = process.argv.slice(2);
const val = (n, d) => {
  const f = args.find((a) => a.startsWith(`--${n}=`));
  return f ? Number(f.split('=')[1]) : d;
};

const BURST = val('burst', 260);      // 한 묶음에 보낼 호출 수 (330 보다 여유 있게)
const REST = val('rest', 150);        // 묶음 사이 휴식(초)
const ROUNDS = val('rounds', 4);

const addDays = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
const DESTS = ['NRT', 'KIX', 'FUK', 'CTS', 'OKA', 'TPE', 'HKG', 'BKK', 'DAD', 'SGN',
  'CEB', 'SIN', 'KUL', 'DPS', 'MNL', 'HAN', 'PVG', 'PEK', 'CAN', 'SZX'];

let seq = 0;
const mk = () => {
  const i = seq++;
  return { origin: 'ICN', destination: DESTS[i % DESTS.length], tripType: 'RT', departDate: addDays(5 + (i % 120)) };
};

const client = new NaverFlights({ delayMs: 0, jitterMs: 0, retries: 0, callTimeoutMs: 12_000 });
console.log(`묶음 ${BURST}회 → ${REST}초 휴식 · ${ROUNDS}회 반복\n`);

let totalOk = 0;
let totalFail = 0;
const t0 = Date.now();

for (let round = 1; round <= ROUNDS; round++) {
  const rt = Date.now();
  let ok = 0;
  let fail = 0;
  let firstErr = null;

  for (let sent = 0; sent < BURST; sent += 20) {
    const size = Math.min(20, BURST - sent);
    try {
      const out = await client.minPricesBatch(Array.from({ length: size }, mk));
      for (const r of out) {
        if (r.error) { fail++; firstErr ??= r.error; } else ok++;
      }
    } catch (e) {
      fail += size;
      firstErr ??= e.message;
    }
  }

  totalOk += ok;
  totalFail += fail;
  const sec = (Date.now() - rt) / 1000;
  console.log(
    `${round}회차 · 성공 ${String(ok).padStart(3)}/${BURST} · ${sec.toFixed(1)}초` +
    `${fail ? `  ← 실패 ${fail} (${firstErr})` : '  ✓'}`,
  );

  if (round < ROUNDS) {
    console.log(`   ${REST}초 휴식…`);
    await new Promise((r) => setTimeout(r, REST * 1000));
  }
}

await client.close();
const min = (Date.now() - t0) / 60000;
console.log(
  `\n합계 성공 ${totalOk} / 실패 ${totalFail} · ${min.toFixed(1)}분\n` +
  `실효 속도 ${Math.round(totalOk / min * 60)}회/시간`,
);
