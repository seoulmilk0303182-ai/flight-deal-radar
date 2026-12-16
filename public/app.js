// PC 화면에서는 서버가, 사이트에서는 브라우저 안의 계산기(engine.js)가 같은 물음에 답한다.
const SITE = document.documentElement.dataset.site === 'cloud';
const { api, onNewData } = SITE ? await import('/site.js')
  : { api: (path) => fetch(path).then((r) => r.json()), onNewData: () => {} };

const $ = (s) => document.querySelector(s);

const state = {
  tripType: 'RT',
  selected: [],
  stayMin: null,          // 체류 범위 (박). 양 끝이면 조건 없음
  stayMax: null,
  stayBounds: [1, 14],
  departFrom: '',
  departTo: '',
  calOpen: false,
  calMonth: '',
  sort: 'adviceRank',
  order: 'asc',
  q: '',
  rows: [],
  meta: null,
  openKey: null,
  stayPanelOpen: false,
  regions: [],
  wasCollecting: false,
  nonstop: localStorage.getItem('fdr.nonstop') === '1',   // 직항만
};

const COLUMNS = [
  { key: null,             label: '',            cls: 'rank', sortable: false },
  { key: 'name',           label: '목적지',       cls: 'c-name l' },
  { key: 'price',          label: '1인 가격',     cls: 'c-price', tip: '성인 1명 왕복. 네이버에서 실제로 검색해 확인한 최저가 (카드 할인 제외)' },
  { key: 'departDate',     label: '일정',         cls: 'c-date l' },
  { key: 'adviceRank',     label: '추천',         cls: 'c-judge l', tip: '그곳에 가는 보통 가격보다 싼지, 이 표가 지난 반년 중 싼 때인지를 함께 본 결과' },
  { key: 'saveWon',        label: '평소보다',     cls: 'c-season', tip: '그 목적지를 같은 시기(성수기·평시·비수기)에 가는 보통 가격과 비교해 아끼는 돈' },
  { key: 'wonPerKm',       label: 'km당',         cls: 'c-km', tip: '비행 거리 1km에 내는 돈(왕복이면 오가는 거리 합). 아래는 비슷한 거리 노선들의 중앙값' },
  { key: null,             label: '',            cls: 'c-link', sortable: false },
];

// 낮을수록 좋은 값들은 오름차순을 기본으로 잡는다.
const ASC_FIRST = ['adviceRank', 'wonPerKm', 'kmVsPeers', 'price', 'vsPastPct', 'pastPercentile', 'vsExpectedPct', 'name', 'departDate', 'stayNights'];

const won = (v) => (v == null ? '—' : v.toLocaleString('ko-KR') + '원');
const man = (v) => (v == null ? '—' : (v / 10000).toFixed(1) + '만');
const seasonChip = (s) => (s ? `<span class="season s-${s === '성수기' ? 'hi' : s === '비수기' ? 'lo' : 'mid'}">${s}</span>` : '');
/** '12분 전' · '3시간 전' · '2일 전' */
const agoText = (iso) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  const h = Math.round(m / 60);
  return m < 1 ? '방금' : m < 60 ? `${m}분 전` : h < 24 ? `${h}시간 전` : `${Math.max(1, Math.round(m / 1440))}일 전`;
};
/** 한국 시각으로 '12/16 14:05' */
const kstStamp = (iso) => {
  const s = new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' });
  return `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))} ${s.slice(11, 16)}`;
};
const kstDay = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
const daysLeft = (d) => Math.round((Date.parse(d) - Date.parse(addDays(0))) / 86_400_000);
/** '1월 23일 (토)'. 1년 가까이 남았으면 헷갈리지 않게 해를 붙인다 */
const day = (d) => `${daysLeft(d) > 300 ? `${d.slice(0, 4)}년 ` : ''}${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일 (${dowOf(d)})`;
/** 받은 날 → '오늘' · '어제' · '3일 전' */
const dayAgo = (d) => { const n = -daysLeft(d); return n <= 0 ? '오늘' : n === 1 ? '어제' : `${n}일 전`; };
const plusDays = (d, n) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
/** '4.3% 비쌈' */
function diff(v) {
  if (v == null) return '';
  if (Math.abs(v) < 0.5) return '<span class="flat">비슷함</span>';
  return v < 0 ? `<span class="down">${Math.abs(v).toFixed(1)}% 쌈</span>` : `<span class="up">${v.toFixed(1)}% 비쌈</span>`;
}
/** '15.4만원' · '8천원' */
const manWon = (v) => (v >= 10_000 ? `${(v / 10_000).toFixed(1).replace(/\.0$/, '')}만원` : `${Math.max(1, Math.round(v / 1000))}천원`);
const ADVICE_CLS = { '지금 사기 좋음': 'g-Ap', '괜찮음': 'g-A', '보통': 'g-B', '기다려 보기': 'g-C', '비싼 편': 'g-C', '비싼 노선': 'g-C' };
const adviceCls = (r) => ADVICE_CLS[r.advice] ?? 'g-q';
/** 확인한 표의 경유 — [가는 편, 오는 편] */
function stopsText(s) {
  if (!s?.length) return '';
  if (s.every((n) => n === 0)) return s.length > 1 ? '왕복 직항' : '직항';
  if (s.length === 1) return `경유 ${s[0]}번`;
  return s[0] === s[1] ? `경유 ${s[0]}번씩` : `가는 편 ${s[0] ? `경유 ${s[0]}번` : '직항'} · 오는 편 ${s[1] ? `경유 ${s[1]}번` : '직항'}`;
}
/** 같은 날 직항 일반가 — 0 이면 직항이 없는 날 */
const directText = (d, price) => (d == null ? '' : d === 0 ? '이날 직항 없음' : d === price ? '' : `직항은 ${won(d)}`);

/** 표 한 줄에 붙는 짧은 이유 */
function adviceShort(r) {
  const low = r.grade === 'A+' || r.grade === 'A';
  switch (r.advice) {
    case '지금 사기 좋음': return `기록 ${r.pastDays}일 중 최저`;
    case '괜찮음': return low ? `기록 ${r.pastDays}일 중 싼 때` : r.nonstop ? '이 시기 직항치고 쌈' : '이 시기치고 쌈';
    case '보통': return r.heldBySeason ? '이 시기치고 비쌈' : '평범한 가격';
    case '기다려 보기': return `기록 ${r.pastDays}일 중 ${r.pastCheaperDays}일 더 쌌음`;
    case '비싼 편': return '출발이 가까움';
    case '비싼 노선': return `비슷한 거리보다 km당 ${r.kmVsPeers}배`;
    case '판단 보류': return '가격 기록 쌓는 중';
    default: return '실제 가격 확인 중';
  }
}
/** 상세에 쓰는 긴 설명. 결론을 마지막 문장에 둔다 */
function adviceWhy(r) {
  if (!r.verified) return '아직 네이버에서 실제 가격을 확인하지 않았습니다. 자동 수집이 곧 확인합니다.';
  const when = r.season ? `${r.season} 보통 가격` : '같은 시기 보통 가격';
  const trip = r.saveWon == null ? '' : Math.abs(r.vsExpectedPct) < 0.5 ? `${when}과 비슷하고, `
    : r.saveWon > 0 ? `${when}보다 ${manWon(r.saveWon)} 싸고, ` : `${when}보다 ${manWon(-r.saveWon)} 비싸고, `;
  const past = r.pastCheaperDays == null
    ? (r.pastDays ? `이 표의 지난 가격은 아직 ${r.pastDays}일치뿐입니다` : '이 표의 지난 가격 기록은 아직 없습니다')
    : r.pastCheaperDays === 0 ? `이 표는 지난 ${r.pastDays}일 동안 지금보다 싼 적이 없었습니다`
      : `이 표는 지난 ${r.pastDays}일 중 ${r.pastCheaperDays}일이 지금보다 쌌습니다`;
  const end = {
    '지금 사기 좋음': '지금 사는 게 이득입니다.',
    '괜찮음': '지금 사도 손해는 아닙니다.',
    '보통': '급하지 않다면 지켜봐도 됩니다.',
    '기다려 보기': '이 표는 더 쌀 때가 많았으니 며칠 지켜보세요.',
    '비싼 편': '다만 출발이 3주 안이라 기다리면 더 오를 수 있습니다.',
    '판단 보류': '기록이 더 쌓이면 살 때인지 알려 드립니다.',
  }[r.advice] ?? '';
  if (r.nonstop && r.grade === '?') {
    return `${trip ? trip.replace(/, $/, '') : '그 시기 직항 보통 가격을 아직 모릅니다'}. 직항끼리만 견준 값이고, 직항은 지난 가격 기록이 없어 '지금 사기 좋음' 까지는 판단하지 않습니다. ${end}`;
  }
  if (r.advice === '비싼 노선') {
    return `${trip}${past}. 다만 비슷한 거리 노선보다 km당 ${r.kmVsPeers}배 비쌉니다. 표가 적어 평소 가격부터 높게 잡힌 노선이라, 평소보다 싸다는 금액을 그대로 이득으로 보기 어렵습니다.`;
  }
  return `${trip}${past}. ${end}`;
}
/** km당 가격과, 비슷한 거리 노선들의 중앙값 */
function perKm(r) {
  if (r.wonPerKm == null) return '<span class="nil">—</span>';
  const cls = r.pricey ? 'up' : r.kmVsPeers != null && r.kmVsPeers <= 0.8 ? 'down' : '';
  return `<span class="${cls}">${r.verified ? '' : '약 '}${Math.round(r.wonPerKm)}원</span>${r.kmPeerWon ? `<div class="meta">비슷한 거리 ${r.kmPeerWon}원</div>` : ''}`;
}
/** 평소보다 얼마나 아끼나 */
function saving(r) {
  if (!r.verified) return '<span class="nil">확인 전</span>';
  if (r.saveWon == null) return '<span class="nil">—</span><div class="meta">비교 자료 부족</div>';
  const body = Math.abs(r.vsExpectedPct) < 0.5 ? '<span class="flat">비슷함</span>'
    : r.saveWon > 0 ? `<span class="${r.pricey ? 'flat' : 'down'}">${manWon(r.saveWon)} 쌈</span>` : `<span class="up">${manWon(-r.saveWon)} 비쌈</span>`;
  return `${body}<div class="meta">${r.pricey && r.saveWon > 0 ? '평소가 비싼 노선' : `보통 ${manWon(r.expected)}`}</div>`;
}

