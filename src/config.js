// config.json + .env 로더 (외부 의존성 없이 직접 파싱).
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export { allRoutes, originFor } from './routes.js';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** .env 를 읽어 process.env 에 주입 (이미 있는 값은 덮어쓰지 않음) */
export function loadEnv() {
  const p = resolve(ROOT, '.env');
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i < 0) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

const DEFAULTS = {
  origin: 'ICN',
  currency: 'KRW',
  adults: 1,
  tripTypes: ['RT'],
  departOffsets: [21, 45, 75],
  stayNights: [4],
  nonStopOnly: false,
  maxOffersPerCall: 5,
  destinations: [],
  extraRoutes: [],
  useInspirationScan: true,
  usePriceMetrics: true,
  requestDelayMs: 300,
  monthlyCallBudget: 1800,
  fx: { EUR: 1500, USD: 1380, JPY: 9.2, GBP: 1750 },
  serverPort: 5137,
};

export function loadConfig(file = resolve(ROOT, 'config.json')) {
  loadEnv();
  let user = {};
  if (existsSync(file)) {
    try {
      user = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      throw new Error(`config.json 파싱 실패: ${e.message}`);
    }
  }
  const cfg = { ...DEFAULTS, ...user, fx: { ...DEFAULTS.fx, ...(user.fx ?? {}) } };
  if (process.env.FDR_PORT) cfg.serverPort = Number(process.env.FDR_PORT);
  return cfg;
}

/** 소스 통화를 목표 통화로 환산. 환율이 없으면 null 반환(=저장하지 않음). */
export function convert(amount, from, to, fx) {
  if (from === to) return amount;
  const rate = fx?.[from];
  if (!rate) return null;
  return amount * rate;
}
