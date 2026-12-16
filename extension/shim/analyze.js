// src/analyze.js 자리. deals.js 에 메모리 저장소를 물린다.
import { useStore } from './deals.js';
import { loadConfig } from './config.js';
import { latestCells, liveFares, partnerFares, pastFares } from './db.js';

export * from './deals.js';
export { latestCells };
useStore({ config: loadConfig, now: Date.now, cells: latestCells, live: liveFares, partner: partnerFares, past: pastFares });
