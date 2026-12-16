const $ = (s) => document.querySelector(s);
const ask = (msg) => chrome.runtime.sendMessage(msg);
const WORK = {
  calendar: '1년치 가격을 받고 있습니다.', range: '날짜별 가격을 받고 있습니다.',
  verify: '실제 판매 가격을 확인하고 있습니다.', overnight: '1박 2일 일정을 확인하고 있습니다.',
};
let busy = false;
let shown = '';

/** 지금 상태 → [큰 글씨, 설명] */
function now(s) {
  if (!s.on) return ['멈춤', '가격을 모으지 않고 있습니다.'];
  if (s.state !== 'ok') return ['허용을 기다리는 중', ''];
  if (s.standby) return ['대기 중', '같은 인터넷을 쓰는 다른 PC 가 모으고 있습니다. 그 PC 가 꺼지면 이어서 모읍니다.'];
  if (!s.work) return ['준비하는 중', '잠시만 기다려 주세요.'];
  if (s.work.blocked) return ['잠시 쉬는 중', '네이버가 요청을 잠깐 막았습니다. 몇 분 뒤 알아서 다시 합니다.'];
  if (s.work.running) return ['모으는 중', WORK[s.work.mode] ?? ''];
  if (s.work.mode) return ['모으는 중', '다음 묶음 전에 잠깐 쉬고 있습니다.'];
  return ['모두 최신입니다', `약 ${Math.max(1, Math.ceil((Date.parse(s.work.nextAt) - Date.now()) / 60_000))}분 뒤에 다시 모읍니다.`];
}

function draw(s) {
  const el = document.createElement('div');
  const add = (tag, text, cls = '', to = el) => {
    const x = document.createElement(tag);
    x.textContent = text;
    x.className = cls;
    to.append(x);
    return x;
  };
  const showError = () => { if (s.error) add('p', s.error, 'warn'); };

  if (!s.name) {
    add('p', '크롬이 켜져 있는 동안 네이버 항공권 가격을 조금씩 모아 사이트에 보탭니다.');
    const ul = add('ul', '');
    for (const t of ['읽는 것은 항공권 가격뿐입니다', '네이버 로그인은 이 PC에서 더 빠르게 모으는 데만 쓰고, 밖으로 보내지 않습니다', '언제든 멈추거나 지울 수 있습니다']) add('li', t, '', ul);
    showError();
    const form = add('form', '');
    add('label', '이름 (사이트 주인이 알아볼 수 있게)', '', form).htmlFor = 'name';
    Object.assign(add('input', '', '', form), { id: 'name', maxLength: 30, required: true, autocomplete: 'off', placeholder: '예: 거실 노트북' });
    add('button', '수집 신청하기', 'main', form);
    form.onsubmit = (e) => { e.preventDefault(); act({ do: 'start', name: $('#name').value }); };
  } else if (s.state === 'no') {
    add('p', '사이트 주인이 허용하지 않았습니다', 'big');
    add('p', '크롬의 확장 프로그램 화면에서 이 도구를 지우셔도 됩니다.', 'sub');
  } else {
    const [title, text] = now(s);
    add('p', title, 'big');
    if (text) add('p', text, 'sub');
    if (s.on && s.state !== 'ok') {
      add('p', '사이트 주인에게 이 번호를 알려 주세요.');
      add('p', s.code ?? '', 'code');
      add('p', '허용되면 저절로 시작합니다. 이 창은 닫아도 됩니다.', 'sub');
    }
    if (s.state === 'ok') add('p', `지금까지 모은 가격 ${s.sent.toLocaleString('ko-KR')}건`);
    if (s.state === 'ok' && s.work && !s.login) add('p', '네이버에 로그인해 두면 더 빠르게 모읍니다.', 'sub');
    showError();
    add('button', s.on ? '멈추기' : '다시 시작', s.on ? '' : 'main').onclick = () => act({ do: s.on ? 'stop' : 'start' });
  }
  if (s.update) {
    const p = add('p', '새 버전이 나왔습니다. ', 'warn update');
    Object.assign(add('a', '사이트에서 다시 받기', '', p), { href: s.site, target: '_blank' });
  }
  $('#view').replaceChildren(el);
}

async function refresh() {
  if (busy) return;
  const s = await ask({ do: 'state' });
  const key = JSON.stringify(s);
  if (busy || key === shown) return;                 // 바뀐 게 없으면 치던 이름을 지우지 않는다
  shown = key;
  if (!$('#name')?.value || s.name) draw(s);
}

async function act(msg) {
  busy = true;
  const b = $('#view button');
  if (b) Object.assign(b, { disabled: true, textContent: '잠시만요…' });
  const s = await ask(msg);
  busy = false;
  shown = JSON.stringify(s);
  draw(s);
}

refresh();
setInterval(refresh, 1500);