const hhmm = (t) => `${t.slice(8, 10)}:${t.slice(10, 12)}`;
/** 해외 판매처 비교 한 줄. 기록이 없으면 아예 보이지 않는다 */
function partnerRow(row) {
  const p = row.partner;
  const r = row.partnerRoute;
  if (p) return ['해외 판매처 같은 표', won(p.price), diff(row.vsPartnerPct)];
  if (r?.vsPct != null) return ['해외 판매처', '같은 날짜끼리 비교', `네이버가 ${diff(r.vsPct)}`];
  return null;
}
const stayFiltered = () => state.stayMin !== state.stayBounds[0] || state.stayMax !== state.stayBounds[1];
/** 체류 범위를 걸었을 때만 쿼리에 싣는다 */
function putStay(q) {
  if (state.nonstop) q.set('nonstop', '1');
  if (state.stayMin != null && stayFiltered()) { q.set('stayMin', state.stayMin); q.set('stayMax', state.stayMax); }
  return q;
}
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const dowOf = (d) => DOW[new Date(`${d}T00:00:00Z`).getUTCDay()];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** 같은 조건으로 네이버항공권을 여는 링크. 표시가를 그 자리에서 검증할 수 있게. */
const isDomestic = (region) => region === '국내';
function naverUrl({ origin, destination, region, departDate, returnDate, tripType }) {
  const c = (d) => (d ? d.replace(/-/g, '') : '');
  const out = `${origin}-${destination}-${c(departDate)}`;
  const back = tripType === 'RT' && returnDate ? `/${destination}-${origin}-${c(returnDate)}` : '';
  return isDomestic(region)
    ? `https://flight.naver.com/flights/domestic/${out}${back}?adult=1&fareType=YC`
    : `https://flight.naver.com/flights/international/${out}${back}?adult=1&fareType=Y&cardBenefit=0`;   // 카드혜택을 끈 화면 = 일반가
}

// ---------------------------------------------------------------- 가격 추이

