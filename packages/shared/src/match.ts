// 한 판의 진행 상태. 시간은 밖(서버)에서 now로 넣어 주므로 테스트에서 그대로 돌릴 수 있다.
import { BASIC_CARDS, cardName, getCard } from './cards.ts';
import { applyTurnStart, cloneCombat, EMPTY_PLAN, newCombat, settle, type SettleResult } from './combat.ts';
import { generatePool, poolCounts, type PoolResult } from './pool.ts';
import { hashSeed, Rng } from './rng.ts';
import { cloneFlow, newFlow, simulateTurn, type TurnSim } from './turn.ts';
import type { ActionInput, Combat, PID, PlayerFlow, SettleEvent } from './types.ts';
import { other } from './types.ts';

export const RULES = {
  poolSize: 36,
  deckMin: 16,
  deckMax: 36,
  deckBuildMs: 180_000,
  actionMs: 120_000,
  turns: 5,
  deuceTurns: 2,
  settleAnimMaxMs: 30_000,
  /** 시간 초과 충원 때 기본 카드 후보 장수 (StS 시작 덱 수) */
  basicLimits: { Strike: 5, Defend: 4, Bash: 1 } as Record<string, number>,
};

export type AugmentId = 'hideDeck' | 'stealPriority';
export const AUGMENTS: Record<AugmentId, { name: string; text: string }> = {
  hideDeck: { name: '덱 숨기기', text: '1~2턴 동안 내 개인 덱 목록을 상대에게 숨긴다. 3턴부터 공개.' },
  stealPriority: { name: '우선권 강탈', text: '한 번, 턴 시작 전에 사용해 그 턴의 우선권을 가져온다. 양쪽이 같은 턴에 쓰면 원래 우선권 보유자가 유지.' },
};

export type Phase = 'prep' | 'augmentPrompt' | 'action' | 'settle' | 'result';

export interface PlayerState {
  nick: string;
  augment: AugmentId | null;
  augmentUsed: boolean;
  deckDeadline: number | null;
  deck: string[]; // 덱풀에서 고른 카드
  fillerBasics: string[]; // 시간 초과 충원으로 들어간 기본 카드 (장수에 안 셈)
  autoFilled: string[];
  ready: boolean;
  promptAnswer: boolean | null;
  inputs: ActionInput[];
  turnDone: boolean;
  animDone: boolean;
}

export interface TurnLog {
  turn: number;
  priority: PID;
  augmentUse: [boolean, boolean];
  plays: [string[], string[]];
  cancelled: [number[], number[]];
  events: SettleEvent[];
  scoreAfter: [number, number];
  actionMs: [number | null, number | null];
}

export interface MatchLog {
  matchId: string;
  seed: number;
  startedAt: number;
  endedAt?: number;
  players: [string, string];
  pool: PoolResult;
  augments: [AugmentId | null, AugmentId | null];
  decks: [string[], string[]];
  fillerBasics: [string[], string[]];
  autoFilled: [string[], string[]];
  deckBuildMs: [number | null, number | null];
  coinPriority: PID | null;
  turns: TurnLog[];
  result?: { winner: PID | null; reason: 'score' | 'draw' | 'disconnect'; score: [number, number] };
}

export class Match {
  readonly id: string;
  readonly seed: number;
  phase: Phase = 'prep';
  players: [PlayerState, PlayerState];
  pool: PoolResult;
  combat: Combat = newCombat();
  /** 이번 턴 시작 시점 전투 상태 (Demon Form 적용 후) */
  turnCombat: Combat = newCombat();
  flows: [PlayerFlow, PlayerFlow] | null = null;
  sims: [TurnSim, TurnSim] | null = null;
  turn = 0;
  maxTurns = RULES.turns;
  basePriority: PID = 0;
  priority: PID = 0;
  actionDeadline = 0;
  settleDeadline = 0;
  lastSettle: (SettleResult & { turn: number; priority: PID; cancelled: [number[], number[]] }) | null = null;
  turnStartEvents: SettleEvent[] = [];
  winner: PID | null = null;
  endReason: 'score' | 'draw' | 'disconnect' | null = null;
  log: MatchLog;
  private deckStart: [number | null, number | null] = [null, null];
  private actionStart = 0;
  private actionEnd: [number | null, number | null] = [null, null];

