// 매칭·판 진행 서버. 양쪽 행동을 받아 서버에서 결산하고, 각자에게 볼 수 있는 정보만 보낸다.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { buildView, Match, type ClientMsg, type PID, type ServerMsg } from '@dd/shared';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const clientDist = path.join(root, 'packages/client/dist');
const logDir = path.join(root, 'logs');
const PORT = Number(process.env.PORT ?? 3000);
const MATCH_COUNTDOWN_MS = 3000;

interface Conn {
  ws: WebSocket;
  nick: string;
  match?: Match;
  pid?: PID;
  queuedAt?: number;
}

const queue: Conn[] = [];
const conns = new Map<Match, [Conn, Conn]>();
const startsAt = new Map<Match, number>();

function send(c: Conn, m: ServerMsg) {
  if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(m));
}

function push(m: Match) {
  const pair = conns.get(m);
  if (!pair) return;
  const now = Date.now();
  if ((startsAt.get(m) ?? 0) > now) return; // 매칭 카운트다운 중
  for (const c of pair) if (c.pid !== undefined) send(c, { t: 'view', view: buildView(m, c.pid, now) });
  if (m.phase === 'result') saveLog(m);
}

const saved = new Set<string>();
function saveLog(m: Match) {
  if (saved.has(m.id)) return;
  saved.add(m.id);
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(logDir, `${m.id}.json`), JSON.stringify(m.log, null, 1));
  const summary = {
    matchId: m.id, startedAt: m.log.startedAt, endedAt: m.log.endedAt, seed: m.seed,
    pool: m.poolCards, augments: m.log.augments, decks: m.log.decks, fillerBasics: m.log.fillerBasics,
    plays: m.log.turns.map((t) => t.plays), result: m.log.result,
  };
  fs.appendFileSync(path.join(logDir, 'matches.jsonl'), JSON.stringify(summary) + '\n');
  console.log(`[log] ${m.id} 저장, 결과 ${JSON.stringify(m.log.result)}`);
}

function tryMatch() {
  while (queue.length >= 2) {
    const a = queue.shift()!;
    const b = queue.shift()!;
    const now = Date.now();
    const id = new Date(now).toISOString().replace(/[:.]/g, '-') + '-' + Math.random().toString(36).slice(2, 6);
    const m = new Match(id, (Math.random() * 2 ** 32) >>> 0, [a.nick, b.nick], now);
    a.match = m; a.pid = 0; a.queuedAt = undefined;
    b.match = m; b.pid = 1; b.queuedAt = undefined;
    conns.set(m, [a, b]);
    startsAt.set(m, now + MATCH_COUNTDOWN_MS);
    for (const c of [a, b]) send(c, { t: 'matched', nicks: [a.nick, b.nick], you: c.pid!, startsAt: now + MATCH_COUNTDOWN_MS });
    setTimeout(() => push(m), MATCH_COUNTDOWN_MS + 50);
    console.log(`[match] ${id}: ${a.nick} vs ${b.nick}`);
  }
}

function leaveMatch(c: Conn) {
  const m = c.match;
  if (m && c.pid !== undefined && m.phase !== 'result') {
    m.forfeit(c.pid, Date.now());
    push(m);
  }
  if (m) {
    const pair = conns.get(m);
    if (pair && pair.every((x) => x.match !== m || x === c)) conns.delete(m);
  }
  c.match = undefined;
  c.pid = undefined;
}

function handle(c: Conn, msg: ClientMsg) {
  const now = Date.now();
  if (msg.t === 'queue') {
    if (c.match && c.match.phase !== 'result') return;
    c.match = undefined;
    c.pid = undefined;
    c.nick = String(msg.nick || '플레이어').slice(0, 16);
    if (!queue.includes(c)) queue.push(c);
    c.queuedAt = now;
    send(c, { t: 'queued', since: now });
    tryMatch();
    return;
  }
  if (msg.t === 'cancelQueue') {
    const i = queue.indexOf(c);
    if (i >= 0) queue.splice(i, 1);
    send(c, { t: 'idle' });
    return;
  }
  if (msg.t === 'leave') {
    leaveMatch(c);
    send(c, { t: 'idle' });
    return;
  }
  const m = c.match;
  const pid = c.pid;
  if (!m || pid === undefined) return;
  if ((startsAt.get(m) ?? 0) > now) return;
  switch (msg.t) {
    case 'augment': m.chooseAugment(pid, msg.id, now); break;
    case 'deck': m.setDeck(pid, msg.cards); break;
    case 'ready': m.setReady(pid, msg.ready, now); break;
    case 'prompt': m.answerPrompt(pid, msg.use, now); break;
    case 'play': if (!m.play(pid, msg.uid)) send(c, { t: 'error', msg: '이 카드는 지금 쓸 수 없습니다.' }); break;
    case 'choose': m.choose(pid, msg.picks); break;
    case 'endTurn': m.endTurn(pid, now); break;
    case 'animDone': m.animDone(pid, now); break;
  }
  push(m);
}

// ── 정적 파일 + WebSocket ──
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
  '.ogg': 'audio/ogg', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml', '.md': 'text/plain; charset=utf-8',
};
const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
  let file = path.normalize(path.join(clientDist, url === '/' ? 'index.html' : url));
  if (!file.startsWith(clientDist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(clientDist, 'index.html');
  if (!fs.existsSync(file)) {
    res.writeHead(500).end('client not built: npm run build');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws) => {
  const c: Conn = { ws, nick: '플레이어' };
  ws.on('message', (data) => {
    try {
      handle(c, JSON.parse(String(data)) as ClientMsg);
    } catch (e) {
      console.error(e);
      send(c, { t: 'error', msg: String(e) });
    }
  });
  ws.on('close', () => {
    const i = queue.indexOf(c);
    if (i >= 0) queue.splice(i, 1);
    leaveMatch(c); // 대결 중 접속이 끊기면 패배
  });
  send(c, { t: 'idle' });
});

setInterval(() => {
  const now = Date.now();
  for (const m of conns.keys()) if (m.tick(now)) push(m);
}, 250);

server.listen(PORT, () => {
  console.log(`덱빌딩 DPS 대결 프로토타입: http://localhost:${PORT}  (브라우저 탭 두 개로 접속하세요)`);
});
