// 사이트 서버(worker.js)를 이 PC 에서 돌려 본다. Cloudflare 의 D1·KV 자리에 SQLite 와 메모리를 끼운다.
//   node cloud/local.mjs   →  http://localhost:8787   (열쇠·비밀번호는 cloud/.dev.vars)
// 공식 도구(wrangler dev)는 서명 없는 실행 파일을 띄워야 해서, 스마트 앱 컨트롤이 켜진 PC 에서는 막힌다.
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import worker from './worker.js';

const HERE = dirname(fileURLToPath(import.meta.url));

export function localEnv(vars = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(resolve(HERE, 'schema.sql'), 'utf8'));
  const prepare = (sql, args = []) => ({
    bind: (...a) => prepare(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
  });
  const kv = new Map();
  return {
    DB: { prepare, batch: (list) => Promise.all(list.map((s) => s.run())) },
    STORE: {
      put: async (k, v) => { kv.set(k, v); },
      get: async (k) => (kv.has(k) ? new Blob([kv.get(k)]).stream() : null),
      delete: async (k) => { kv.delete(k); },
    },
    kv, ...vars,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = localEnv(Object.fromEntries(readFileSync(resolve(HERE, '.dev.vars'), 'utf8').trim().split(/\r?\n/).map((l) => l.split(/=(.*)/s).slice(0, 2))));
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json' };
  const csp = /Content-Security-Policy: (.*)/.exec(readFileSync(resolve(HERE, 'dist/_headers'), 'utf8'))[1];
  createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost:8787');
    if (!url.pathname.startsWith('/api/')) {
      try {
        const file = url.pathname === '/' ? '/index.html' : url.pathname;
        const body = readFileSync(resolve(HERE, 'dist', `.${file}`));
        res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Content-Security-Policy': csp, 'Cache-Control': 'no-cache' }).end(body);
      } catch { res.writeHead(404).end(); }
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const r = await worker.fetch(new Request(url, {
      method: req.method, headers: { ...req.headers, 'cf-connecting-ip': req.headers['x-test-ip'] ?? '203.0.113.1' },
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    }), env);
    res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
  }).listen(8787, '127.0.0.1', () => console.log('시험용 사이트 → http://localhost:8787'));
}