  constructor(id: string, seed: number, nicks: [string, string], now: number) {
    this.id = id;
    this.seed = seed;
    this.pool = generatePool(hashSeed(seed, 'pool'));
    const mk = (nick: string): PlayerState => ({
      nick, augment: null, augmentUsed: false, deckDeadline: null, deck: [], fillerBasics: [], autoFilled: [],
      ready: false, promptAnswer: null, inputs: [], turnDone: false, animDone: false,
    });
    this.players = [mk(nicks[0]), mk(nicks[1])];
    this.log = {
      matchId: id, seed, startedAt: now, players: nicks, pool: this.pool, augments: [null, null], decks: [[], []],
      fillerBasics: [[], []], autoFilled: [[], []], deckBuildMs: [null, null], coinPriority: null, turns: [],
    };
  }

  get poolCards(): string[] {
    return this.pool.picks.map((p) => p.card);
  }

  // ── 준비 단계 ──
  chooseAugment(pid: PID, a: AugmentId, now: number) {
    const p = this.players[pid];
    if (this.phase !== 'prep' || p.augment) return;
    if (!(a in AUGMENTS)) return;
    p.augment = a;
    p.deckDeadline = now + RULES.deckBuildMs; // 3분은 증강 선택 뒤부터
    this.deckStart[pid] = now;
  }

  setDeck(pid: PID, deck: string[]) {
    const p = this.players[pid];
    if (this.phase !== 'prep' || !p.augment || p.ready) return;
    const avail = poolCounts(this.poolCards);
    const used = new Map<string, number>();
    const ok: string[] = [];
    for (const c of deck.slice(0, RULES.deckMax)) {
      const n = (used.get(c) ?? 0) + 1;
      if (n > (avail.get(c) ?? 0)) continue;
      used.set(c, n);
      ok.push(c);
    }
    p.deck = ok;
  }

  setReady(pid: PID, ready: boolean, now: number) {
    const p = this.players[pid];
    if (this.phase !== 'prep' || !p.augment) return;
    if (ready && p.deck.length < RULES.deckMin) return;
    p.ready = ready;
    if (ready) this.log.deckBuildMs[pid] = now - (this.deckStart[pid] ?? now);
    this.maybeStartBattle(now);
  }

  /** 시간 초과: 덱풀 남은 카드 + 기본 카드에서 무작위로, 덱풀 카드가 16장이 될 때까지 추가 */
  private autoFill(pid: PID) {
    const p = this.players[pid];
    const rng = new Rng(hashSeed(this.seed, 'fill', pid));
    const avail = poolCounts(this.poolCards);
    for (const c of p.deck) avail.set(c, (avail.get(c) ?? 0) - 1);
    const basics = { ...RULES.basicLimits };
    while (p.deck.length < RULES.deckMin) {
      const cands: string[] = [];
      for (const [c, n] of avail) for (let i = 0; i < n; i++) cands.push(c);
      for (const b of BASIC_CARDS) for (let i = 0; i < (basics[b] ?? 0); i++) cands.push(b);
      if (cands.length === 0) break;
      const c = rng.pick(cands);
      if (BASIC_CARDS.includes(c)) {
        basics[c]--;
        p.fillerBasics.push(c);
      } else {
        avail.set(c, avail.get(c)! - 1);
        p.deck.push(c);
        p.autoFilled.push(c);
      }
    }
    p.ready = true;
  }

  private maybeStartBattle(now: number) {
    if (!this.players.every((p) => p.ready)) return;
    const rng = new Rng(hashSeed(this.seed, 'battle'));
    this.basePriority = rng.int(2) as PID; // 동전 던지기
    this.log.coinPriority = this.basePriority;
    this.flows = [0, 1].map((pid) => {
      const p = this.players[pid];
      this.log.decks[pid] = [...p.deck];
      this.log.fillerBasics[pid] = [...p.fillerBasics];
      this.log.autoFilled[pid] = [...p.autoFilled];
      this.log.augments[pid] = p.augment;
      return newFlow([...p.deck, ...p.fillerBasics], new Rng(hashSeed(this.seed, 'deck', pid)));
    }) as [PlayerFlow, PlayerFlow];
    this.startTurn(now);
  }

  // ── 턴 진행 ──
  private startTurn(_now: number) {
    this.turn++;
    this.phase = 'augmentPrompt';
    for (const p of this.players) {
      p.promptAnswer = null;
      p.inputs = [];
      p.turnDone = false;
      p.animDone = false;
    }
    this.turnStartEvents = [];
    this.turnCombat = cloneCombat(this.combat);
    applyTurnStart(this.turnCombat, this.turnStartEvents);
    this.priority = this.basePriority;
  }

