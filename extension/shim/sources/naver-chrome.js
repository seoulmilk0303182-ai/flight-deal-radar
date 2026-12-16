// src/sources/naver-chrome.js 자리. 이미 크롬 안이므로 창을 띄우지 않고 바로 부른다.
import { NaverFlights as Core } from './naver.js';

// credentials 는 기본이 'include'. 이 크롬에 네이버 로그인이 되어 있으면 그 로그인 상태로 요청한다.
// 로그인 정보(쿠키)는 원래 가야 할 곳인 네이버로만 가고, 이 PC 밖(우리 서버·주인 PC)으로는 나가지 않는다.
// 로그인돼 있으면 저장값 조회와 검색 한도가 따로 잡혀 더 빠르게 모을 수 있다.
export class NaverFlights extends Core {
  async launch() { return { evaluate: (fn, arg) => fn(arg) }; }
}