/** 마우스를 올리면 그 날짜의 가격이 뜨는 꺾은선 */
function trendChart(points, { w = 480, h = 110 } = {}) {
  if (!points || points.length < 2) return '';
  const prices = points.map((p) => p.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const span = max - min || 1;
  const pad = 6;
  const x = (i) => pad + (i * (w - pad * 2)) / (points.length - 1);
  const y = (v) => pad + (1 - (v - min) / span) * (h - pad * 2);
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.price).toFixed(1)}`).join(' ');
  const area = `${pad},${h - pad} ${line} ${(w - pad).toFixed(1)},${h - pad}`;

  return `<div class="trend" data-trend='${esc(JSON.stringify({ w, h, pad, min, span, n: points.length }))}'>
    <svg viewBox="0 0 ${w} ${h}">
      <polygon points="${area}" fill="color-mix(in srgb, var(--accent) 12%, transparent)"/>
      <polyline points="${line}" fill="none" stroke="var(--accent)" stroke-width="1.6" stroke-linejoin="round"/>
      <line class="cursor" x1="0" y1="${pad}" x2="0" y2="${h - pad}"/>
      <circle class="dot" r="3.5"/>
    </svg>
    <div class="tip"></div>
  </div>`;
}

/** trendChart 로 그린 요소에 마우스 추적을 붙인다 */
function bindTrend(host, points) {
  const el = host.querySelector('.trend');
  if (!el) return;
  const cfg = JSON.parse(el.dataset.trend);
  const svg = el.querySelector('svg');
  const tip = el.querySelector('.tip');
  const cursor = el.querySelector('.cursor');
  const dot = el.querySelector('.dot');
  const xOf = (i) => cfg.pad + (i * (cfg.w - cfg.pad * 2)) / (cfg.n - 1);
  const yOf = (v) => cfg.pad + (1 - (v - cfg.min) / cfg.span) * (cfg.h - cfg.pad * 2);

  const move = (ev) => {
    const box = svg.getBoundingClientRect();
    const px = ((ev.clientX - box.left) / box.width) * cfg.w;
    let i = Math.round(((px - cfg.pad) / (cfg.w - cfg.pad * 2)) * (cfg.n - 1));
    i = Math.max(0, Math.min(cfg.n - 1, i));
    const p = points[i];
    const cx = xOf(i);
    const cy = yOf(p.price);
    cursor.setAttribute('x1', cx);
    cursor.setAttribute('x2', cx);
    dot.setAttribute('cx', cx);
    dot.setAttribute('cy', cy);
    cursor.classList.add('on');
    dot.classList.add('on');
    tip.classList.add('on');
    tip.textContent = `${day(p.date)} ${won(p.price)}`;
    tip.style.left = `${(cx / cfg.w) * 100}%`;
    tip.style.top = `${(cy / cfg.h) * 100}%`;
  };
  const leave = () => {
    cursor.classList.remove('on');
    dot.classList.remove('on');
    tip.classList.remove('on');
  };
  svg.addEventListener('pointermove', move);
  svg.addEventListener('pointerdown', move);
  svg.addEventListener('pointerleave', leave);
}

// ---------------------------------------------------------------- 표

/** 오늘 + n일 (한국 시각) */
function addDays(n) {
  return new Date(Date.now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
}
const TODAY_KST = () => addDays(0);
const monthOf = (d) => (d || TODAY_KST()).slice(0, 7);
const shiftMonth = (ym, delta) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const daysInMonth = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};
const firstDow = (ym) => new Date(`${ym}-01T00:00:00Z`).getUTCDay();
const fmtShort = (d) => `${d.slice(5, 7)}.${d.slice(8, 10)} (${dowOf(d)})`;

/**
 * 출발일 고르기.
 * 달력 버튼을 누르면 실제 월 격자가 열리고, 두 번 눌러 기간을 잡는다.
 * 다시 열 때는 마지막으로 고른 달에서 시작한다 (오늘 달이 아니라).
 */
function renderDateBar(status) {
  const bar = $('#dateBar');
  const from = state.departFrom;
  const to = state.departTo;
  const cov = new Map((state.meta?.dateOptions ?? []).map((d) => [d.date, d]));
  const collected = status?.counts?.destinations ?? 0;

  const label = !from ? '출발일 전체'
    : (!to || to === from) ? fmtShort(from)
      : `${fmtShort(from)} ~ ${fmtShort(to)}`;

  bar.className = 'datebar' + (from ? ' on' : '');
  bar.innerHTML = `
    <span class="calwrap">
      <button class="act" id="calBtn">📅 ${esc(label)}</button>
      ${state.calOpen ? renderCalPopup(cov, collected) : ''}
    </span>
    ${from ? '<button class="x" id="dateClear" title="날짜 조건 없애기" aria-label="날짜 조건 없애기">✕</button>' : ''}`;

  $('#calBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    state.calOpen = !state.calOpen;
    if (state.calOpen) state.calMonth = state.calMonth || monthOf(from);
    renderDateBar(status);
  });
  bindCalendar(status);

  $('#dateClear')?.addEventListener('click', () => {
    state.departFrom = '';
    state.departTo = '';
    state.calOpen = false;
    state.openKey = null;
    load();
  });
}

/** 날짜 선택 팝업의 월 격자 */
function renderCalPopup(cov, collected) {
  const ym = state.calMonth || monthOf(state.departFrom);
  const today = TODAY_KST();
  const n = daysInMonth(ym);
  const pad = firstDow(ym);
  const from = state.departFrom;
  const to = state.departTo || state.departFrom;

  const cells = [];
  for (let i = 0; i < pad; i++) cells.push('<span></span>');
  for (let day = 1; day <= n; day++) {
    const d = `${ym}-${String(day).padStart(2, '0')}`;
    const past = d < today;
    const o = cov.get(d);
    const ratio = collected ? (o?.destinations ?? 0) / collected : 0;
    const cvd = ratio >= 0.6 ? 'full' : ratio > 0 ? 'has' : '';
    const inRange = from && d > from && d < to;
    const edge = from && (d === from || d === to);
    const cls = ['calday', edge ? 'edge' : '', inRange ? 'range' : '', d === today ? 'today' : ''].filter(Boolean).join(' ');
    const title = o ? `${o.destinations}곳 수집 · 최저 ${man(o.minPrice)}` : '아직 수집 전';
    cells.push(`<button class="${cls}" data-day="${d}" ${past ? 'disabled' : ''} title="${esc(title)}">${day}<span class="cvd ${cvd}"></span></button>`);
  }

  const minMonth = monthOf(today);
  return `<div class="calpop" id="calPop">
    <div class="calhead">
      <button class="calnav" data-mon="-1" ${ym <= minMonth ? 'disabled' : ''}>‹</button>
      <span class="mon">${ym.slice(0, 4)}년 ${Number(ym.slice(5, 7))}월</span>
      <button class="calnav" data-mon="1">›</button>
    </div>
    <div class="calgrid">
      ${['일', '월', '화', '수', '목', '금', '토'].map((w, i) =>
    `<div class="caldow ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</div>`).join('')}
      ${cells.join('')}
    </div>
    <div class="calfoot">
      <span><i style="display:inline-block;width:12px;height:3px;border-radius:2px;background:var(--good);vertical-align:middle"></i> 수집된 날</span>
      <span class="sp"></span>
      <button class="act" data-cal-clear style="font-size:11.5px;padding:3px 9px">전체 날짜</button>
      <button class="act" data-cal-close style="font-size:11.5px;padding:3px 9px">닫기</button>
    </div>
  </div>`;
}

function bindCalendar(status) {
  const pop = $('#calPop');
  if (!pop) return;
  pop.addEventListener('click', (e) => e.stopPropagation());

  pop.querySelectorAll('[data-mon]').forEach((b) => b.addEventListener('click', () => {
    state.calMonth = shiftMonth(state.calMonth || monthOf(state.departFrom), Number(b.dataset.mon));
    renderDateBar(status);
  }));

  pop.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => {
    const d = b.dataset.day;
    // 첫 클릭은 시작일, 두 번째는 종료일. 시작보다 앞을 고르면 거기서 다시 시작한다.
    if (!state.departFrom || state.departTo || d < state.departFrom) {
      state.departFrom = d;
      state.departTo = '';
    } else {
      state.departTo = d;
      state.calOpen = false;
    }
    state.calMonth = monthOf(d);
    state.openKey = null;
    load();
  }));

  pop.querySelector('[data-cal-clear]')?.addEventListener('click', () => {
    state.departFrom = '';
    state.departTo = '';
    state.calOpen = false;
    state.openKey = null;
    load();
  });
  pop.querySelector('[data-cal-close]')?.addEventListener('click', () => {
    state.calOpen = false;
    renderDateBar(status);
  });
}

// 바깥을 누르면 달력을 닫는다
document.addEventListener('click', () => {
  if (!state.calOpen) return;
  state.calOpen = false;
  $('#calPop')?.remove();
});

function renderTabs() {
  const counts = state.meta?.regionCounts ?? {};
  const all = state.regions;
  const on = state.selected;

  $('#regionTabs').innerHTML = all.map((r) => {
    const checked = on.includes(r);
    return '<label class="rchip' + (checked ? ' on' : '') + '">' +
      '<input type="checkbox" value="' + esc(r) + '"' + (checked ? ' checked' : '') + '>' +
      esc(r) + '<span class="count">' + (counts[r] ?? 0) + '</span></label>';
  }).join('') + (on.length ? '<button class="mini-act" data-none>해제</button>' : '');

  $('#regionTabs').querySelectorAll('input[type=checkbox]').forEach((c) => {
    c.addEventListener('change', () => {
      const v = c.value;
      state.selected = c.checked
        ? [...state.selected, v]
        : state.selected.filter((x) => x !== v);
      state.openKey = null;
      load();
    });
  });
  $('#regionTabs').querySelector('[data-none]')?.addEventListener('click', () => {
    state.selected = [];
    state.openKey = null;
    load();
  });
}

function renderHead() {
  $('#thead').innerHTML = COLUMNS.map((c) => {
    if (c.sortable === false) return `<th class="${c.cls ?? ''}">${c.label}</th>`;
    const dir = state.sort === c.key ? (state.order === 'asc' ? '▲' : '▼') : '';
    return `<th class="${c.cls ?? ''}" data-key="${c.key}" title="${esc(c.tip ?? '')}">${c.label} <span class="dir">${dir}</span></th>`;
  }).join('');
  $('#thead').querySelectorAll('th[data-key]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.key;
      if (state.sort === key) state.order = state.order === 'asc' ? 'desc' : 'asc';
      else { state.sort = key; state.order = ASC_FIRST.includes(key) ? 'asc' : 'desc'; }
      $('#sortSel').value = state.sort;
      syncOrderSeg();
      load();
    });
  });
}

function filtered() {
  const q = state.q.trim().toLowerCase();
  if (!q) return state.rows;
  return state.rows.filter((r) =>
    (r.name ?? '').toLowerCase().includes(q) ||
    (r.country ?? '').toLowerCase().includes(q) ||
    (r.destination ?? '').toLowerCase().includes(q) ||
    `${r.originName} ${r.origin}`.toLowerCase().includes(q) ||
    (r.region ?? '').toLowerCase().includes(q));
}

/**
 * 확인 전 줄의 작은 글씨 — 언제 받은 값인지.
 * 다른 노선보다 앞선 날에 받은 값이면 최근 수집에서 빠진 것이라 '지난 값' 이라고 적는다.
 */
function collectedMeta(r) {
  if (state.meta?.asOf && r.capturedDate < state.meta.asOf) return `확인 전 · <span class="stale-tag">지난 값</span> · ${dayAgo(r.capturedDate)} 수집`;
  // 노선을 다 받은 시각이 이 값을 받은 날보다 앞이면(다른 수집이 끼어든 경우) 날짜만 말한다.
  const at = r.collectedAt && kstDay(r.collectedAt) >= r.capturedDate ? agoText(r.collectedAt) : dayAgo(r.capturedDate);
  return `확인 전 · ${at} 수집`;
}

function renderBody({ flash = false } = {}) {
  // 펼친 줄이 바뀌거나 접히면, 그 줄의 칸을 보던 오른쪽 상세도 닫는다.
  if (panel.id && state.openKey !== panel.key) closePanel();
  const rows = filtered();
  const tb = $('#tbody');
  const empty = $('#empty');

  if (!rows.length) {
    tb.innerHTML = '';
    empty.hidden = false;
    empty.innerHTML = state.rows.length
      ? `‘${esc(state.q)}’ 에 맞는 목적지가 없습니다.`
      : (state.regions.length || state.departFrom || stayFiltered())
        ? `이 조건에 맞는 데이터가 아직 없습니다.${state.readOnly ? '' : ' <b>지금 수집</b> 을 눌러 채우세요.'}`
        : '아직 수집된 데이터가 없습니다.<br><br>터미널에서 <code>npm run collect</code> 을 실행하거나 <b>지금 수집</b> 을 누르세요.';
    return;
  }
  empty.hidden = true;

  tb.innerHTML = rows.map((r, i) => {
    const key = `${r.origin}|${r.destination}|${r.tripType}`;
    const open = state.openKey === key;
    const bits = [r.origin === state.meta?.origin ? '' : `${esc(r.originName)} 출발`, esc(r.country), r.tripType === 'OW' ? '편도' : ''].filter(Boolean);
    return `
      <tr class="row ${open ? 'open' : ''} ${flash ? 'fresh' : ''}" data-key="${key}">
        <td class="rank">${i + 1}</td>
        <td class="c-name l"><div class="dest">${esc(r.name)}</div><div class="meta">${bits.join(' · ')}</div></td>
        <td class="c-price">${r.verified
          ? `<div class="price">${won(r.price)}</div><div class="meta">${agoText(r.checkedAt)} 확인</div>`
          : `<div class="price unchecked">약 ${man(r.listedPrice)}</div><div class="meta">${collectedMeta(r)}</div>`}</td>
        <td class="c-date l">${day(r.departDate)}${r.returnDate ? `<span class="ret"> → ${day(r.returnDate)}</span>` : ''}<div class="meta">${[r.stayNights != null ? `<b>${r.stayNights}박</b>` : '', r.trip ? `현지 ${Math.round(r.trip.ground)}시간` : '', stopsText(r.stops)].filter(Boolean).join(' · ')} ${seasonChip(r.season)}</div></td>
        <td class="c-judge l"><span class="pill ${adviceCls(r)}">${r.advice}</span><div class="meta">${adviceShort(r)}</div></td>
        <td class="c-season">${saving(r)}</td>
        <td class="c-km">${perKm(r)}</td>
        <td class="c-link"><a class="nv" href="${naverUrl(r)}" target="_blank" rel="noopener" title="같은 날짜로 네이버항공권에서 열어 예약합니다">예약 ↗</a></td>
      </tr>
      ${open ? `<tr class="detail" data-detail="${key}"><td colspan="${COLUMNS.length}"><div class="inner">불러오는 중…</div></td></tr>` : ''}
    `;
  }).join('');

  tb.querySelectorAll('tr.row').forEach((tr) => {
    tr.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;      // 네이버 링크 클릭은 펼치지 않는다
      state.openKey = state.openKey === tr.dataset.key ? null : tr.dataset.key;
      renderBody();
      if (state.openKey) loadDetail(state.openKey);
    });
  });
}

// ---------------------------------------------------------------- 상세

const qClass = (pct) => (pct == null ? 'none' : pct <= 15 ? 'q0' : pct <= 35 ? 'q1' : pct <= 65 ? 'q2' : pct <= 85 ? 'q3' : 'q4');

const GRID_ROWS = 12;      // 처음에는 싼 날짜 몇 개만. 나머지는 단추로 편다

/** 격자 칸에 마우스를 올렸을 때의 경유 설명 */
function cellStops(c, m) {
  if (m.nonstop) return ' · 직항';
  if (c.stops) return ` · ${stopsText(c.stops)}${c.stops.every((n) => n === 0) ? '' : directText(c.direct, c.price) ? ` (${directText(c.direct, c.price)})` : ''}`;
  // 확인 전: 네이버 날짜별 가격은 왕복이어도 가는 편 경유만 알려 준다. 직항 값과 같으면 왕복 직항이다.
  if (c.direct && c.direct === c.price) return m.tripType === 'OW' ? ' · 직항' : ' · 왕복 직항';
  const out = c.outStops == null ? '' : m.tripType === 'OW' ? (c.outStops ? `경유 ${c.outStops}번` : '직항') : (c.outStops ? `가는 편 경유 ${c.outStops}번` : '가는 편 직항');
  return [out, directText(c.direct, c.price)].filter(Boolean).map((x) => ` · ${x}`).join('');
}

/** 칸이 언제 받은 값인지 한 마디. 이번 수집에서 받고 값이 그대로면 빈 글자 */
function freshTip(c) {
  if (c.status === 'stale') return `${-daysLeft(c.capturedDate)}일 전 값 · 최근 수집에서 다시 받지 못함`;
  if (c.changed) return `지난 수집보다 ${manWon(Math.abs(c.changed))} ${c.changed > 0 ? '오름' : '내림'}`;
  return '';
}
const chgMark = (c) => (c.changed ? `<i class="chg ${c.changed > 0 ? 'up' : 'down'}">${c.changed > 0 ? '▲' : '▼'}</i>` : '');

/** 격자를 마지막으로 받은 때 — '3시간 전 수집 (12/16 14:05)'. 시각을 모르면 날짜로 */
function routeCollected(m, word = ' 수집') {
  if (m.scannedAt && (!m.routeAsOf || kstDay(m.scannedAt) >= m.routeAsOf)) return `${agoText(m.scannedAt)}${word} (${kstStamp(m.scannedAt)})`;
  return m.routeAsOf ? `${dayAgo(m.routeAsOf)}${word}` : '';
}

/** 출발일 × 며칠 격자 */
function renderMatrix(m) {
  if (!m.cells?.length) return '<p class="meta">아직 비교할 가격이 없습니다.</p>';
  const byKey = new Map(m.cells.map((c) => [`${c.departDate}|${c.stayNights}`, c]));
  const bestKey = m.best ? `${m.best.departDate}|${m.best.stayNights}` : null;
  const minOf = new Map(m.byStay.map((x) => [x.key, x.min]));
  // byDepart 는 싼 날짜부터다. 최저가가 나온 날은 늘 넣는다.
  const shown = new Set([m.best?.departDate, ...m.byDepart.map((x) => x.key)].filter(Boolean).slice(0, GRID_ROWS));

  const head = `<tr><th class="rowhead">출발</th>${m.stays.map((n) => `<th>${n}박<small>${man(minOf.get(n))}~</small></th>`).join('')}</tr>`;
  const body = m.departDates.map((dd) => {
    const cells = m.stays.map((n) => {
      const c = byKey.get(`${dd}|${n}`);
      if (!c) return '<td><span class="cell nodata" title="수집된 가격 없음">·</span></td>';
      const id = `${dd}|${n}`;
      const cls = ['cell', qClass(c.percentile), id === bestKey ? 'best' : '', c.status === 'stale' ? 'stale' : ''].filter(Boolean).join(' ');
      const tip = [`${day(dd)} 출발 ${n}박 · ${won(c.price)}${cellStops(c, m)}${c.verified ? ' · 확인한 가격' : ''}`, freshTip(c)].filter(Boolean).join(' · ');
      return `<td><button type="button" class="${cls}" data-pick="${id}" aria-pressed="false" title="${esc(tip)}">${man(c.price)}${c.verified ? '<i class="ok">✓</i>' : ''}${chgMark(c)}</button></td>`;
    }).join('');
    return `<tr${shown.has(dd) ? '' : ' class="more"'}><th class="rowhead">${day(dd)}</th>${cells}</tr>`;
  }).join('');
  const hidden = m.departDates.length - shown.size;

  return `
    <div class="hzone matrix-zone">
      <button class="hscroll left" data-h="-1" aria-label="왼쪽으로" hidden><span>‹</span></button>
      <button class="hscroll right" data-h="1" aria-label="오른쪽으로" hidden><span>›</span></button>
      <div class="matrix"><table class="grid"><thead>${head}</thead><tbody>${body}</tbody></table></div>
    </div>
    ${hidden > 0 ? `<button class="act more-btn" data-more>날짜 ${hidden}개 더 보기</button>` : ''}
    <p class="meta grid-legend">칸을 누르면 오른쪽에 자세히 나옵니다. ✓ 가 없는 칸은 카드 할인가일 수 있습니다.<br>
      <i class="ok">✓</i> 확인한 가격 · <i class="chg up">▲</i><i class="chg down">▼</i> 지난 수집보다 오름/내림 · 흐린 칸 = 지난 값 · · = 미수집</p>`;
}

/** 달마다 제일 싼 날. 막대가 짧을수록 싸다 */
function renderMonths(cal) {
  if (!cal?.days?.length) {
    return `<p class="meta">아직 받은 가격이 없습니다.</p>${state.readOnly ? '' : `<button class="act" data-calendar="${cal?.destination}">1년치 가격 받기</button>`}`;
  }
  const list = cal.byMonth.slice(0, 12);        // 열세 번째 달은 이번 달과 이름이 같아 헷갈린다
  const top = Math.max(...list.map((m) => m.min));
  const low = Math.min(...list.map((m) => m.min));
  return `<ol class="months">${list.map((m) => {
    // 누르면 그달에서 제일 싼 표가 오른쪽 상세에 열린다.
    return `<li${m.min === low ? ' class="best"' : ''}><button type="button" class="mbar" data-pick="${m.bestDate}|${m.bestStay ?? ''}" aria-pressed="false"
      title="${Number(m.month.slice(5))}월에 제일 싼 날 · 누르면 자세히">
      <span class="mo">${Number(m.month.slice(5))}월</span>
      <span class="barbox"><i style="width:${Math.round((m.min / top) * 100)}%"></i></span>
      <b>${man(m.min)}</b>
      <span class="when">${Number(m.bestDate.slice(8))}일 (${dowOf(m.bestDate)})${m.bestStay == null ? '' : ` ${m.bestStay}박`}</span>
    </button></li>`;
  }).join('')}</ol>`;
}

/** 얼마 · 언제 · 어디서 사나 */
function renderTicket(r) {
  const back = r.returnDate ? ` → ${day(r.returnDate)}` : '';
  const t = r.trip;
  const c = r.maybeCheaper;
  const other = c && naverUrl({ ...r, departDate: c.departDate, returnDate: c.stayNights == null ? null : plusDays(c.departDate, c.stayNights) });
  return `
    <p class="big${r.verified ? '' : ' unchecked'}">${r.verified ? won(r.price) : `약 ${won(r.listedPrice)}`}</p>
    <p class="when">${day(r.departDate)}${back}${r.stayNights == null ? '' : ` · <b>${r.stayNights}박</b>`} ${seasonChip(r.season)}</p>
    ${t ? `<ul class="flights">
      <li><span>가는 편</span> ${hhmm(t.out[0])} → ${hhmm(t.out[1])}</li>
      <li><span>오는 편</span> ${hhmm(t.back[0])} → ${hhmm(t.back[1])}</li>
      <li><span>현지에서</span> ${Math.round(t.ground)}시간</li>
    </ul>` : ''}
    <div class="go">
      <a class="act primary" href="${naverUrl(r)}" target="_blank" rel="noopener">네이버에서 보기 ↗</a>
      ${state.readOnly ? '' : `<button class="act" data-verify="${r.destination}">${r.verified ? '가격 다시 확인' : '가격 확인'}</button>`}
    </div>
    ${r.stops || r.direct != null ? `<p class="stops">${[stopsText(r.stops), directText(r.direct, r.price)].filter(Boolean).join(' · ')}</p>` : ''}
    <p class="meta">${r.verified ? `${agoText(r.checkedAt)} 확인 · 카드 할인 제외` : '확인 전 가격이라 카드 할인가일 수 있습니다'}</p>
    ${t && t.lowest < r.price ? `<p class="meta">네이버에 먼저 보이는 ${won(t.lowest)} 표는 현지에 머무는 시간이 짧아 뺐습니다.</p>` : ''}
    ${c ? `<p class="meta">더 쌀 수도 있는 표: <a href="${other}" target="_blank" rel="noopener">${day(c.departDate)} ${c.stayNights}박 약 ${man(c.price)} ↗</a></p>` : ''}`;
}

/** 지금 싼가 */
function renderVerdict(r, daily) {
  const rows = [
    r.expected == null ? null : [`그곳 ${r.season ?? '같은 시기'} 보통 가격`, won(r.expected), diff(r.vsExpectedPct)],
    r.pastMin == null ? null : ['이 표의 지난 최저가', won(r.pastMin), diff(r.vsPastPct)],
    r.kmPeerWon == null ? null : ['km당 가격', `${Math.round(r.wonPerKm)}원`, `비슷한 거리 ${r.kmPeerWon}원보다 ${r.kmVsPeers >= 1.5 ? `<span class="up">${r.kmVsPeers}배</span>` : diff((r.kmVsPeers - 1) * 100)}`],
    partnerRow(r),
  ].filter(Boolean);
  return `
    <p class="say"><span class="pill ${adviceCls(r)}">${r.advice}</span> ${adviceWhy(r)}</p>
    ${rows.length ? `<table class="versus"><tbody>${rows.map(([a, b, c]) => `<tr><th>${a}</th><td>${b}</td><td>${c}</td></tr>`).join('')}</tbody></table>` : ''}
    ${daily.length > 1 ? `${trendChart(daily)}<p class="axis"><span>${day(daily[0].date)}</span><span>지금</span></p>` : ''}`;
}

async function loadDetail(key) {
  const [origin, dest, tt] = key.split('|');
  const host = document.querySelector(`tr[data-detail="${CSS.escape(key)}"] .inner`);
  if (!host) return;
  const row = state.rows.find((r) => r.origin === origin && r.destination === dest && r.tripType === tt);

  try {
    const ticket = new URLSearchParams({ origin, destination: dest, tripType: tt, departDate: row?.departDate ?? '', returnDate: row?.returnDate ?? '', checkedAt: row?.checkedAt ?? '' });
    const [m, h, cal] = await Promise.all([
      api(`/api/matrix/${dest}/${tt}?origin=${origin}&${dateParams()}`),
      api(`/api/ticket?${ticket}`),
      api(`/api/calendar/${dest}/${tt}?${putStay(new URLSearchParams({ origin }))}`),
    ]);
    // 판정에 쓴 바로 그 기록에 지금 가격을 이어 붙여 보여준다.
    const past = h.history ?? [];
    const daily = row?.verified && past.length ? [...past, { date: new Date(row.checkedAt).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }), price: row.price }] : past;

    if (!row) return;
    host.innerHTML = `
      <section class="card">${renderTicket(row)}</section>
      <section class="card"><h3>살까요, 기다릴까요?</h3>${renderVerdict(row, daily)}</section>
      <section class="card"><h3>몇 월이 싼가요?</h3>${renderMonths(cal)}</section>
      <section class="card wide"><h3><span>날짜별 가격 <small class="sub">${routeCollected(m)}</small></span>${state.readOnly ? '' : `<button class="act" data-deepen="${dest}">새로 받기</button>`}</h3>${renderMatrix(m)}</section>`;
    host.querySelector('[data-more]')?.addEventListener('click', (e) => { host.querySelector('table.grid').classList.add('all'); e.currentTarget.remove(); });

    bindTrend(host, daily);
    host.querySelectorAll('.matrix-zone').forEach((z) => wireHScroll(z, z.querySelector('.matrix')));

    // 격자 칸과 월별 막대는 오른쪽 상세를 연다. 같은 칸을 다시 누르면 닫는다.
    detail = { key, m, cal, row };
    host.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openPanel(b.dataset.pick, b);
    }));
    markPicked();
    // 새로 받은 뒤 다시 그렸으면 열려 있던 상세도 새 값으로 바꾼다.
    if (panel.id && panel.key === key) openPanel(panel.id, null, { refresh: true });

    const runCollect = (btn, qs, label) => btn?.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      btn.disabled = true;
      btn.textContent = label;
      await fetch(`/api/collect?${qs}`, { method: 'POST' }).catch(() => {});
      pollCollect(() => loadDetail(key));
    });
    runCollect(host.querySelector('[data-deepen]'), collectScope({ dest, origin }), '받는 중…');
    runCollect(host.querySelector('[data-verify]'), collectScope({ dest, origin, mode: 'verify' }), '검색 중…');
    runCollect(host.querySelector('[data-calendar]'), collectScope({ dest, origin, mode: 'calendar' }), '받는 중…');
  } catch (e) {
    host.innerHTML = `<div class="meta">상세 정보를 불러오지 못했습니다: ${esc(e.message)}</div>`;
  }
}

// ---------------------------------------------------------------- 오른쪽 상세 (가격 칸 하나)

let detail = null;                        // 펼친 줄의 격자·달력 — 상세가 순위를 셀 때 쓴다
const panel = { id: null, key: null, opener: null, seq: 0 };   // id = '출발일|박수'
const panelEl = $('#panel');

/** 지금 상세에 띄운 칸에 테두리를 두른다 */
function markPicked() {
  document.querySelectorAll('[data-pick]').forEach((b) => {
    const on = b.dataset.pick === panel.id;
    b.classList.toggle('sel', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

function closePanel() {
  if (!panel.id) return;
  const back = panel.opener;
  Object.assign(panel, { id: null, key: null, opener: null, seq: panel.seq + 1 });
  panelEl.hidden = true;
  panelEl.innerHTML = '';
  markPicked();
  if (back?.isConnected) back.focus();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && panel.id && !dlg.open) closePanel(); });

/** 칸의 상태 — [짧은 말, 덧붙이는 말, 색] */
function freshState(c) {
  if (c.status === 'stale') return [`지난 값 · ${dayAgo(c.capturedDate)}`, '최근 수집에서 다시 받지 못했습니다', 'stale-tag'];
  if (c.prevPrice == null) return ['처음 받은 값', '', ''];
  return c.changed ? ['이번 수집에서 갱신됨', '', ''] : ['변동 없음', '지난 수집과 같은 값입니다', 'flat'];
}

/** 지난 수집 대비 — '30.0만 → 28.0만 · 2만원 내림' */
function prevText(c) {
  const d = c.changed;
  const tail = !d ? '<span class="flat">같음</span>' : `<span class="${d > 0 ? 'up' : 'down'}">${manWon(Math.abs(d))} ${d > 0 ? '오름' : '내림'}</span>`;
  return `${man(c.prevPrice)} → ${man(c.listedPrice)} · ${tail}`;
}

/** 상세 본문. t = 표, c = 그 표의 칸 (없으면 달력 값만 안다), d = 펼친 줄, points = 지난 일반가 (확인했으면 지금 값까지) */
function renderPanel(t, c, d, points) {
  const { m, row } = d;
  const back = t.returnDate ? ` → ${day(t.returnDate)}` : '';
  const head = `<header><div><h2 id="panelTitle">${esc(m.name)}</h2><p class="meta">${esc(row?.originName ?? m.origin)} 출발 · ${m.tripType === 'OW' ? '편도' : '왕복'}</p></div>
    <button class="x" data-pclose aria-label="닫기" title="닫기 (Esc)">✕</button></header>
    <p class="when">${day(t.departDate)}${back}${t.stayNights == null ? '' : ` · <b>${t.stayNights}박</b>`} ${seasonChip(c?.season)}</p>`;
  const go = `<div class="go">
      <a class="act primary" href="${naverUrl(t)}" target="_blank" rel="noopener">네이버에서 보기 ↗</a>
      ${state.readOnly ? '' : '<button class="act" data-pverify>이 표 가격 확인</button>'}
    </div>`;
  if (!c) {
    return `${head}<p class="big unchecked">약 ${won(t.price)}</p>
      <p class="meta">달력에 받아 둔 값입니다. 날짜별 가격에서 이 표를 찾지 못해 수집 기록은 보여드릴 수 없습니다.</p>${go}`;
  }

  // 이 목적지의 다른 칸들 사이에서 몇 번째로 싼지
  const inGrid = m.cells.some((x) => x.departDate === c.departDate && x.stayNights === c.stayNights);
  const cheaper = m.cells.filter((x) => x.price < c.price).length;
  const n = m.cells.length + (inGrid ? 0 : 1);
  const vsMed = inGrid ? c.vsMedianPct : m.median ? ((c.price - m.median) / m.median) * 100 : null;
  const stops = cellStops(c, m).replace(/^ · /, '');
  const [said, more, cls] = freshState(c);
  const fresh = c.status === 'fresh';
  const collected = [
    ['수집 시각', fresh && routeCollected(m) ? routeCollected(m, '') : `${day(c.capturedDate)} · ${dayAgo(c.capturedDate)}`],
    ['상태', `<span class="${cls}">${said}</span>${more ? `<div class="meta">${more}</div>` : ''}`],
    fresh && c.prevPrice ? [c.verified ? '지난 수집 대비<div class="meta">저장값끼리</div>' : '지난 수집 대비', prevText(c)] : null,
    c.verified && c.checkedAt ? ['확인 시각', `${agoText(c.checkedAt)} (${kstStamp(c.checkedAt)})`] : null,
  ].filter(Boolean);

  const history = points.length > 1 ? `${trendChart(points)}<p class="axis"><span>${day(points[0].date)}</span><span>${c.verified ? '지금' : day(points.at(-1).date)}</span></p>`
    : points.length ? `<p class="meta">기록 1일 — ${day(points[0].date)} ${won(points[0].price)}</p>`
      : `<p class="meta">기록 없음${m.nonstop ? ' · 직항은 지난 가격 기록이 없습니다' : ''}</p>`;

  return `${head}
    <p class="big${c.verified ? '' : ' unchecked'}">${c.verified ? `${won(c.price)} <i class="ok">✓</i>` : `약 ${won(c.price)}`}</p>
    <p class="meta">${c.verified ? '확인한 일반가 · 카드 할인 제외' : '확인 전 가격이라 카드 할인가일 수 있습니다'}</p>
    ${stops ? `<p class="stops">${stops}</p>` : ''}
    <h3>언제 받은 값인가요?</h3>
    <table class="versus"><tbody>${collected.map(([a, b]) => `<tr><th>${a}</th><td>${b}</td></tr>`).join('')}</tbody></table>
    <h3>이 목적지에서는</h3>
    <table class="versus"><tbody>
      <tr><th>날짜별 가격 ${n}개 중</th><td>${cheaper ? `${cheaper + 1}번째로 쌈` : '제일 쌈'}</td></tr>
      ${vsMed == null ? '' : `<tr><th>중간값 ${man(m.median)}보다</th><td>${diff(vsMed) || '비슷함'}</td></tr>`}
    </tbody></table>
    <h3>이 표의 지난 일반가</h3>
    ${history}
    ${go}`;
}

/**
 * 가격 칸 하나를 오른쪽 상세로 연다. 같은 칸을 다시 누르면 닫는다.
 * 펼친 줄의 격자에 없는 표(월별 막대가 고른 먼 날짜)는 그 하루·그 박수만 다시 물어 칸을 얻는다.
 */
async function openPanel(id, opener, { refresh = false } = {}) {
  if (!refresh && panel.id === id) return closePanel();
  const d = detail;
  if (!d) return;
  const seq = ++panel.seq;
  // 다시 그린 뒤에는 예전 단추가 없어졌으니, 닫을 때 돌아갈 곳을 새 단추로 바꾼다.
  Object.assign(panel, { id, key: d.key, opener: opener ?? document.querySelector(`[data-pick="${CSS.escape(id)}"]`) ?? panel.opener });
  markPicked();
  if (!refresh) {
    panelEl.innerHTML = '<header><span class="meta">불러오는 중…</span><button class="x" data-pclose aria-label="닫기">✕</button></header>';
    panelEl.hidden = false;
  }
  const [origin, dest, tt] = d.key.split('|');
  const [dep, stayText] = id.split('|');
  const stay = stayText === '' ? null : Number(stayText);
  const same = (x) => x.departDate === dep && x.stayNights === stay;
  try {
    let c = d.m.cells.find(same);
    if (!c) {
      const q = new URLSearchParams({ origin, departFrom: dep, departTo: dep });
      if (stay != null) { q.set('stayMin', stay); q.set('stayMax', stay); }
      if (state.nonstop) q.set('nonstop', '1');
      c = (await api(`/api/matrix/${dest}/${tt}?${q}`)).cells?.find(same);
    }
    const month = d.cal?.byMonth?.find((x) => x.bestDate === dep && (x.bestStay ?? null) === stay);
    const t = {
      origin, destination: dest, tripType: tt, region: d.row?.region, departDate: dep, stayNights: stay,
      returnDate: c?.returnDate ?? (stay == null ? null : plusDays(dep, stay)), price: c?.price ?? month?.min,
    };
    const ticket = new URLSearchParams({ origin, destination: dest, tripType: tt, departDate: dep, returnDate: t.returnDate ?? '', checkedAt: c?.checkedAt ?? '' });
    if (state.nonstop) ticket.set('nonstop', '1');
    const past = c ? (await api(`/api/ticket?${ticket}`)).history ?? [] : [];
    if (seq !== panel.seq) return;                       // 그새 다른 칸을 눌렀다
    // 판정에 쓰는 바로 그 기록에, 확인했으면 지금 가격을 이어 붙인다.
    const points = c?.verified && past.length ? [...past, { date: kstDay(c.checkedAt), price: c.price }] : past;
    panelEl.innerHTML = renderPanel(t, c, d, points);
    panelEl.hidden = false;
    bindTrend(panelEl, points);
    const btn = panelEl.querySelector('[data-pverify]');
    btn?.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = '검색 중…';
      const q = new URLSearchParams({ mode: 'verify', dest, origin, departFrom: dep, departTo: dep });
      if (stay != null) { q.set('stayMin', stay); q.set('stayMax', stay); }
      if (state.nonstop) q.set('nonstop', '1');
      await fetch(`/api/collect?${q}`, { method: 'POST' }).catch(() => {});
      // 다 찾으면 줄을 다시 그리고(loadDetail), 그 끝에서 이 칸의 상세도 새 값으로 다시 연다.
      pollCollect(() => { panel.id = id; panel.key = d.key; return loadDetail(d.key); });
    });
    if (!refresh) panelEl.querySelector('[data-pclose]')?.focus();
  } catch (e) {
    if (seq === panel.seq) panelEl.innerHTML = `<header><span class="meta">불러오지 못했습니다: ${esc(e.message)}</span><button class="x" data-pclose aria-label="닫기">✕</button></header>`;
  }
}
panelEl.addEventListener('click', (e) => { if (e.target.closest('[data-pclose]')) closePanel(); });

// ---------------------------------------------------------------- 수집 UI


const LIVE_MODE = { direct: '직항 가격', scan: '고른 날짜 가격', depth: '날짜별 가격', calendar: '1년치 가격', range: '날짜별 가격', verify: '실제 가격 확인', overnight: '1박 2일 확인', partner: '해외 가격 비교' };
const BASE_TITLE = document.title;
/** '42초' · '3분' */
const leftText = (iso) => {
  const s = Math.round((Date.parse(iso) - Date.now()) / 1000);
  return s <= 5 ? '곧' : s < 60 ? `${s}초 뒤` : `${Math.ceil(s / 60)}분 뒤`;
};
/** 지금 수집하는지를 [모양, 큰 글씨, 작은 글씨] 로 */
function liveState(st) {
  if (SITE) {
    const ago = st.updatedAt ? `${agoText(st.updatedAt)} 갱신` : '';
    return st.collectors > 0 ? ['on', '수집 중', `PC ${st.collectors}대 · ${ago}`] : ['off', '수집 멈춤', `마지막 ${ago}`];
  }
  const a = st.auto ?? {};
  const b = a.block;
  if (b?.blocked && !st.collecting) {
    const left = Math.max(0, b.secondsLeft ?? 0);
    return ['warn', '네이버가 잠깐 막음', `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')} 뒤 다시`];
  }
  const p = (st.collecting ? st.progress : a.progress) ?? {};
  const count = p.total ? ` ${p.done}/${p.total}` : '';
  if (st.collecting) return ['on', '수집 중', `${LIVE_MODE[p.mode] ?? '가격 받는 중'}${count}`];
  if (st.site?.share?.standby) return ['rest', '대기 중', '같은 인터넷의 다른 PC가 수집'];
  if (!a.on) return ['off', '자동 수집 꺼짐', '‘지금 수집’을 누르면 한 번 모읍니다'];
  if (a.running) return ['on', '수집 중', p.resting ? `${p.resting}초 쉬었다 계속` : `${LIVE_MODE[p.mode ?? a.nextMode] ?? '가격 받는 중'}${count}`];
  if (a.nextMode) return ['rest', '잠깐 쉬는 중', a.nextAt ? `${leftText(a.nextAt)} 이어서` : '곧 이어서'];
  return ['fresh', '모두 최신', a.nextAt ? `${leftText(a.nextAt)} 다시 확인` : ''];
}
function renderLive(st) {
  if (!st) return;
  const [cls, big, small] = liveState(st);
  const el = $('#live');
  el.hidden = false;
  el.className = `live ${cls}`;
  el.querySelector('b').textContent = big;
  el.querySelector('small').textContent = small;
  el.title = SITE ? '수집 PC가 켜져 있으면 가격이 저절로 새로 고쳐집니다' : '자동 수집은 네이버가 막지 않도록 묶음마다 쉬면서 모읍니다';
  document.title = cls === 'on' ? `● 수집 중 · ${BASE_TITLE}` : BASE_TITLE;
}