  answerPrompt(pid: PID, use: boolean, now: number) {
    if (this.phase !== 'augmentPrompt') return;
    const p = this.players[pid];
    if (p.promptAnswer !== null) return;
    p.promptAnswer = use && this.canStealPriority(pid);
    if (this.players.every((q) => q.promptAnswer !== null)) this.beginAction(now);
  }

  canStealPriority(pid: PID): boolean {
    const p = this.players[pid];
    return p.augment === 'stealPriority' && !p.augmentUsed;
  }

  private beginAction(now: number) {
    const uses = this.players.map((p) => p.promptAnswer === true);
    uses.forEach((u, pid) => u && (this.players[pid].augmentUsed = true));
    if (uses[0] !== uses[1]) this.priority = (uses[0] ? 0 : 1) as PID;
    else this.priority = this.basePriority; // 둘 다 쓰면 원래 보유자 유지
    this.phase = 'action';
    this.actionStart = now;
    this.actionEnd = [null, null];
    this.actionDeadline = now + RULES.actionMs;
    this.sims = [this.simLive(0), this.simLive(1)];
  }

  private turnSeed(pid: PID) {
    return hashSeed(this.seed, 'turn', this.turn, pid);
  }

  private simLive(pid: PID): TurnSim {
    return simulateTurn(this.flows![pid], this.players[pid].inputs, { pid, seed: this.turnSeed(pid), combat: this.turnCombat });
  }

  /** 카드 사용. 성공하면 true */
  play(pid: PID, uid: number): boolean {
    if (this.phase !== 'action') return false;
    const p = this.players[pid];
    const sim = this.sims![pid];
    if (p.turnDone || sim.pending) return false;
    p.inputs.push({ uid, choices: [] });
    const next = this.simLive(pid);
    if (next.skipped.includes(uid) && next.plan.actions.length === sim.plan.actions.length) {
      p.inputs.pop();
      return false;
    }
    this.sims![pid] = next;
    return true;
  }

  choose(pid: PID, picks: number[]): boolean {
    if (this.phase !== 'action') return false;
    const sim = this.sims![pid];
    if (!sim.pending) return false;
    const { req, inputIndex } = sim.pending;
    const valid = picks.filter((u) => req.options.includes(u)).slice(0, req.max);
    if (valid.length < Math.min(req.min, req.options.length)) return false;
    this.players[pid].inputs[inputIndex].choices.push(valid);
    this.sims![pid] = this.simLive(pid);
    return true;
  }

  endTurn(pid: PID, now: number) {
    if (this.phase !== 'action') return;
    const p = this.players[pid];
    if (p.turnDone) return;
    if (this.sims![pid].pending) {
      // 선택 중에 턴을 끝내면 그 카드는 쓰지 않은 것으로 한다
      p.inputs.splice(this.sims![pid].pending!.inputIndex);
      this.sims![pid] = this.simLive(pid);
    }
    p.turnDone = true;
    this.actionEnd[pid] = now - this.actionStart;
    if (this.players.every((q) => q.turnDone)) this.resolveTurn(now);
  }

