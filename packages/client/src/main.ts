import {
  AUGMENTS, RULES, cardName, getCard, poolCounts,
  type AugmentId, type CardView, type ClientMsg, type MatchView, type PID, type PublicSide, type ServerMsg, type SettleEvent,
} from '@dd/shared';

// ── 상태 ──
let ws: WebSocket | null = null;
let lobby: 'connecting' | 'idle' | 'queued' | 'matched' = 'connecting';
let queuedSince = 0;
let matched: { nicks: [string, string]; you: PID; startsAt: number } | null = null;
let view: MatchView | null = null;
let offset = 0; // 서버 시각 - 내 시각
let nick = localStorage.getItem('dd-nick') ?? '';
let draft: string[] = [];
let draftMatch = '';
let filterType = 'all';
let filterCost = 'all';
let modal: null | 'oppDeck' | 'discard' | 'exhaust' | 'myDeck' | 'drawPile' = null;
let picks: number[] = [];
let toastMsg = '';
let toastTimer = 0;
let muted = localStorage.getItem('dd-muted') === '1';
let prevSides: [PublicSide, PublicSide] | null = null;
let lastPreview = { attack: 0, block: 0 };
let previewTier = { attack: 0, block: 0, popA: false, popB: false };

interface Anim {
  key: string;
  events: SettleEvent[];
  idx: number;
  scores: [number, number];
  /** 이번 턴 받은 피해·방어 누적 (결산 공식: 받은 피해 − 방어 = 상대 점수) */
  incoming: [number, number];
  block: [number, number];
  /** 'score' 이벤트로 이번 턴 점수가 확정된 쪽 */
  committed: [boolean, boolean];
  done: boolean;
  timer: number;
}
let anim: Anim | null = null;

const app = document.getElementById('app')!;
const now = () => Date.now() + offset;

// ── 소리 (Kenney Interface / Impact Sounds) ──
const SFX: Record<string, string> = {
  click: 'click_002', play: 'drop_002', damage: 'impactPunch_heavy_000', hitSmall: 'impactPunch_medium_001', block: 'impactPlate_medium_000',
  score: 'impactBell_heavy_000', status: 'switch_002', ready: 'confirmation_001', error: 'error_004', matched: 'maximize_006', select: 'select_001',
};
function sfx(name: keyof typeof SFX) {
  if (muted) return;
  const a = new Audio(`/assets/sfx/${SFX[name]}.ogg`);
  a.volume = 0.45;
  a.play().catch(() => {});
}

// ── 통신 ──
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onmessage = (e) => onMsg(JSON.parse(e.data) as ServerMsg);
  ws.onclose = () => {
    lobby = 'connecting';
    view = null;
    render();
    setTimeout(connect, 1500);
  };
}
function send(m: ClientMsg) {
  ws?.send(JSON.stringify(m));
}

function onMsg(m: ServerMsg) {
  switch (m.t) {
    case 'idle':
      lobby = 'idle';
      view = null;
      matched = null;
      break;
    case 'queued':
      lobby = 'queued';
      queuedSince = Date.now();
      break;
    case 'matched':
      lobby = 'matched';
      matched = m;
      sfx('matched');
      break;
    case 'view': {
      const v = m.view;
      offset = v.serverNow - Date.now();
      if (view && view.phase !== 'settle' && v.phase === 'settle') prevSides = view.sides;
      if (v.phase === 'action' && view?.phase === 'action' && v.me.preview && view.me.preview) {
        const da = v.me.preview.attack - view.me.preview.attack;
        const db = v.me.preview.block - view.me.preview.block;
        previewTier = { attack: tierOf(da, previewTier.attack), block: tierOf(db, previewTier.block), popA: da !== 0, popB: db !== 0 };
      } else if (v.phase !== 'action') {
        previewTier = { attack: 0, block: 0, popA: false, popB: false };
      }
      if (v.me.preview) lastPreview = v.me.preview;
      if (draftMatch !== v.matchId) {
        draftMatch = v.matchId;
        draft = [];
      }
      if (!v.me.pending) picks = [];
      view = v;
      if (v.phase === 'settle') startAnim(v);
      break;
    }
    case 'error':
      toast(m.msg);
      sfx('error');
      break;
  }
  render();
}

function tierOf(delta: number, prev: number) {
  if (delta <= 0) return prev;
  return delta >= 20 ? 3 : delta >= 10 ? 2 : 1;
}

