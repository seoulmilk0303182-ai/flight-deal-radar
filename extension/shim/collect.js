// src/collect.js 자리. 자동 수집이 시키는 네 가지만 한다.
import { loadConfig } from './config.js';
import { collectRoutes, collectVerify } from './routescan.js';

export const collect = ({ mode, ...o }) => (mode === 'verify' || mode === 'overnight'
  ? collectVerify({ ...o, cfg: loadConfig(), overnight: mode === 'overnight' })
  : collectRoutes({ ...o, cfg: loadConfig(), mode }));