function renderCollect(status) {
  const MODE = { direct: '직항 가격 받는 중', scan: '고른 날짜 가격 받는 중', depth: '날짜별 가격 받는 중', calendar: '1년치 가격 받는 중', range: '날짜별 가격 받는 중', verify: '실제 가격 확인하는 중', overnight: '1박 2일 일정 확인하는 중', partner: '해외 판매처와 비교하는 중' };
  const bar = $('#collectBar');
  // 읽기 전용으로 띄운 서버(FDR_READONLY=1)에서는 수집을 남이 건드리지 못하게 잠근다.
  // 여러 명이 각자 "지금 수집" 을 누르면 차단만 앞당기기 때문이다.
  const ro = Boolean(status.readOnly);
  state.readOnly = ro;
  renderLive(status);
  if (SITE) return;                       // 사이트에는 수집 버튼도 진행 막대도 없다
  const ab = $('#autoBtn');
  if (ro) {
    for (const id of ['#autoBtn', '#collectBtn']) {
      const b = $(id);
      if (!b) continue;
      b.disabled = true;
      b.title = '보기 전용입니다 — 수집은 대시보드를 띄운 PC 에서만 됩니다';
    }
  }
  if (ab && !ro) {
    const on = Boolean(status.auto?.on);
    ab.textContent = on ? '자동 수집 끄기' : '자동 수집 켜기';
    ab.classList.toggle('primary', !on);
    ab.title = on ? '지금은 켜져 있습니다. 누르면 끕니다' : '지금은 꺼져 있습니다. 누르면 알아서 조금씩 모읍니다';
  }
  const btn = $('#collectBtn');
  btn.disabled = ro || Boolean(status.collecting);
  const scoped = state.departFrom || state.selected.length || stayFiltered();
  btn.textContent = status.collecting ? '수집 중…' : (scoped ? '이 조건으로 수집' : '지금 수집');
  btn.title = ro
    ? '보기 전용입니다 — 수집은 대시보드를 띄운 PC 에서만 됩니다'
    : (scoped
      ? '위에 걸어둔 권역·날짜 조건에 맞는 것만 수집합니다'
      : '오래된 노선부터 날짜 격자를 새로 받습니다');

  // 막혀 있으면 그게 제일 중요한 소식이다. 자동 수집이 꺼져 있어도 띄운다.
  const blk = status.auto?.block;
  if (blk?.blocked && !status.collecting) {
    const total = blk.totalSeconds || 1;
    const left = blk.secondsLeft;
    const done = Math.min(100, Math.round(((total - left) / total) * 100));
    const mm = String(Math.floor(left / 60)).padStart(2, '0');
    const ss = String(left % 60).padStart(2, '0');
    bar.hidden = false;
    bar.className = 'collectbar blocked';
    bar.innerHTML = `
      <div class="head">
        <span>⏳</span>
        <span>네이버가 요청을 막았습니다 — <span class="countdown">${mm}:${ss}</span> 뒤 다시 시도합니다</span>
      </div>
      <div class="track"><i style="width:${done}%"></i></div>`;
    return;
  }

  const autoOn = Boolean(status.auto?.on);
  const autoRunning = Boolean(status.auto?.running);
  // 사람이 누른 수집 > 자동 수집 진행 중 > 자동 수집 대기 중 순으로 보여준다.
  if (!status.collecting && !autoOn) { bar.hidden = true; return; }
  const isAuto = !status.collecting;

  if (isAuto && !autoRunning) { bar.hidden = true; return; }

  const p = (status.collecting ? status.progress : status.auto.progress) ?? {};
  const pct = p.total ? Math.round((p.done / p.total) * 100) : null;

  bar.hidden = false;
  bar.className = 'collectbar' + (isAuto ? ' auto' : '');
  const searching = ['verify', 'overnight'].includes(p.mode);
  const note = p.resting ? `${p.resting}초 쉬는 중` : p.etaSec ? (p.etaSec < 60 ? '1분 안에 끝남' : `약 ${Math.ceil(p.etaSec / 60)}분 남음`) : '';
  bar.innerHTML = `
    <div class="head">
      <span>${MODE[p.mode] ?? '준비 중'}${isAuto || !searching ? '' : ' — 열린 Chrome 창은 닫지 마세요'}</span>
      <span class="num">${[p.total ? `${p.done} / ${p.total}` : '', p.failed ? `실패 ${p.failed}` : '', note].filter(Boolean).join(' · ')}</span>
    </div>
    <div class="track ${pct == null ? 'indet' : ''}"><i style="width:${pct ?? 0}%"></i></div>`;
}