  /** 결산. 조건부 보상이 무효가 되면 뒤에서부터 행동을 취소하고 다시 계산한다(연쇄 재판정). */
  private resolveTurn(now: number) {
    const suppress = [new Set<string>(), new Set<string>()];
    const cancel = [new Set<number>(), new Set<number>()];
    let sims!: [TurnSim, TurnSim];
    let res!: SettleResult;
    for (let guard = 0; guard < 20; guard++) {
      sims = [0, 1].map((pid) =>
        simulateTurn(this.flows![pid], this.players[pid].inputs, {
          pid: pid as PID, seed: this.turnSeed(pid as PID), combat: this.turnCombat,
          suppress: suppress[pid], forceCancel: cancel[pid], finish: true,
        }),
      ) as [TurnSim, TurnSim];
      res = settle(this.turnCombat, [sims[0].plan, sims[1].plan], this.priority);
      if (res.invalid.length === 0) break;
      for (const inv of res.invalid) {
        const sim = sims[inv.pid];
        suppress[inv.pid].add(inv.rewardId);
        const reward = sim.plan.actions.flatMap((a) => a.rewards).find((r) => r.id === inv.rewardId);
        if (!reward) continue;
        if (reward.energy > 0) {
          let left = sim.energy - reward.energy;
          for (let j = sim.plan.actions.length - 1; j >= 0 && left < 0; j--) {
            const a = sim.plan.actions[j];
            if (cancel[inv.pid].has(a.uid)) continue;
            cancel[inv.pid].add(a.uid);
            left += a.cost - a.energyGained;
          }
        }
        for (const a of sim.plan.actions) if (reward.drawn.includes(a.uid)) cancel[inv.pid].add(a.uid);
      }
    }
    const cancelled: [number[], number[]] = [
      [...new Set([...cancel[0], ...sims[0].skipped])],
      [...new Set([...cancel[1], ...sims[1].skipped])],
    ];
    for (const pid of [0, 1] as PID[]) {
      for (const uid of cancelled[pid]) {
        const defId = this.flows![pid].cards[uid]?.defId ?? sims[pid].flow.cards[uid]?.defId ?? '?';
        res.events.unshift({ pid, src: defId, kind: 'cancel', text: `${cardName(defId)} 사용 취소 (조건부 보상 무효)` });
      }
    }
    this.flows = [sims[0].flow, sims[1].flow];
    for (const pid of [0, 1] as PID[]) {
      if (res.tookDamage[pid]) this.flows[pid].hpLossCount++;
      if (this.turnCombat.sides[pid].combust > 0) this.flows[pid].hpLossCount++;
    }
    this.combat = res.combat;
    this.lastSettle = { ...res, turn: this.turn, priority: this.priority, cancelled };
    this.log.turns.push({
      turn: this.turn,
      priority: this.priority,
      augmentUse: [this.players[0].promptAnswer === true, this.players[1].promptAnswer === true],
      plays: [sims[0].plan.actions.map((a) => a.defId), sims[1].plan.actions.map((a) => a.defId)],
      cancelled,
      events: [...this.turnStartEvents, ...res.events],
      scoreAfter: [res.combat.sides[0].score, res.combat.sides[1].score],
      actionMs: [...this.actionEnd] as [number | null, number | null],
    });
    this.sims = null;
    this.phase = 'settle';
    this.settleDeadline = now + RULES.settleAnimMaxMs;
  }

  animDone(pid: PID, now: number) {
    if (this.phase !== 'settle') return;
    this.players[pid].animDone = true;
    if (this.players.every((p) => p.animDone)) this.afterSettle(now);
  }

  private afterSettle(now: number) {
    if (this.turn >= this.maxTurns) {
      const [a, b] = [this.combat.sides[0].score, this.combat.sides[1].score];
      if (a !== b) return this.finish(a > b ? 0 : 1, 'score', now);
      if (this.maxTurns < RULES.turns + RULES.deuceTurns) this.maxTurns++; // 듀스 1턴
      else return this.finish(null, 'draw', now);
    }
    this.startTurn(now);
  }

  forfeit(pid: PID, now: number) {
    if (this.phase === 'result') return;
    this.finish(other(pid), 'disconnect', now);
  }

  private finish(winner: PID | null, reason: 'score' | 'draw' | 'disconnect', now: number) {
    this.phase = 'result';
    this.winner = winner;
    this.endReason = reason;
    this.log.endedAt = now;
    this.log.result = { winner, reason, score: [this.combat.sides[0].score, this.combat.sides[1].score] };
  }

  /** 타이머 처리. 서버가 주기적으로 부른다. 상태가 바뀌면 true */
  tick(now: number): boolean {
    let changed = false;
    if (this.phase === 'prep') {
      for (const pid of [0, 1] as PID[]) {
        const p = this.players[pid];
        if (!p.ready && p.deckDeadline !== null && now >= p.deckDeadline) {
          this.autoFill(pid);
          this.log.deckBuildMs[pid] = RULES.deckBuildMs;
          changed = true;
        }
      }
      if (changed) this.maybeStartBattle(now);
    } else if (this.phase === 'action' && now >= this.actionDeadline) {
      for (const pid of [0, 1] as PID[]) if (!this.players[pid].turnDone) this.endTurn(pid, now);
      changed = true;
    } else if (this.phase === 'settle' && now >= this.settleDeadline) {
      this.afterSettle(now);
      changed = true;
    }
    return changed;
  }

  /** 상대에게 내 개인 덱 목록이 보이는지 (덱 숨기기: 1~2턴 비공개) */
  deckVisibleToOpponent(pid: PID): boolean {
    if (this.phase === 'prep') return false;
    if (this.phase === 'result') return true;
    if (this.players[pid].augment === 'hideDeck' && this.turn <= 2) return false;
    return true;
  }

  static cardType(id: string) {
    return getCard(id).type;
  }
}

export { cloneFlow, EMPTY_PLAN };
