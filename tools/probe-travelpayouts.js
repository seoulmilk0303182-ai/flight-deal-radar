// Travelpayouts 토큰이 되는지, 우리 노선의 가격이 실제로 얼마나 있는지 본다. DB 는 건드리지 않는다.
//   npm run probe:travelpayouts
import { loadConfig, allRoutes } from '../src/config.js';
import { fetchPartnerFares, partnerToken } from '../src/sources/travelpayouts.js';

const cfg = loadConfig();
if (!partnerToken()) {
  console.log('.env 에 TRAVELPAYOUTS_TOKEN 이 없습니다.');
  process.exit(1);
}
const pick = ['NRT', 'KIX', 'BKK', 'GUM', 'CDG', 'JFK', 'CJU'];
for (const r of allRoutes(cfg).filter((x) => pick.includes(x.destination))) {
  try {
    const list = await fetchPartnerFares({ ...r, date: null, fx: cfg.fx });
    const best = list.reduce((b, x) => (!b || x.price < b.price ? x : b), null);
    console.log(`${r.origin}-${r.destination}  ${String(list.length).padStart(4)}건`
      + (best ? `  최저 ${best.price.toLocaleString('ko-KR')}원 (${best.departDate} ~ ${best.returnDate}, ${best.airline})` : ''));
  } catch (e) {
    console.log(`${r.origin}-${r.destination}  오류: ${e.message}`);
  }
}
