// 사이트 서버 (Cloudflare Workers). 하는 일은 맡아 두기와 나눠 주기뿐이다 — 계산은 PC 와 브라우저가 한다.
// 무료 요금제의 처리 시간이 요청당 10ms 라, 올라온 덩어리는 풀어 보지 않고 그대로 보관한다.
//
//   보는 사람 : POST /api/login · GET /api/state · GET /api/data
//   수집 PC   : POST /api/hello · POST /api/push · GET /api/batch/<번호> · POST /api/publish
//   등록      : POST /api/join          수집 도구를 단 PC 가 스스로 만든 열쇠로 등록한다 (지금은 바로 받는다)
//   주인      : GET·POST /api/members   누가 올리고 있는지 보고 내보낸다
// 수집 PC 는 Authorization: Bearer <열쇠>. 주인의 열쇠는 UPLOAD_KEY, 나머지는 등록된 열쇠만 통한다.
const KEEP_DAYS = 30;                 // 이보다 오래 꺼져 있던 PC 는 그동안의 기록을 건너뛴다
const ACTIVE_MINUTES = 25;            // PC 는 10분마다 들른다. 두 번 빠지면 쉬는 것으로 본다
const MAX_UPLOAD = 20 * 1024 * 1024;
const DAY = 86_400_000;
const MAX_MEMBERS = 50;               // 지금은 승인 없이 받는다. 등록된 PC 총수 상한 (저장 횟수 보호)
const MAX_PER_NET = 8;                // 한 인터넷(공유기)에서 이만큼까지
const WAIT_DAYS = 14;

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
});

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function sign(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}
/** 글자 수나 맞은 자리로 비밀번호를 짐작할 수 없게, 둘 다 서명으로 바꿔 견준다. */
async function same(a, b, secret) {
  const [x, y] = await Promise.all([sign(secret, a), sign(secret, b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

const TOKEN = /^[0-9a-f]{64}$/;
const isPublic = (env) => env.PUBLIC === '1';
const viewToken = (env) => sign(env.VIEW_PASSWORD, 'flight-deal-radar view');
async function canView(req, env) {
  if (isPublic(env)) return true;
  if (!env.VIEW_PASSWORD) return false;                // 비밀번호를 안 정했으면 열어 주지 않는다
  const got = /(?:^|;\s*)view=([0-9a-f]{64})/.exec(req.headers.get('Cookie') ?? '')?.[1];
  return Boolean(got) && same(got, await viewToken(env), env.VIEW_PASSWORD);
}
const bearer = (req) => /^Bearer (.+)$/.exec(req.headers.get('Authorization') ?? '')?.[1];
const fingerprint = async (token) => hex(await crypto.subtle.digest('SHA-256', enc.encode(token))).slice(0, 32);
/** 올린 쪽이 누구인지. 주인이면 { owner }, 허용받은 PC 면 { id }, 아니면 null */
async function collectorOf(req, env) {
  const key = bearer(req);
  if (!key || !env.UPLOAD_KEY) return null;
  if (await same(key, env.UPLOAD_KEY, env.UPLOAD_KEY)) return { owner: true };
  if (!TOKEN.test(key)) return null;
  const id = await fingerprint(key);
  const m = await env.DB.prepare('SELECT name FROM member WHERE id = ? AND ok = 1').bind(id).first();
  return m && { id: `도구:${id}`, name: m.name };       // 이름표는 여기서 정한다. 다른 PC 인 척할 수 없다
}

/** 같은 인터넷(공유기)을 쓰는 PC 인지 가리는 표. 주소 자체는 남기지 않는다. IPv6 은 앞 네 토막이 한 집이다. */
async function networkOf(req, env) {
  const ip = req.headers.get('CF-Connecting-IP') ?? 'local';
  const home = ip.includes(':') ? ip.split('::')[0].split(':').slice(0, 4).join(':') : ip;
  return (await sign(env.UPLOAD_KEY, home)).slice(0, 12);
}

const getBundle = async (env) => JSON.parse((await env.DB.prepare("SELECT v FROM site WHERE k = 'bundle'").first())?.v ?? 'null');
const headOf = async (env) => (await env.DB.prepare('SELECT MAX(id) AS id FROM batch').first())?.id ?? 0;
const activePCs = async (env) => (await env.DB.prepare('SELECT * FROM device WHERE seen >= ? ORDER BY joined, id').bind(Date.now() - ACTIVE_MINUTES * 60_000).all()).results;

/**
 * 이 PC 의 몫. 같은 인터넷을 쓰는 PC 들은 네이버 한도도 함께 쓰므로 한 대만 모으고 나머지는 대기한다.
 * 그 한 대가 꺼지면 다음 PC 가 이어받는다.
 */
export function shareOf(devices, id) {
  const leaders = [];
  for (const d of devices) if (d.auto && !leaders.some((l) => l.net === d.net)) leaders.push(d);
  const index = leaders.findIndex((d) => d.id === id);
  const me = devices.find((d) => d.id === id);
  return {
    index, count: Math.max(1, leaders.length),
    standby: Boolean(me?.auto) && index < 0,
    partner: devices.find((d) => d.auto && d.partner)?.id === id,
  };
}

async function hello(req, env, who) {
  const b = await req.json();
  const id = who.id ?? String(b.device ?? '').slice(0, 80);
  if (!id) return json({ error: '어느 PC 인지 알 수 없습니다' }, 400);
  const now = Date.now();
  await env.DB.prepare(`
    INSERT INTO device (id, name, net, auto, partner, joined, seen) VALUES (?1,?2,?3,?4,?5,?6,?6)
    ON CONFLICT(id) DO UPDATE SET name = ?2, net = ?3, auto = ?4, partner = ?5, seen = ?6
  `).bind(id, who.name ?? String(b.name ?? '').slice(0, 60), await networkOf(req, env), b.auto ? 1 : 0, b.partner ? 1 : 0, now).run();
  const [devices, head, bundle, batches, waiting] = await Promise.all([
    activePCs(env), headOf(env), getBundle(env),
    env.DB.prepare('SELECT id, device FROM batch WHERE id > ? ORDER BY id LIMIT 200').bind(Number(b.after) || 0).all(),
    who.owner ? env.DB.prepare('SELECT COUNT(*) AS n FROM member WHERE ok = 0').first() : null,
  ]);
  return json({
    head, bundle, share: shareOf(devices, id),
    batches: batches.results.map((x) => ({ id: x.id, mine: x.device === id })),
    devices: devices.map((d) => ({ name: who.owner ? d.name : '', auto: Boolean(d.auto), me: d.id === id })),   // 남의 이름은 주인만 본다
    ...(who.owner ? { waiting: waiting.n } : {}),
  });
}

async function upload(req) {
  const body = await req.arrayBuffer();
  if (!body.byteLength || body.byteLength > MAX_UPLOAD) return null;
  return body;
}

/** 새 기록 한 묶음. 본문을 먼저 넣고 번호를 매겨야, 번호를 본 PC 가 빈 것을 받지 않는다. */
async function push(req, env, who) {
  const device = who.id ?? (req.headers.get('X-Device') ?? '').slice(0, 80);
  const body = await upload(req);
  if (!body || !device) return json({ error: '올릴 내용이 없거나 너무 큽니다' }, 400);
  const key = `batch:${crypto.randomUUID()}`;
  await env.STORE.put(key, body, { expirationTtl: KEEP_DAYS * 86_400 });
  const r = await env.DB.prepare('INSERT INTO batch (device, at, body) VALUES (?,?,?) RETURNING id').bind(device, Date.now(), key).first();
  return json({ id: r.id });
}

async function batch(id, env) {
  const row = await env.DB.prepare('SELECT body FROM batch WHERE id = ?').bind(Number(id) || 0).first();
  const body = row && await env.STORE.get(row.body, 'stream');
  // 방금 올린 것은 다른 지역에 아직 안 보일 수 있다. PC 는 다음에 들를 때 여기서부터 다시 받는다.
  if (!body) return json({ error: '아직 없습니다' }, 404);
  return new Response(body, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' } });
}

/** 화면 자료를 바꾼다. 더 많은 기록을 합친 쪽이 이긴다. */
async function publish(req, url, env) {
  const through = Math.min(Number(url.searchParams.get('through')) || 0, await headOf(env));   // 없는 번호를 대면 뒤의 자료가 다 밀린다
  const v = Number(url.searchParams.get('v')) || 0;
  const body = await upload(req);
  if (!body) return json({ error: '올릴 내용이 없거나 너무 큽니다' }, 400);
  const cur = await getBundle(env);
  if (cur && cur.v >= v && through < cur.through) return json({ skipped: true });
  const id = crypto.randomUUID();
  await env.STORE.put(`bundle:${id}`, body);
  const next = { id, through, v, at: Date.now(), prev: cur?.id ?? null };
  await env.DB.batch([
    env.DB.prepare("INSERT INTO site (k, v) VALUES ('bundle', ?1) ON CONFLICT(k) DO UPDATE SET v = ?1").bind(JSON.stringify(next)),
    env.DB.prepare('DELETE FROM batch WHERE at < ?').bind(Date.now() - KEEP_DAYS * DAY),
    env.DB.prepare('DELETE FROM device WHERE seen < ?').bind(Date.now() - KEEP_DAYS * DAY),
    env.DB.prepare('DELETE FROM member WHERE ok = 0 AND joined < ?').bind(Date.now() - WAIT_DAYS * DAY),
  ]);
  if (cur?.prev) await env.STORE.delete(`bundle:${cur.prev}`);   // 보고 있던 사람을 위해 직전 것은 한 번 더 남긴다
  return json({ ok: true, id });
}

/** 수집 도구가 자기 열쇠로 등록한다. 지금은 주인 승인 없이 바로 받는다(ok=1). 내보낸 PC(ok=2)는 막혀 있다. */
async function join(req, env) {
  const token = bearer(req);
  if (!TOKEN.test(token ?? '')) return json({ error: '열쇠 모양이 다릅니다' }, 400);
  const id = await fingerprint(token);
  const code = id.slice(0, 4).toUpperCase();             // 주인이 화면에서 맞춰 볼 짧은 번호
  const answer = (ok) => json({ state: ['waiting', 'ok', 'no'][ok], code });
  const had = await env.DB.prepare('SELECT ok FROM member WHERE id = ?').bind(id).first();
  if (had) return answer(had.ok);
  const b = await req.json().catch(() => ({}));
  const name = String(b.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);
  if (!name) return json({ error: '이름을 적어 주세요' }, 400);
  const net = await networkOf(req, env);
  // 지금은 주인 승인 없이 바로 올릴 수 있게 한다. 한 사람이 끝없이 늘리는 것만 막는다.
  const n = await env.DB.prepare('SELECT COUNT(*) AS n, SUM(net = ?) AS near FROM member WHERE ok <> 2').bind(net).first();
  if (n.n >= MAX_MEMBERS || (n.near ?? 0) >= MAX_PER_NET) return json({ error: '등록된 PC가 많습니다. 주인 화면에서 안 쓰는 PC를 내보낸 뒤 다시 해 주세요' }, 429);
  await env.DB.prepare('INSERT INTO member (id, name, net, ok, joined) VALUES (?,?,?,1,?) ON CONFLICT DO NOTHING').bind(id, name, net, Date.now()).run();
  return answer(1);
}

async function members(req, env) {
  if (req.method === 'POST') {
    const { id, ok } = await req.json();
    await env.DB.batch([
      env.DB.prepare('UPDATE member SET ok = ? WHERE id = ?').bind(ok ? 1 : 2, String(id)),
      ...(ok ? [] : [env.DB.prepare('DELETE FROM device WHERE id = ?').bind(`도구:${id}`)]),
    ]);
  }
  const { results } = await env.DB.prepare(`
    SELECT m.id, m.name, m.ok, m.joined, d.seen, d.auto FROM member m LEFT JOIN device d ON d.id = '도구:' || m.id
     WHERE m.ok < 2 ORDER BY m.ok, m.joined
  `).all();
  return json({ members: results.map((m) => ({ ...m, ok: m.ok === 1, code: m.id.slice(0, 4).toUpperCase() })) });
}

async function login(req, env) {
  const { password } = await req.json().catch(() => ({}));
  if (!env.VIEW_PASSWORD || !password || !(await same(String(password), env.VIEW_PASSWORD, env.VIEW_PASSWORD))) {
    return json({ error: '비밀번호가 맞지 않습니다' }, 401);
  }
  return json({ ok: true }, 200, { 'Set-Cookie': `view=${await viewToken(env)}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax` });
}

async function data(req, env) {
  const cur = await getBundle(env);
  if (!cur) return json({ error: '아직 올라온 자료가 없습니다' }, 404);
  const etag = `"${cur.id}"`;
  const headers = { ETag: etag, 'Cache-Control': 'private, no-cache', Vary: 'Cookie', 'X-Through': String(cur.through) };
  if (req.headers.get('If-None-Match')?.includes(etag)) return new Response(null, { status: 304, headers });
  const body = await env.STORE.get(`bundle:${cur.id}`, 'stream') ?? (cur.prev && await env.STORE.get(`bundle:${cur.prev}`, 'stream'));
  if (!body) return json({ error: '잠시 뒤 다시 시도해 주세요' }, 503);
  // 압축된 그대로 내보낸다. 브라우저가 직접 푼다(DecompressionStream).
  return new Response(body, { headers: { ...headers, 'Content-Type': 'application/octet-stream' } });
}

async function route(req, env) {
  const url = new URL(req.url);
  const { pathname: p } = url;
  const post = req.method === 'POST';

  if (p === '/api/login' && post) return login(req, env);
  if (p === '/api/state' || p === '/api/data') {
    if (!(await canView(req, env)) && !(await collectorOf(req, env))) return json({ error: 'login' }, 401);
    if (p === '/api/data') return data(req, env);
    const [bundle, devices] = await Promise.all([getBundle(env), activePCs(env)]);
    return json({ id: bundle?.id ?? null, at: bundle?.at ?? null, collectors: devices.some((d) => d.auto) ? shareOf(devices).count : 0 });
  }

  if (p === '/api/join' && post) return join(req, env);

  const forPC = { '/api/hello': post, '/api/push': post, '/api/publish': post };
  const one = /^\/api\/batch\/(\d+)$/.exec(p);
  if (!forPC[p] && !one && p !== '/api/members') return json({ error: 'not found' }, 404);
  const who = await collectorOf(req, env);
  if (!who) return json({ error: '올리기 열쇠가 맞지 않습니다' }, 401);
  if (p === '/api/members') return who.owner ? members(req, env) : json({ error: '주인만 볼 수 있습니다' }, 403);
  if (one) return batch(one[1], env);
  return p === '/api/hello' ? hello(req, env, who) : p === '/api/push' ? push(req, env, who) : publish(req, url, env);
}

export default {
  async fetch(req, env) {
    try { return await route(req, env); } catch (e) {
      console.error(e);
      return json({ error: '서버 오류' }, 500);
    }
  },
};