function toast(kind, title, msg) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = `<b>${esc(title)}</b><div class="m">${msg}</div>`;
  document.body.appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, 5200);
}

/** 수집이 끝날 때까지 상태를 폴링하고, 끝나면 표를 새로 그린다 */
function pollCollect(after) {
  const timer = setInterval(async () => {
    const s = await api('/api/status').catch(() => null);
    if (!s) return;
    renderCollect(s);
    if (s.collecting) return;
    clearInterval(timer);
    const r = s.lastResult;
    if (r?.error) {
      toast('err', '수집 실패', esc(r.error));
    } else if (r?.blocked) {
      toast('err', '네이버가 요청을 막았습니다',
        `${r.done ?? 0}건만 받고 ${r.failed}건 실패했습니다.<br>연속 호출이 많으면 일시 차단됩니다 — <b>30분쯤 뒤</b> 다시 시도하세요.`);
    } else if (r) {
      const parts = [`${r.done ?? 0}건 조회`, `<b>${(r.rows ?? 0).toLocaleString('ko-KR')}행</b> 갱신`];
      if (r.verified) parts.push(`일반가 <b>${r.verified}곳</b> 확인`);
      if (r.filled) parts.push(`보충 ${r.filled}`);
      if (r.failed) parts.push(`실패 ${r.failed}`);
      if (r.remaining) parts.push(`노선 ${r.remaining}곳 남음 — 다시 누르면 이어받습니다`);
      if (r.nextIndex) parts.push(`다음 실행이 ${r.nextIndex}번째부터 이어받습니다`);
      toast('ok', '수집 완료', parts.join(' · '));
    }
    await load({ flash: true });
    after?.();
  }, 1200);
}

