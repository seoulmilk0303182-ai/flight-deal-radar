// src/config.js 자리. 파일 대신, 묶을 때 넣어 둔 설정에 사이트의 지금 설정을 덮어쓴다.
import base from './config.data.js';

export { allRoutes, originFor } from './routes.js';

// 네이버에 로그인돼 있으면 저장값 조회와 실제 검색의 한도가 따로라 PC 프로그램만큼(검색 36건) 돌린다.
// 로그인 안 돼 있으면 둘이 한 한도를 써서 더 일찍 끊기므로(실측: 25번쯤) 검색을 줄이고 쉰다.
let site = null;
let loggedIn = false;
const build = () => {
  const m = site ? { ...base, ...site, live: { ...base.live, ...site.live } } : base;
  return loggedIn ? m : { ...m, live: { ...m.live, searchesPerRun: 16 } };
};
let cfg = build();
export const loadConfig = () => cfg;
export function useSiteConfig(s) { site = s; cfg = build(); }
export function setLoggedIn(v) { loggedIn = v; cfg = build(); }