function toast(msg: string) {
  toastMsg = msg;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastMsg = '';
    render();
  }, 2200);
}

// ── 결산 애니메이션 ──
function startAnim(v: MatchView) {
  const s = v.settle!;
  const key = `${v.matchId}:${s.turn}`;
  if (anim?.key === key) return;
  const base = prevSides ?? v.sides;
  anim = { key, events: s.events, idx: -1, scores: [base[0].score, base[1].score], incoming: [0, 0], block: [base[0].block, base[1].block], committed: [false, false], done: false, timer: 0 };
  stepAnim();
}

function stepAnim() {
  if (!anim) return;
  anim.idx++;
  if (anim.idx >= anim.events.length) {
    anim.done = true;
    if (view) anim.scores = [view.sides[0].score, view.sides[1].score];
    send({ t: 'animDone' });
    render();
    return;
  }
  const e = anim.events[anim.idx];
  let delay = 420;
  if (e.kind === 'play') {
    sfx('play');
    delay = 520;
  } else if (e.kind === 'damage') {
    sfx((e.amount ?? 0) >= 15 ? 'damage' : 'hitSmall');
    anim.incoming[e.target!] += e.amount ?? 0;
    floatAt(e.target!, `-${e.amount}`, '#ff8a80', 'slash_02');
  } else if (e.kind === 'block') {
    sfx('block');
    anim.block[e.target!] += e.amount ?? 0;
    floatAt(e.target!, `+${e.amount}`, '#90cdf4', 'circle_05');
  } else if (e.kind === 'status' || e.kind === 'str' || e.kind === 'power' || e.kind === 'condOk') {
    sfx('status');
    floatAt(e.target ?? e.pid, e.text, '#fbd38d', 'magic_02');
  } else if (e.kind === 'hpLoss' || e.kind === 'score') {
    if ((e.amount ?? 0) > 0) {
      anim.scores[e.target!] += e.amount!;
      if (e.kind === 'score') anim.committed[e.target!] = true;
      sfx('score');
      floatAt(e.target!, `+${e.amount}점`, '#ffd54a', 'star_06');
    }
    delay = e.kind === 'score' ? 900 : 500;
    if (e.kind === 'score') anim.committed[e.target!] = true;
  }
  render();
  anim.timer = window.setTimeout(stepAnim, delay);
}

function skipAnim() {
  if (!anim || anim.done) return;
  clearTimeout(anim.timer);
  anim.idx = anim.events.length - 1;
  stepAnim();
}

function floatAt(target: PID, text: string, color: string, fx?: string) {
  requestAnimationFrame(() => {
    const el = document.querySelector(`[data-fighter="${target}"]`) as HTMLElement | null;
    if (!el) return;
    const f = document.createElement('div');
    f.className = 'floating';
    f.style.color = color;
    f.style.left = `${100 + Math.random() * 60}px`;
    f.style.top = `${40 + Math.random() * 30}px`;
    f.textContent = text;
    el.appendChild(f);
    setTimeout(() => f.remove(), 1000);
    if (fx) {
      const x = document.createElement('div');
      x.className = 'fx';
      x.style.backgroundImage = `url('/assets/fx/${fx}.png')`;
      x.style.left = '60px';
      x.style.top = '40px';
      el.appendChild(x);
      setTimeout(() => x.remove(), 500);
    }
    if (text.startsWith('-')) {
      const sp = el.querySelector('.sprite');
      sp?.classList.remove('hit');
      void (sp as HTMLElement | null)?.offsetWidth;
      sp?.classList.add('hit');
    }
  });
}

// ── 공용 그리기 ──
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const TYPE_KO: Record<string, string> = { Attack: '공격', Skill: '스킬', Power: '파워', Status: '상태 이상' };