// ---------------------------------------------------------------- 상태·로드

/** 사이트에 올리는 상태 (PC 화면에만) */
function siteText(s) {
  if (!s?.on) return '';
  const n = (s.devices ?? []).filter((d) => d.auto).length;
  return `<a class="nv" href="${esc(s.url)}" target="_blank" rel="noopener">사이트 ↗</a> ${s.error
    ? `<b style="color:var(--bad)">${esc(s.error)}</b> · 모은 것은 보관했다가 다시 올립니다`
    : s.at ? `${agoText(s.at)} 맞춤 · 수집 PC <b>${n}</b>대${s.share?.standby ? ' · <b>이 PC 는 대기 중</b> (같은 인터넷의 다른 PC 가 수집)' : n > 1 && s.share?.index >= 0 ? ' · 노선을 나눠 맡는 중' : ''}` : '연결하는 중'}`;
}

function renderStatus(meta, status) {
  const badge = $('#modeBadge');
  const mock = !SITE && (status.bySource ?? []).slice().sort((a, b) => b.n - a.n)[0]?.source?.startsWith('mock');
  badge.hidden = !SITE && !mock;
  if (mock) { badge.className = 'badge mock'; badge.textContent = '가짜 데이터'; }
  const rows = meta?.rows ?? [];
  const checked = rows.filter((r) => r.verified).length;
  const places = `<b>${rows.length}</b>곳 비교 중${checked < rows.length ? ` · 가격 확인 <b>${checked}</b>곳` : ''}`;
  if (SITE) {
    state.updatedAt = status.updatedAt;
    badge.hidden = true;
    lastStatus = status;
    $('#statusbar').innerHTML = [places, status.collectors === 0 ? '마지막으로 모은 가격을 보여줍니다' : ''].filter(Boolean).map((x) => `<span>${x}</span>`).join('');
    return;
  }
  const last = status.lastRun?.ended_at ?? status.lastRun?.started_at;
  $('#statusbar').innerHTML = [
    places,
    last ? `마지막 수집 <b>${agoText(last)}</b>` : '',
    siteText(status.site),
  ].filter(Boolean).map((x) => `<span>${x}</span>`).join('');
}

