// 사이트에서만 쓰는 부분 — 로그인, 자료 받기, 새 자료가 올라왔는지 살피기.
const engine = new Worker('/engine.js', { type: 'module' });
const waiting = new Map();
let seq = 0;
engine.onmessage = ({ data: { id, result, error } }) => {
  const w = waiting.get(id);
  waiting.delete(id);
  if (error) w?.reject(new Error(error)); else w?.resolve(result);
};
engine.onerror = () => { for (const w of waiting.values()) w.reject(new Error('이 브라우저에서는 계산기를 켤 수 없습니다')); waiting.clear(); };
const ask = (msg) => new Promise((resolve, reject) => { waiting.set(++seq, { resolve, reject }); engine.postMessage({ id: seq, ...msg }); });

/** 화면을 덮는 안내. 단추를 누르면 onSubmit 을 부르고, 글을 돌려주면 그 글을 오류로 보여준다. */
function cover({ title, text, password = false, button, onSubmit }) {
  return new Promise((done) => {
    const el = document.createElement('form');
    el.className = 'cover-page';
    el.innerHTML = `<div><h2></h2><p></p>
      ${password ? '<input type="password" name="password" autocomplete="current-password" aria-label="비밀번호" required autofocus>' : ''}
      <button class="act primary"></button><p class="bad" role="alert"></p></div>`;
    el.querySelector('h2').textContent = title;
    el.querySelector('p').textContent = text;
    el.querySelector('button').textContent = button;
    el.addEventListener('submit', async (e) => {
      e.preventDefault();
      const b = el.querySelector('button');
      b.disabled = true;
      const bad = await onSubmit(el.elements.password?.value).catch(() => '연결하지 못했습니다. 인터넷을 확인해 주세요.');
      b.disabled = false;
      if (bad) { el.querySelector('.bad').textContent = bad; el.elements.password?.select(); return; }
      el.remove();
      done();
    });
    document.body.append(el);
    el.querySelector('input')?.focus();
  });
}

const askPassword = () => cover({
  title: '✈ Flight Deal Radar', text: '비밀번호를 한 번 넣으면 이 기기에서는 다시 묻지 않습니다.', password: true, button: '들어가기',
  async onSubmit(password) {
    const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
    return r.ok ? null : (await r.json().catch(() => ({}))).error ?? '들어가지 못했습니다';
  },
});

let live = {};                           // { id: 지금 올라와 있는 자료, collectors: 수집 중인 PC 수 }
let shown = null;
async function peek() {
  const r = await fetch('/api/state').catch(() => null);
  if (r?.ok) live = await r.json();
  return live;
}

async function load() {
  for (;;) {
    const r = await ask({ load: true }).catch((e) => ({ error: e.message }));
    if (r.ok) { await peek(); shown = live.id; return; }
    if (r.login) await askPassword();
    else await cover({ title: '아직 볼 수 없습니다', text: r.error, button: '다시 시도', onSubmit: async () => null });
  }
}
const ready = load();

export async function api(path) {
  await ready;
  const r = await ask({ path });
  return path.startsWith('/api/status') ? { ...r, collectors: live.collectors ?? null } : r;
}

/** 새 자료가 올라오면 받아서 알린다. 화면을 보고 있을 때만 묻는다. */
export function onNewData(changed) {
  let busy = false;
  const look = async () => {
    if (document.hidden || busy) return;
    busy = true;
    try {
      await ready;
      const before = live.collectors;
      const { id, collectors } = await peek();
      if (id && id !== shown) {
        const r = await ask({ load: true });
        if (!r.ok) return;
        shown = id;
        changed();
      } else if (collectors !== before) changed();
    } catch { /* 다음에 다시 본다 */ } finally { busy = false; }
  };
  setInterval(look, 60_000);
  document.addEventListener('visibilitychange', look);
}