function cardHtml(id: string, opts: { uid?: number; cost?: number | null; playable?: boolean; count?: number; extra?: string; action?: string; bonus?: number; selected?: boolean } = {}) {
  const d = getCard(id);
  const cost = opts.cost !== undefined ? opts.cost : d.cost === -2 ? null : d.cost;
  const costTxt = cost === null ? '' : cost === -1 ? 'X' : String(cost);
  const free = cost === 0 && d.cost > 0;
  const cls = ['card', d.type, opts.playable === false ? 'disabled' : '', opts.playable ? 'playable' : '', opts.selected ? 'selected' : '', opts.extra ?? ''].join(' ');
  const text = d.text + (opts.bonus ? ` (현재 +${opts.bonus})` : '');
  return `<div class="${cls}" ${opts.uid !== undefined ? `data-uid="${opts.uid}"` : ''} data-card="${esc(id)}" ${opts.action ? `data-action="${opts.action}"` : ''} title="${esc(cardName(id))}: ${esc(text)}">
    ${costTxt !== '' ? `<div class="cost ${free ? 'free' : ''}">${costTxt}</div>` : ''}
    <div class="name">${esc(cardName(id))}</div>
    <div class="type">${TYPE_KO[d.type]}${d.ethereal ? ' · 휘발성' : ''}${d.innate ? ' · 선천성' : ''}</div>
    <div class="text">${esc(text)}</div>
    ${opts.count && opts.count > 1 ? `<div class="count">×${opts.count}</div>` : ''}
  </div>`;
}