/** 체류 범위 슬라이더 — 손잡이 두 개와 그 사이의 색칠한 구간 */
function renderStay() {
  const [lo, hi] = state.stayBounds;
  const a = state.stayMin ?? lo;
  const b = state.stayMax ?? hi;
  for (const [id, v] of [['#stayLo', a], ['#stayHi', b]]) {
    const el = $(id);
    el.min = lo; el.max = hi; el.value = v;
    el.setAttribute('aria-valuetext', `${v}박 ${v + 1}일`);
  }
  // 두 손잡이가 오른쪽 끝에 겹치면 왼쪽 것이 위로 와야 다시 벌릴 수 있다.
  $('#stayLo').style.zIndex = a >= hi ? 3 : 1;
  const at = (v) => ((v - lo) / Math.max(1, hi - lo)) * 100;
  $('#stayFill').style.cssText = `left:${at(a)}%;right:${100 - at(b)}%`;
  $('#stayText').textContent = a === b ? `${a}박 ${a + 1}일` : a === lo && b === hi ? `${a}~${b}박 전체` : `${a}~${b}박`;
  $('#stayReset').hidden = a === lo && b === hi;
  $('#staySlider').classList.toggle('on', !(a === lo && b === hi));
}

// ---------------------------------------------------------------- 함께 모으기

const dlg = $('#dlg');
const openDialog = (title, body) => {
  dlg.innerHTML = `<header><h2 id="dlgTitle">${title}</h2><button class="x" data-close aria-label="닫기">✕</button></header>${body}`;
  if (!dlg.open) dlg.showModal();
};
dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); });

/** 사이트에서: 수집 도구를 받아 크롬에 다는 방법 */
const showHelper = () => openDialog('내 PC로 함께 모으기', `
  <p>크롬에 작은 도구를 달면, 크롬이 켜져 있는 동안 이 PC가 항공권 가격을 조금씩 모아 사이트에 보탭니다.</p>
  <a class="act primary" href="/flight-collector.zip" download>수집 도구 내려받기</a>
  <h3>설치하기</h3>
  <ol>
    <li>받은 파일에 마우스 오른쪽 단추를 눌러 <b>압축 풀기</b>를 합니다.<br>폴더는 지우지 않을 곳에 두세요.</li>
    <li>크롬 주소창에 <code>chrome://extensions</code> 를 넣고 엽니다.</li>
    <li>오른쪽 위 <b>개발자 모드</b>를 켭니다.</li>
    <li><b>압축해제된 확장 프로그램을 로드합니다</b>를 누르고 <code>flight-collector</code> 폴더를 고릅니다.</li>
    <li>크롬 오른쪽 위 퍼즐 모양에서 <b>항공권 가격 수집 도구</b>를 눌러 이름을 적으면 바로 모으기 시작합니다.</li>
  </ol>
  <h3>알아 두세요</h3>
  <ul>
    <li>네이버 항공권 가격만 읽습니다. 방문 기록은 읽지 않습니다.</li>
    <li>네이버에 로그인해 두면 더 빠르게 모읍니다. 로그인 정보는 그 PC에서 네이버에만 쓰이고 밖으로 나가지 않습니다.</li>
    <li>적어 주신 이름은 사이트 주인에게만 보입니다.</li>
    <li>언제든 도구에서 멈추거나, 크롬에서 지울 수 있습니다.</li>
  </ul>`);

/** 주인 PC 에서: 수집 도구를 단 PC 들을 허용하거나 내보낸다 */
async function showMembers(change = '') {
  const r = await fetch(`/api/members${change}`, change ? { method: 'POST' } : {}).then((x) => x.json()).catch(() => ({ error: '연결하지 못했습니다' }));
  if (r.error) return openDialog('함께 모으는 PC', `<p>${esc(r.error)}</p>`);
  const row = (m, note, buttons) => `<li><span>${esc(m.name)} <b>${esc(m.code)}</b><br><span class="meta">${note}</span></span>${buttons}</li>`;
  const btn = (m, ok, text, cls = '') => `<button class="act ${cls}" data-member="${esc(m.id)}" data-ok="${ok}"${state.readOnly ? ' disabled' : ''}>${text}</button>`;
  const at = (t) => agoText(new Date(t).toISOString());
  const waiting = r.members.filter((m) => !m.ok);
  const on = r.members.filter((m) => m.ok);
  const url = state.siteUrl;
  openDialog('함께 모으는 PC', `
    ${waiting.length ? `<h3>허용을 기다리는 PC</h3><p class="meta">상대방 화면의 번호와 같은지 보고 허용하세요.</p>
      <ul class="pcs">${waiting.map((m) => row(m, `${at(m.joined)} 신청`, btn(m, 1, '허용', 'primary') + btn(m, 0, '거절'))).join('')}</ul>` : ''}
    ${on.length ? `<h3>모으는 PC</h3><ul class="pcs">${on.map((m) => row(m, !m.seen ? '아직 시작하지 않음' : Date.now() - m.seen > 25 * 60_000 ? `쉬는 중 · 마지막 연결 ${at(m.seen)}` : m.auto ? '켜져 있음' : '멈춤', btn(m, 0, '내보내기'))).join('')}</ul>` : ''}
    ${r.members.length ? '' : '<p>아직 신청한 PC가 없습니다.</p>'}
    <h3>PC 늘리기</h3>
    <p>상대방에게 사이트 주소를 보내고 <b>수집 도구 받기</b>를 누르라고 하세요.<br><a class="nv" href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a></p>`);
}
dlg.addEventListener('click', (e) => {
  const b = e.target.closest('[data-member]');
  if (!b) return;
  b.disabled = true;
  showMembers(`?id=${encodeURIComponent(b.dataset.member)}&ok=${b.dataset.ok}`);
});

function renderHelper(status) {
  const b = $('#helperBtn');
  const site = status.site;
  b.hidden = !SITE && !site?.on;
  state.siteUrl = site?.url;
  b.textContent = SITE ? '수집 도구 받기' : site?.waiting ? `수집 신청 ${site.waiting}건` : '함께 모으기';
  b.classList.toggle('primary', Boolean(site?.waiting));
  b.onclick = SITE ? showHelper : () => showMembers();
}

let loadSeq = 0;
async function load({ flash = false } = {}) {
  // 조건을 바꾸면 표가 잠깐 흐려졌다 돌아온다. 넘어갔는지 아닌지 헷갈리지 않게.
  const seq = ++loadSeq;
  const wrap = document.querySelector('.tablewrap');
  wrap?.classList.add('busy');
  const params = new URLSearchParams({ sort: state.sort, order: state.order });
  if (state.tripType) params.set('tripType', state.tripType);
  if (state.selected.length) params.set('regions', state.selected.join(','));
  putStay(params);
  if (state.departFrom) {
    params.set('departFrom', state.departFrom);
    params.set('departTo', state.departTo || state.departFrom);
  }

  const [deals, status] = await Promise.all([
    api(`/api/deals?${params}`),
    api('/api/status'),
  ]);

  state.rows = deals.rows ?? [];
  state.meta = deals;
  $('#tripSeg').hidden = (status.config?.tripTypes?.length ?? 2) < 2;      // 왕복만 모으면 고를 것이 없다
  state.regions = deals.regions ?? state.regions;

  const stays = status.config?.stayNights;
  if (state.stayMin == null && stays?.length) {
    state.stayBounds = [Math.min(...stays), Math.max(...stays)];
    [state.stayMin, state.stayMax] = state.stayBounds;
  }
  renderStay();
  if (seq !== loadSeq) return;          // 더 최근 요청이 있으면 이 결과는 버린다
  renderDateBar(status);
  renderTabs();
  renderStatus(deals, status);
  renderHelper(status);
  renderCollect(status);
  renderHead();
  renderBody({ flash });

  wrap?.classList.remove('busy');

  // 다른 창에서 수집이 시작된 경우에도 진행률을 따라간다
  if (status.collecting && !state.wasCollecting) pollCollect();
  state.wasCollecting = Boolean(status.collecting);
}

// ---------------------------------------------------------------- 체류일수별 베스트

async function loadStayPanel() {
  const host = $('#stayPanel');
  host.hidden = !state.stayPanelOpen;
  if (!state.stayPanelOpen) return;
  host.innerHTML = '<div class="hint">불러오는 중…</div>';
  try {
    const qs = new URLSearchParams({ tripType: state.tripType || 'RT', topN: '5' });
    if (state.departFrom) {
      qs.set('departFrom', state.departFrom);
      qs.set('departTo', state.departTo || state.departFrom);
    }
    const d = await api(`/api/stay-ranking?${qs}`);
    host.innerHTML = `
      <h2>며칠 갈지 정했다면 — 같은 시기보다 많이 싼 곳</h2>
      <div class="hint">카드를 누르면 그 기간으로 목록이 바뀝니다. ✓ 는 실제로 확인한 가격입니다.</div>
      <div class="staygrid">
        ${(d.groups ?? []).map((g) => `
          <div class="staycard" data-stay="${g.stayNights}" role="button" tabindex="0">
            <h3><span>${g.stayNights}박 ${g.stayNights + 1}일</span></h3>
            <ol>${g.top.map((t) => `<li><span>${esc(t.name)}</span><span class="pz">${t.verified ? '✓ ' : '약 '}${man(t.price)}</span>${diff(t.vsExpectedPct)}</li>`).join('')}</ol>
          </div>`).join('') || '<div class="hint">데이터가 없습니다.</div>'}
      </div>`;
    host.querySelectorAll('.staycard').forEach((c) => {
      const pick = () => {
        state.stayMin = state.stayMax = Number(c.dataset.stay);
        state.openKey = null;
        load();
      };
      c.addEventListener('click', pick);
      c.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    });
  } catch (e) {
    host.innerHTML = `<div class="hint">불러오지 못했습니다: ${esc(e.message)}</div>`;
  }
}

/**
 * 자동 수집이 도는 동안에도 화면이 상태를 따라가게 한다.
 * 표 전체를 다시 받지 않고 상태만 확인하므로 가볍다.
 * 새로 받은 데이터가 생기면 표를 다시 계산할 수 있게 알려준다.
 */
let lastSeenRun = null;
let lastStatus = null;
function startStatusPoll() {
  if (SITE) setInterval(() => renderLive(lastStatus), 30_000);
  if (SITE) return onNewData(() => { if (!state.openKey) load(); });      // 상세를 보는 중이면 접을 때까지 둔다
  const tick = async () => {
    const st = await api('/api/status').catch(() => null);
    if (!st) return;
    lastStatus = st;
    renderHelper(st);
    renderCollect(st);

    const stamp = st.auto?.lastRun?.at ?? null;
    if (stamp && lastSeenRun && stamp !== lastSeenRun && !state.openKey) {
      // 상세를 펼쳐 보는 중이 아니면 조용히 표를 갱신한다.
      load();
    }
    lastSeenRun = stamp ?? lastSeenRun;
  };
  tick();
  setInterval(tick, 4000);
  // 차단 카운트다운은 1초 단위로 보여야 의미가 있다. 서버에 다시 묻지 않고
  // 마지막으로 받은 해제 시각에서 남은 초만 다시 계산해 그린다.
  setInterval(() => {
    if (!lastStatus) return;
    const b = lastStatus.auto?.block;
    if (b?.until && !lastStatus.collecting) {
      const left = Math.max(0, Math.round((new Date(b.until) - Date.now()) / 1000));
      b.secondsLeft = left;
      b.blocked = left > 0;
      renderCollect(lastStatus);
    } else renderLive(lastStatus);
  }, 1000);
}

function syncOrderSeg() {
  const up = state.order === 'asc';
  $('#orderBtn').textContent = up ? '↑' : '↓';
  $('#orderBtn').title = up ? '작은 값부터 — 누르면 뒤집습니다' : '큰 값부터 — 누르면 뒤집습니다';
}

// ---------------------------------------------------------------- 이벤트 배선

const SORT_LABELS = {
  adviceRank: '추천 순', saveWon: '아끼는 돈 큰 순', vsExpectedPct: '평소보다 싼 비율 순',
  price: '가격 싼 순', wonPerKm: 'km당 싼 순', departDate: '출발일 순', stayNights: '며칠', name: '이름',
};
const sortSel = $('#sortSel');
for (const [k, v] of Object.entries(SORT_LABELS)) sortSel.add(new Option(v, k));
sortSel.value = state.sort;
sortSel.addEventListener('change', () => {
  state.sort = sortSel.value;
  state.order = ASC_FIRST.includes(state.sort) ? 'asc' : 'desc';
  syncOrderSeg();
  load();
});

$('#tripSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  state.tripType = b.dataset.trip;
  $('#tripSeg').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  state.openKey = null;
  load();
  if (state.stayPanelOpen) loadStayPanel();
});

$('#orderBtn').addEventListener('click', () => {
  state.order = state.order === 'asc' ? 'desc' : 'asc';
  syncOrderSeg();
  load();
});

for (const [id, mine, other, pick] of [['#stayLo', 'stayMin', 'stayMax', Math.min], ['#stayHi', 'stayMax', 'stayMin', Math.max]]) {
  // 끄는 동안에는 글자만 바꾸고, 놓았을 때 표를 다시 부른다. 손잡이끼리는 서로 넘어가지 못한다.
  $(id).addEventListener('input', (e) => { state[mine] = pick(Number(e.target.value), state[other]); renderStay(); });
  $(id).addEventListener('change', () => { state.openKey = null; load(); });
}
$('#stayReset').addEventListener('click', () => { [state.stayMin, state.stayMax] = state.stayBounds; state.openKey = null; load(); });
$('#q').addEventListener('input', (e) => { state.q = e.target.value; renderBody(); });
$('#q').addEventListener('search', (e) => { state.q = e.target.value; renderBody(); });

function syncNonstop() {
  $('#nonstopBtn').setAttribute('aria-pressed', String(state.nonstop));
  $('#nonstopBtn').classList.toggle('primary', state.nonstop);
  document.body.classList.toggle('nonstop', state.nonstop);
}
$('#nonstopBtn').addEventListener('click', () => {
  state.nonstop = !state.nonstop;
  localStorage.setItem('fdr.nonstop', state.nonstop ? '1' : '0');
  state.openKey = null;
  syncNonstop();
  load({ flash: true });
});
syncNonstop();

$('#stayBtn').addEventListener('click', () => {
  state.stayPanelOpen = !state.stayPanelOpen;
  $('#stayBtn').setAttribute('aria-pressed', String(state.stayPanelOpen));
  loadStayPanel();
});
$('#autoBtn').addEventListener('click', async () => {
  const cur = await fetch('/api/status').then((r) => r.json()).catch(() => null);
  const on = Boolean(cur?.auto?.on);
  await fetch(`/api/auto?on=${on ? 0 : 1}`, { method: 'POST' }).catch(() => {});
  const st = await fetch('/api/status').then((r) => r.json()).catch(() => null);
  if (st?.auto) {
    toast('ok', st.auto.on ? '자동 수집을 켰습니다' : '자동 수집을 껐습니다',
      st.auto.on
        ? '오래된 노선부터 알아서 모읍니다.'
        : '이제 <b>지금 수집</b> 을 눌러야만 받아옵니다.');
  }
  load();
});
/**
 * 가로로 넘치는 영역에 좌우 이동 단추를 붙인다.
 * zone(위치 기준) 안에 단추 두 개와 스크롤되는 요소가 있어야 한다.
 * 단추는 zone 에 마우스를 올렸을 때만 뜨고, 끝에 닿으면 그쪽은 숨는다.
 */
function wireHScroll(zone, scroller) {
  if (!zone || !scroller || zone.dataset.hwired) return;
  zone.dataset.hwired = '1';

  // 화면에 아직 안 그려진 상태에서는 clientWidth 가 0 으로 잡힌다.
  // 그대로 쓰면 이동폭이 0 이 되어 단추가 먹통이 되므로 실제 폭을 다시 재고 최소값을 둔다.
  const visibleWidth = () => scroller.clientWidth || Math.round(scroller.getBoundingClientRect().width) || 0;
  const stepPx = () => Math.max(240, Math.round(visibleWidth() * 0.6));

  const sync = () => {
    const over = scroller.scrollWidth - visibleWidth();
    const x = scroller.scrollLeft;
    const l = zone.querySelector('.hscroll.left');
    const r = zone.querySelector('.hscroll.right');
    if (l) l.hidden = !(over > 8 && x > 4);
    if (r) r.hidden = !(over > 8 && x < over - 4);
  };

  zone.querySelectorAll('.hscroll').forEach((b) => {
    // 부드러운 스크롤을 먼저 시도하되, 그게 동작하지 않는 환경(애니메이션 프레임이
    // 아예 안 도는 경우)에서도 반드시 움직이도록 잠시 뒤 값을 직접 맞춘다.
    const step = () => {
      const max = scroller.scrollWidth - visibleWidth();
      const from = scroller.scrollLeft;
      const to = Math.max(0, Math.min(max, from + Number(b.dataset.h) * stepPx()));
      if (to === from) return;
      try {
        scroller.scrollTo({ left: to, behavior: 'smooth' });
      } catch {
        scroller.scrollLeft = to;
      }
      setTimeout(() => {
        if (Math.abs(scroller.scrollLeft - to) > 2) scroller.scrollLeft = to;
        sync();
      }, 260);
    };
    b.addEventListener('click', step);
    let hold = null;
    b.addEventListener('pointerdown', () => { hold = setInterval(step, 420); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
      b.addEventListener(ev, () => { clearInterval(hold); hold = null; });
    }
  });

  // 격자가 화면보다 길면 "전체 높이의 중앙" 은 화면 밖이다.
  // 지금 보이는 구간의 한가운데로 단추를 옮겨 둔다.
  const place = () => {
    const r = zone.getBoundingClientRect();
    const top = Math.max(0, r.top);
    const bottom = Math.min(window.innerHeight, r.bottom);
    if (bottom <= top) return;
    const y = Math.round((top + bottom) / 2 - r.top - 16);   // 원 지름 32의 절반
    for (const sp of zone.querySelectorAll('.hscroll span')) sp.style.top = `${y}px`;
  };

  const refresh = () => { sync(); place(); };

  scroller.addEventListener('scroll', sync, { passive: true });
  new ResizeObserver(refresh).observe(scroller);
  new MutationObserver(refresh).observe(scroller, { childList: true, subtree: true });
  window.addEventListener('scroll', place, { passive: true });
  window.addEventListener('resize', refresh);
  // 마우스가 영역 위에 있는 동안에는 위치를 계속 맞춘다.
  // (스크롤 이벤트가 오지 않는 환경이 있어 이벤트 하나에만 기대지 않는다)
  let hoverTimer = null;
  zone.addEventListener('mouseenter', () => {
    refresh();
    clearInterval(hoverTimer);
    hoverTimer = setInterval(refresh, 120);
  });
  zone.addEventListener('mouseleave', () => { clearInterval(hoverTimer); hoverTimer = null; });
  zone.addEventListener('mousemove', refresh);

  // 막 그려진 직후에는 폭이 아직 확정되지 않아 "넘치지 않음" 으로 잘못 판단하고
  // 단추를 숨겨 버린다. 레이아웃이 자리잡을 시간을 두고 몇 번 더 확인한다.
  refresh();
  for (const ms of [80, 300, 900]) setTimeout(refresh, ms);
}

wireHScroll($('#tablezone'), document.querySelector('.tablewrap'));

/** 화면에 걸린 날짜·체류 조건만 쿼리스트링으로 */
function dateParams() {
  const q = new URLSearchParams();
  if (state.departFrom) {
    q.set('departFrom', state.departFrom);
    q.set('departTo', state.departTo || state.departFrom);
  }
  return putStay(q).toString();
}

/** 지금 화면에 걸린 조건을 수집 요청에 그대로 실어 보낸다 */
function collectScope(extra = {}) {
  const q = new URLSearchParams(extra);
  if (state.departFrom) {
    q.set('departFrom', state.departFrom);
    q.set('departTo', state.departTo || state.departFrom);
  }
  if (state.selected.length) q.set('regions', state.selected.join(','));
  return putStay(q).toString();
}

$('#collectBtn').addEventListener('click', async () => {
  $('#collectBtn').disabled = true;
  $('#collectBtn').textContent = '수집 중…';
  const r = await fetch(`/api/collect?${collectScope()}`, { method: 'POST' }).then((x) => x.json()).catch(() => null);
  if (r?.error) { toast('err', '시작하지 못했습니다', esc(r.error)); load(); return; }
  pollCollect();
});

syncOrderSeg();
load();
startStatusPoll();