function fmtTime(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function deckRows(list: string[], action?: string) {
  const counts = poolCounts(list);
  const ids = [...counts.keys()].sort((a, b) => costKey(a) - costKey(b) || cardName(a).localeCompare(cardName(b), 'ko'));
  return ids
    .map((id) => {
      const d = getCard(id);
      return `<div class="deckRow ${d.type}" ${action ? `data-action="${action}" data-card="${esc(id)}"` : ''} title="${esc(d.text)}">
        <span><span class="c">${d.cost === -1 ? 'X' : d.cost}</span>${esc(cardName(id))}</span><span>×${counts.get(id)}</span></div>`;
    })
    .join('');
}
const costKey = (id: string) => {
  const c = getCard(id).cost;
  return c === -1 ? 9 : c;
};

const credits = `<div class="credits">에셋: cafeDraw · 0x72 · Kenney (CC0) · Galmuri (OFL) · 카드 수치: 임시 StS1 Ironclad · <a href="/CREDITS.txt" target="_blank">크레딧</a></div>`;

// ── 화면 ──
function render() {
  let html = '';
  if (!view) html = renderLobby();
  else if (view.phase === 'prep') html = renderPrep(view);
  else html = renderBattle(view);
  if (modal && view) html += renderModal(view);
  if (toastMsg) html += `<div class="toast">${esc(toastMsg)}</div>`;
  app.innerHTML = html + credits;
  const lg = document.getElementById('log');
  if (lg) lg.scrollTop = lg.scrollHeight; // 결산 기록은 항상 최신 줄이 보이게
  updateTimers();
}

function renderLobby() {
  let body = '';
  if (lobby === 'connecting') body = '<p>서버에 연결하는 중...</p>';
  else if (lobby === 'idle')
    body = `<div class="row"><input id="nick" maxlength="16" placeholder="닉네임" value="${esc(nick)}" /></div>
      <div class="row"><button class="blue" data-action="queue">대결 찾기</button></div>`;
  else if (lobby === 'queued')
    body = `<p>${esc(nick)}</p><p>상대를 찾는 중... <span data-timer="queued"></span></p>
      <div class="row"><button data-action="cancelQueue">취소</button></div>`;
  else if (lobby === 'matched' && matched)
    body = `<p style="font-size:20px">${esc(matched.nicks[0])} <span class="dim">vs</span> ${esc(matched.nicks[1])}</p>
      <p>대결 시작까지 <span data-timer="matched"></span></p>`;
  return `<div class="lobby panel"><h1>덱빌딩 DPS 대결</h1><div class="dim small">재미 검증용 프로토타입</div>${body}
    <div class="row"><button class="mini" data-action="mute">${muted ? '소리 켜기' : '소리 끄기'}</button></div></div>`;
}

function renderPrep(v: MatchView) {
  const me = v.me;
  const opp = v.opp;
  const oppNick = v.nicks[v.you === 0 ? 1 : 0];
  const counts = poolCounts(v.pool);
  if (!me.augment) {
    const grid = [...counts.keys()].sort((a, b) => costKey(a) - costKey(b)).map((id) => cardHtml(id, { count: counts.get(id) })).join('');
    const augs = (Object.keys(AUGMENTS) as AugmentId[])
      .map((id) => `<div class="augment panel light" data-action="augment" data-aug="${id}"><h3>${AUGMENTS[id].name}</h3><div>${AUGMENTS[id].text}</div></div>`)
      .join('');
    return `<div class="prep"><div class="top panel"><div>이번 판 덱풀 ${v.pool.length}장이 공개되었습니다. <b>증강 1개</b>를 고르세요. 덱 구성 3분은 선택 뒤부터 시작합니다.</div>
      <div class="dim">상대 ${esc(oppNick)}: ${opp.augmentChosen ? '증강 선택 완료' : '선택 중'}</div></div>
      <div class="augments">${augs}</div><div class="inset grid" style="flex:1">${grid}</div></div>`;
  }
  // 덱 구성
  const deck = me.ready ? me.deck : draft;
  const used = poolCounts(deck);
  const ids = [...counts.keys()]
    .filter((id) => filterType === 'all' || getCard(id).type === filterType)
    .filter((id) => filterCost === 'all' || String(Math.min(3, costKey(id) === 9 ? 3 : costKey(id))) === filterCost || (filterCost === 'X' && getCard(id).cost === -1))
    .sort((a, b) => costKey(a) - costKey(b) || cardName(a).localeCompare(cardName(b), 'ko'));
  const grid = ids
    .map((id) => {
      const left = counts.get(id)! - (used.get(id) ?? 0);
      return cardHtml(id, { count: left, playable: left > 0 && !me.ready, action: left > 0 && !me.ready ? 'addCard' : undefined });
    })
    .join('');
  const curve = [0, 1, 2, 3].map((c) => deck.filter((id) => Math.min(3, Math.max(0, costKey(id) === 9 ? 3 : costKey(id))) === c).length);
  const maxC = Math.max(1, ...curve);
  const fbtn = (kind: 'type' | 'cost', val: string, label: string) =>
    `<button class="mini ${(kind === 'type' ? filterType : filterCost) === val ? 'on' : ''}" data-action="filter" data-kind="${kind}" data-val="${val}">${label}</button>`;
  return `<div class="prep">
    <div class="top panel">
      <div>증강: <b>${AUGMENTS[me.augment].name}</b> <span class="dim small">(상대에게 비공개)</span></div>
      <div class="timer" data-timer="deck"></div>
      <div>상대 ${esc(oppNick)}: ${opp.ready ? '<b>준비 완료</b>' : '덱 구성 중'}</div>
    </div>
    <div class="main">
      <div class="poolArea panel">
        <div class="filters">유형 ${fbtn('type', 'all', '전체')}${fbtn('type', 'Attack', '공격')}${fbtn('type', 'Skill', '스킬')}${fbtn('type', 'Power', '파워')}
          &nbsp; 비용 ${fbtn('cost', 'all', '전체')}${fbtn('cost', '0', '0')}${fbtn('cost', '1', '1')}${fbtn('cost', '2', '2')}${fbtn('cost', '3', '3+')}${fbtn('cost', 'X', 'X')}
          <span class="dim small">카드를 누르면 내 덱에 추가 (덱풀 장수까지)</span></div>
        <div class="grid">${grid}</div>
      </div>
      <div class="deckArea panel">
        <div><b>내 덱 ${deck.length}</b> / 최소 ${RULES.deckMin} (최대 ${RULES.deckMax})</div>
        <div class="curve">${curve.map((n, i) => `<div style="height:${(n / maxC) * 100}%"><span>${i === 3 ? '3+' : i}</span></div>`).join('')}</div>
        <div class="dim small" style="margin-top:14px">눌러서 덱에서 빼기</div>
        <div class="deckList inset">${deckRows(deck, me.ready ? undefined : 'removeCard')}</div>
        <div style="text-align:center;margin-top:6px">
          ${me.ready ? `<p>준비 완료. 상대를 기다리는 중</p><button data-action="unready">다시 고치기</button>` : `<button class="blue" data-action="ready" ${deck.length < RULES.deckMin ? 'disabled' : ''}>준비 완료</button>`}
          <div class="dim small">시간이 끝나면 부족한 장수를 덱풀·기본 카드에서 무작위로 채웁니다.</div>
        </div>
      </div>
    </div></div>`;
}

function sideHtml(v: MatchView, pid: PID, isMe: boolean, displayScore: number) {
  // 결산 애니메이션 중에는 결산 전 상태를 보여 준다
  const s = (v.phase === 'settle' && anim && !anim.done && prevSides ? prevSides : v.sides)[pid];
  const sprite = pid === 0 ? 'knight_m' : 'knight_f';
  const st: string[] = [];
  if (s.str) st.push(`<span class="${s.str > 0 ? 'good' : 'bad'}">힘 ${s.str}</span>`);
  if (s.vuln) st.push(`<span class="bad">취약 ${s.vuln}</span>`);
  if (s.weak) st.push(`<span class="bad">약화 ${s.weak}</span>`);
  if (s.block && v.phase !== 'settle') st.push(`<span class="good">방어 ${s.block}</span>`);
  if (s.metallicize) st.push(`<span class="good">금속화 ${s.metallicize}</span>`);
  if (s.combust) st.push(`<span class="good">연소 ${s.combust}</span>`);
  if (s.demonForm) st.push(`<span class="good">악마 형상 ${s.demonForm}</span>`);
  if (s.juggernaut) st.push(`<span class="good">저거너트 ${s.juggernaut}</span>`);
  if (s.rupture) st.push(`<span class="good">파열 ${s.rupture}</span>`);
  if (s.barricade) st.push(`<span class="good">바리케이드</span>`);
  let forecast = '';
  if (v.phase === 'action' && v.me.preview) {
    const p = v.me.preview;
    if (isMe && p.block > 0) forecast = `<span class="blk tier${previewTier.block} ${previewTier.popB ? 'pop' : ''}">🛡 ${p.block}</span>`;
    if (!isMe && p.attack > 0) forecast = `<span class="atk tier${previewTier.attack} ${previewTier.popA ? 'pop' : ''}">⚔ ${p.attack}</span>`;
  }
  const frame = Math.floor(Date.now() / 160) % 4;
  return `<div class="fighter ${isMe ? 'left' : 'right'} ${!isMe && v.phase === 'action' ? 'dropzone-target' : ''}" data-fighter="${pid}" ${!isMe ? 'data-action="oppDeck"' : ''}>
    <div class="forecast">${forecast}</div>
    <div class="scoreBox">${displayScore}<small>점수</small></div>
    ${settleLine(v, pid)}
    <div class="statuses">${st.join('')}</div>
    <div class="sprite" style="background-image:url('/assets/chars/${sprite}_idle_anim_f${frame}.png')"></div>
    <div class="name">${esc(v.nicks[pid])}${isMe ? ' (나)' : ''}${v.priority === pid && v.phase !== 'prep' ? ' · <span title="같은 순번이면 먼저 계산">우선권</span>' : ''}</div>
    ${!isMe ? `<div class="dim small">${v.opp.deck ? '눌러서 상대 덱 보기' : '상대 덱 숨김 (덱 숨기기)'}${v.phase === 'action' ? (v.opp.turnDone ? ' · <b>행동 완료</b>' : ' · 행동 중') : ''}</div>` : ''}
    ${isMe && v.phase === 'action' && v.me.preview?.conditional.length ? `<div class="conditional">${v.me.preview.conditional.map(esc).join('<br>')}</div>` : ''}
  </div>`;
}

/** 결산 중: 이번 턴 점수가 쌓이는 과정 (상대가 받은 피해 − 상대 방어) */
function settleLine(v: MatchView, pid: PID) {
  if (v.phase !== 'settle' || !anim) return '';
  const o = (pid === 0 ? 1 : 0) as PID;
  const gain = Math.max(0, anim.incoming[o] - anim.block[o]);
  const pending = anim.committed[pid] ? '' : `<div class="turnGain">+${gain} <span>이번 턴</span></div>`;
  return `${pending}<div class="tally">받은 피해 ${anim.incoming[pid]} · 방어 ${anim.block[pid]}</div>`;
}

function renderBattle(v: MatchView) {
  const me = v.you;
  const opp = (me === 0 ? 1 : 0) as PID;
  const scores: [number, number] = anim && v.phase === 'settle' ? anim.scores : [v.sides[0].score, v.sides[1].score];
  const turnLabel = v.turn > RULES.turns ? `듀스 ${v.turn - RULES.turns}턴` : `${v.turn} / ${RULES.turns}턴`;
  let html = `<div class="battle">
    <div class="topbar"><div>${turnLabel}</div>
      <div>${v.phase === 'action' ? `남은 시간 <span class="timer" data-timer="action"></span>` : v.phase === 'settle' ? '결산 중' : v.phase === 'augmentPrompt' ? '증강 사용 여부 선택 중' : ''}</div>
      <div><button class="mini" data-action="myDeck">내 덱</button> <button class="mini" data-action="mute">${muted ? '소리 켜기' : '소리 끄기'}</button></div></div>
    <div class="arena" id="arena">
      ${sideHtml(v, me, true, scores[me])}
      ${v.phase === 'action' && v.me.played.length ? `<div class="played dim">이번 턴 사용: ${v.me.played.map((id) => esc(cardName(id))).join(', ')}</div>` : ''}
      ${sideHtml(v, opp, false, scores[opp])}
      ${v.phase === 'settle' && anim ? renderLog(v) : ''}
    </div>
    <div class="bottom">
      <div class="pileBox"><div class="energy">${v.phase === 'action' ? v.me.energy : '-'}</div>
        <div class="pile" data-action="drawPile">뽑을 더미 ${v.me.drawCount}</div></div>
      <div class="hand" id="hand">${v.me.hand.map((c) => cardHtml(c.id, { uid: c.uid, cost: c.cost, playable: c.playable, bonus: c.bonus })).join('')}</div>
      <div class="pileBox">
        <button class="blue" data-action="endTurn" ${v.phase !== 'action' || v.me.turnDone || !!v.me.pending ? 'disabled' : ''}>${v.me.turnDone && v.phase === 'action' ? '상대 대기' : '턴 종료'}</button>
        <div class="pile" data-action="discard">버린 더미 ${v.me.discard.length}</div>
        <div class="pile small" data-action="exhaust">소멸 ${v.me.exhaust.length}</div>
      </div>
    </div></div>`;
  if (v.phase === 'augmentPrompt') {
    if (!v.me.promptAnswered) {
      html += `<div class="overlay"><div class="panel light modal" style="text-align:center;min-width:420px">
        <h3>${turnLabel} 시작 전: 증강을 사용하시겠습니까?</h3>
        ${v.me.canStealPriority ? `<p>우선권 강탈: 이번 턴 우선권을 가져옵니다 (1회).<br><span class="small">지금 우선권: ${esc(v.nicks[v.priority])}</span></p>
          <button class="blue" data-action="prompt" data-use="1">예 (y)</button> <button data-action="prompt" data-use="0">아니요 (n)</button>`
          : `<p>지금 사용할 수 있는 증강이 없습니다.</p><button data-action="prompt" data-use="0">아니요 (n)</button>`}
      </div></div>`;
    } else {
      html += `<div class="overlay"><div class="panel">상대의 증강 사용 선택을 기다리는 중</div></div>`;
    }
  }
  if (v.phase === 'action' && v.me.pending) {
    const req = v.me.pending;
    html += `<div class="overlay"><div class="panel light modal"><h3 style="text-align:center">${esc(req.prompt)} (${req.min === req.max ? req.min : `${req.min}~${req.max}`}장)</h3>
      <div class="cards">${v.me.pendingCards.map((c) => cardHtml(c.id, { uid: c.uid, action: 'pick', selected: picks.includes(c.uid) })).join('')}</div>
      <div style="text-align:center"><button class="blue" data-action="confirmPick" ${picks.length < Math.min(req.min, req.options.length) ? 'disabled' : ''}>확인</button></div></div></div>`;
  }
  if (v.phase === 'settle' && anim?.done) {
    html += `<div class="overlay" style="background:#0005;align-items:flex-start;padding-top:80px"><div class="panel">상대 화면의 결산이 끝나기를 기다리는 중</div></div>`;
  }
  if (v.phase === 'result' && v.result) html += renderResult(v);
  return html;
}

function renderLog(v: MatchView) {
  const a = anim!;
  const rows = a.events
    .slice(0, a.idx + 1)
    .map((e, i) => {
      const who = esc(v.nicks[e.pid]);
      const txt = e.kind === 'play' ? `<b>${e.order! + 1}번째</b> ${who}: ${esc(cardName(e.src))} 사용` : e.kind === 'score' ? `${esc(v.nicks[e.target!])} 점수: ${esc(e.text)}` : `${who} ${e.src !== 'score' ? `[${esc(cardName(e.src))}]` : ''} ${esc(e.text)}`;
      return `<div class="p${e.pid === v.you ? 0 : 1} ${i === a.idx ? 'cur' : ''}">${txt}</div>`;
    })
    .join('');
  return `<div class="log panel" id="log"><div style="text-align:center"><b>${v.settle!.turn}턴 결산</b> · 우선권 ${esc(v.nicks[v.settle!.priority])} <button class="mini" data-action="skip">건너뛰기</button></div>${rows}</div>`;
}

function renderResult(v: MatchView) {
  const r = v.result!;
  const me = v.you;
  const title = r.winner === null ? '무승부' : r.winner === me ? '승리' : '패배';
  const reason = r.reason === 'disconnect' ? '(상대 접속 끊김)' : r.reason === 'draw' ? '(듀스 2턴 후에도 동점)' : '';
  const opp = (me === 0 ? 1 : 0) as PID;
  return `<div class="overlay"><div class="panel light modal result" style="min-width:640px">
    <h2>${title}</h2><p style="text-align:center">${esc(v.nicks[me])} ${v.sides[me].score} : ${v.sides[opp].score} ${esc(v.nicks[opp])} ${reason}</p>
    <p style="text-align:center" class="small">상대 증강: ${v.opp.augment ? AUGMENTS[v.opp.augment].name : '-'}</p>
    <div class="decks"><div><b>내 덱</b>${deckRows(r.decks[me])}</div><div><b>상대 덱</b>${deckRows(r.decks[opp])}</div></div>
    <div style="text-align:center;margin-top:10px"><button class="blue" data-action="toLobby">로비로</button></div></div></div>`;
}

function renderModal(v: MatchView) {
  let title = '';
  let body = '';
  if (modal === 'oppDeck') {
    title = '상대 개인 덱';
    body = v.opp.deck ? deckRows(v.opp.deck) : '<p>상대가 덱 숨기기 증강을 써서 1~2턴 동안 볼 수 없습니다.</p>';
  } else if (modal === 'myDeck') {
    title = '내 덱';
    body = deckRows([...v.me.deck, ...v.me.fillerBasics]);
  } else {
    const list: CardView[] = modal === 'discard' ? v.me.discard : modal === 'drawPile' ? v.me.drawPile : v.me.exhaust;
    title = modal === 'discard' ? '버린 더미' : modal === 'drawPile' ? '뽑을 더미 (이름순, 뽑는 순서 아님)' : '소멸 더미';
    body = `<div class="cards">${list.map((c) => cardHtml(c.id, { bonus: c.bonus })).join('') || '<p>비어 있음</p>'}</div>`;
  }
  return `<div class="overlay" data-action="closeModal"><div class="panel light modal" style="min-width:360px"><h3>${title}</h3>${body}
    <div style="text-align:center"><button data-action="closeModal">닫기</button></div></div></div>`;
}

function updateTimers() {
  for (const el of document.querySelectorAll<HTMLElement>('[data-timer]')) {
    const k = el.dataset.timer;
    let ms = 0;
    if (k === 'queued') ms = Date.now() - queuedSince;
    else if (k === 'matched' && matched) ms = matched.startsAt - now();
    else if (k === 'deck' && view?.me.deckDeadline) ms = view.me.deckDeadline - now();
    else if (k === 'action' && view) ms = view.actionDeadline - now();
    el.textContent = fmtTime(ms);
    el.classList.toggle('warn', k !== 'queued' && ms < 20_000);
  }
}
setInterval(() => {
  updateTimers();
  // 캐릭터 idle 애니메이션
  const frame = Math.floor(Date.now() / 160) % 4;
  for (const sp of document.querySelectorAll<HTMLElement>('.sprite')) {
    sp.style.backgroundImage = sp.style.backgroundImage.replace(/_f\d\.png/, `_f${frame}.png`);
  }
}, 160);

// ── 입력 ──
document.addEventListener('click', (e) => {
  const t = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
  if (!t) return;
  const a = t.dataset.action!;
  if (a === 'closeModal' && t.classList.contains('overlay') && e.target !== t) return;
  switch (a) {
    case 'queue': {
      const inp = document.getElementById('nick') as HTMLInputElement | null;
      nick = (inp?.value.trim() || `플레이어${Math.floor(Math.random() * 1000)}`).slice(0, 16);
      localStorage.setItem('dd-nick', nick);
      send({ t: 'queue', nick });
      sfx('click');
      break;
    }
    case 'cancelQueue':
      send({ t: 'cancelQueue' });
      break;
    case 'augment':
      send({ t: 'augment', id: t.dataset.aug as AugmentId });
      sfx('select');
      break;
    case 'addCard':
      draft.push(t.dataset.card!);
      send({ t: 'deck', cards: draft });
      sfx('click');
      render();
      break;
    case 'removeCard': {
      const i = draft.lastIndexOf(t.dataset.card!);
      if (i >= 0) draft.splice(i, 1);
      send({ t: 'deck', cards: draft });
      render();
      break;
    }
    case 'filter':
      if (t.dataset.kind === 'type') filterType = t.dataset.val!;
      else filterCost = t.dataset.val!;
      render();
      break;
    case 'ready':
      send({ t: 'deck', cards: draft });
      send({ t: 'ready', ready: true });
      sfx('ready');
      break;
    case 'unready':
      if (view) draft = [...view.me.deck];
      send({ t: 'ready', ready: false });
      break;
    case 'prompt':
      send({ t: 'prompt', use: t.dataset.use === '1' });
      sfx('click');
      break;
    case 'endTurn':
      send({ t: 'endTurn' });
      sfx('ready');
      break;
    case 'pick': {
      const uid = Number(t.dataset.uid);
      const max = view?.me.pending?.max ?? 1;
      if (picks.includes(uid)) picks = picks.filter((u) => u !== uid);
      else picks = max === 1 ? [uid] : [...picks, uid].slice(0, max);
      render();
      break;
    }
    case 'confirmPick':
      send({ t: 'choose', picks });
      picks = [];
      break;
    case 'skip':
      skipAnim();
      break;
    case 'oppDeck':
    case 'discard':
    case 'exhaust':
    case 'drawPile':
    case 'myDeck':
      modal = a;
      render();
      break;
    case 'closeModal':
      modal = null;
      render();
      break;
    case 'toLobby':
      send({ t: 'leave' });
      anim = null;
      prevSides = null;
      break;
    case 'mute':
      muted = !muted;
      localStorage.setItem('dd-muted', muted ? '1' : '0');
      render();
      break;
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && document.activeElement?.id === 'nick') (document.querySelector('[data-action="queue"]') as HTMLElement)?.click();
  if (view?.phase === 'augmentPrompt' && !view.me.promptAnswered) {
    if (e.key === 'y' && view.me.canStealPriority) send({ t: 'prompt', use: true });
    if (e.key === 'n') send({ t: 'prompt', use: false });
  }
  if (e.key === 'e' && view?.phase === 'action' && !view.me.turnDone && !view.me.pending) send({ t: 'endTurn' });
});

// 카드를 상대 쪽(위)으로 끌어서 사용. 두 번 클릭해도 사용된다.
let drag: { uid: number; ghost: HTMLElement; src: HTMLElement; startY: number } | null = null;
document.addEventListener('pointerdown', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('#hand .card.playable');
  if (!el || view?.phase !== 'action') return;
  const ghost = el.cloneNode(true) as HTMLElement;
  ghost.classList.add('drag-ghost');
  document.body.appendChild(ghost);
  const r = el.getBoundingClientRect();
  ghost.style.left = `${e.clientX - r.width / 2}px`;
  ghost.style.top = `${e.clientY - r.height / 2}px`;
  el.classList.add('dragging');
  drag = { uid: Number(el.dataset.uid), ghost, src: el, startY: e.clientY };
  document.getElementById('arena')?.classList.add('dropzone');
});
document.addEventListener('pointermove', (e) => {
  if (!drag) return;
  drag.ghost.style.left = `${e.clientX - 60}px`;
  drag.ghost.style.top = `${e.clientY - 77}px`;
});
document.addEventListener('pointerup', (e) => {
  if (!drag) return;
  const handTop = document.getElementById('hand')?.getBoundingClientRect().top ?? 0;
  const played = e.clientY < handTop - 30 && drag.startY - e.clientY > 60;
  drag.ghost.remove();
  drag.src.classList.remove('dragging');
  document.getElementById('arena')?.classList.remove('dropzone');
  if (played) send({ t: 'play', uid: drag.uid });
  drag = null;
});
document.addEventListener('dblclick', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('#hand .card.playable');
  if (el && view?.phase === 'action') send({ t: 'play', uid: Number(el.dataset.uid) });
});

render();
connect();
