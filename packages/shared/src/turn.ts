import { CARDS, getCard, type CardDef } from './cards.ts';
import { cloneCombat, resolveOp, type ResolveEnv, type TurnPlan } from './combat.ts';
import { Rng } from './rng.ts';
import type { ActionInput, ActionRecord, ChoiceReq, Combat, Op, PID, PlayerFlow, Reward } from './types.ts';
import { other } from './types.ts';

export const BASE_ENERGY = 3;
export const BASE_DRAW = 5;
export const HAND_LIMIT = 10;

export function cloneFlow(f: PlayerFlow): PlayerFlow {
  const cards: PlayerFlow['cards'] = {};
  for (const k in f.cards) cards[k] = { ...f.cards[k] };
  return {
    cards,
    draw: [...f.draw],
    hand: [...f.hand],
    discard: [...f.discard],
    exhaust: [...f.exhaust],
    powers: { ...f.powers },
    hpLossCount: f.hpLossCount,
    nextUid: f.nextUid,
  };
}

/** 덱 목록으로 판 시작 상태를 만든다. Innate 카드는 맨 위로. */
export function newFlow(deck: string[], rng: Rng): PlayerFlow {
  const f: PlayerFlow = {
    cards: {},
    draw: [],
    hand: [],
    discard: [],
    exhaust: [],
    powers: { corruption: false, darkEmbrace: 0, evolve: 0, feelNoPain: 0, fireBreathing: 0, berserk: 0, brutality: 0 },
    hpLossCount: 0,
    nextUid: 1,
  };
  for (const defId of deck) {
    const uid = f.nextUid++;
    f.cards[uid] = { uid, defId };
    f.draw.push(uid);
  }
  rng.shuffle(f.draw);
  const innate = f.draw.filter((u) => getCard(f.cards[u].defId).innate);
  f.draw = [...f.draw.filter((u) => !getCard(f.cards[u].defId).innate), ...innate];
  return f;
}

export interface TurnOptions {
  pid: PID;
  seed: number;
  /** 턴 시작 시점의 전투 상태 (예고·조건부 보상 판단용) */
  combat: Combat;
  /** 결산에서 무효가 된 보상 id */
  suppress?: Set<string>;
  /** 턴을 끝까지 처리(턴 종료 효과, 손패 버리기)할지 */
  finish?: boolean;
  /** 무효 처리로 취소된 카드 (버린 더미로 보냄) */
  forceCancel?: Set<number>;
}

export interface TurnSim {
  flow: PlayerFlow;
  energy: number;
  plan: TurnPlan;
  pending?: { inputIndex: number; req: ChoiceReq };
  /** 입력 중 실행되지 못한 행동 (에너지 부족, 손패에 없음 등). 무효 연쇄 처리용 */
  skipped: number[];
  /** 예고 계산에 쓰는 내 쪽 예측 전투 상태 */
  predicted: Combat;
  flags: TurnFlags;
  /** 예고에서 결과가 상대 행동에 달린 효과 설명 */
  conditional: string[];
}

interface TurnFlags {
  noDraw: boolean;
  rage: number;
  doubleTap: number;
  freeThisTurn: Set<number>;
}

class StopForChoice {
  constructor(public req: ChoiceReq) {}
}

export interface PlayCtx {
  readonly self: number; // 사용 중인 카드 uid
  readonly x: number;
  readonly flow: PlayerFlow;
  readonly rng: Rng;
  op(o: Op): void;
  draw(n: number): number[];
  exhaustCard(uid: number): void;
  addCard(defId: string, where: 'hand' | 'drawRandom' | 'drawTop' | 'discard', free?: boolean): number;
  moveToDrawTop(uid: number): void;
  gainEnergy(n: number): void;
  loseHp(n: number): void;
  /** 조건부 보상. 예측 상태로 지급 여부를 정하고 결산 때 다시 검사한다. */
  condReward(cond: 'oppVuln', energy: number, draw: number): void;
  setNoDraw(): void;
  addRage(n: number): void;
  addDoubleTap(n: number): void;
  addFlowPower(p: keyof Omit<PlayerFlow['powers'], 'corruption'>, n: number): void;
  setCorruption(): void;
  /** Havoc: 카드를 비용 없이 사용 */
  playFree(uid: number): void;
  cardDef(uid: number): CardDef;
  allAttackIds(): string[];
}

export function effectiveCost(flow: PlayerFlow, flags: TurnFlags | undefined, uid: number, energy: number): number {
  const inst = flow.cards[uid];
  const def = getCard(inst.defId);
  if (def.cost === -2) return Infinity;
  if (flags?.freeThisTurn.has(uid)) return 0;
  if (def.type === 'Skill' && flow.powers.corruption) return 0;
  if (def.cost === -1) return energy; // X
  if (def.id === 'Blood for Blood') return Math.max(0, def.cost - flow.hpLossCount);
  return def.cost;
}

export function canPlay(flow: PlayerFlow, flags: TurnFlags | undefined, uid: number, energy: number): boolean {
  if (!flow.hand.includes(uid)) return false;
  const def = getCard(flow.cards[uid].defId);
  if (def.cost === -2) return false;
  if (def.canPlay && !def.canPlay(flow, uid)) return false;
  return effectiveCost(flow, flags, uid, energy) <= energy;
}

/**
 * 한 플레이어의 행동 단계를 처음부터 다시 계산한다.
 * 입력(사용한 카드와 선택)만 저장하고 매번 다시 돌리므로, 결산에서 보상이 무효가 되어도
 * 같은 함수로 결과를 다시 만들 수 있다.
 */
export function simulateTurn(start: PlayerFlow, inputs: ActionInput[], opts: TurnOptions): TurnSim {
  const flow = cloneFlow(start);
  const rng = new Rng(opts.seed);
  const pid = opts.pid;
  const predicted = cloneCombat(opts.combat);
  const env: ResolveEnv = { preview: true, invalid: [], conditional: [], events: [] };
  const flags: TurnFlags = { noDraw: false, rage: 0, doubleTap: 0, freeThisTurn: new Set() };
  const plan: TurnPlan = { startOps: [], actions: [], endOps: [] };
  const skipped: number[] = [];
  let energy = BASE_ENERGY + flow.powers.berserk;

  // 지금 효과를 쌓을 목록
  let sink: { src: string; op: Op }[] | ActionRecord = plan.startOps;
  let curSrc = 'turnStart';
  const rewardSeq = new Map<number, number>();
  let curAction: ActionRecord | null = null;

  const emit = (o: Op, src = curSrc) => {
    if (Array.isArray(sink)) sink.push({ src, op: o });
    else sink.ops.push(o);
    resolveOp(predicted, pid, o, src, env);
  };

  const drawCards = (n: number): number[] => {
    const got: number[] = [];
    if (flags.noDraw) return got;
    for (let i = 0; i < n; i++) {
      if (flow.draw.length === 0) {
        if (flow.discard.length === 0) break;
        flow.draw = rng.shuffle(flow.discard);
        flow.discard = [];
      }
      const uid = flow.draw.pop()!;
      if (flow.hand.length >= HAND_LIMIT) {
        flow.discard.push(uid);
        continue;
      }
      flow.hand.push(uid);
      got.push(uid);
      const def = getCard(flow.cards[uid].defId);
      if (def.type === 'Status') {
        if (flow.powers.fireBreathing > 0) emit({ k: 'thorns', amount: flow.powers.fireBreathing, to: 'opp' }, 'Fire Breathing');
        if (flow.powers.evolve > 0) got.push(...drawCards(flow.powers.evolve));
      }
    }
    return got;
  };

  const removeEverywhere = (uid: number) => {
    for (const pile of [flow.hand, flow.draw, flow.discard]) {
      const i = pile.indexOf(uid);
      if (i >= 0) pile.splice(i, 1);
    }
  };

  const exhaustCard = (uid: number) => {
    removeEverywhere(uid);
    flow.exhaust.push(uid);
    if (flow.powers.feelNoPain > 0) emit({ k: 'block', amount: flow.powers.feelNoPain }, 'Feel No Pain');
    if (flow.powers.darkEmbrace > 0) drawCards(flow.powers.darkEmbrace);
    if (flow.cards[uid].defId === 'Sentinel') {
      energy += 3;
      if (curAction) curAction.energyGained += 3;
    }
  };

  const newCard = (defId: string): number => {
    const uid = flow.nextUid++;
    flow.cards[uid] = { uid, defId };
    return uid;
  };

  let answers: number[][] = [];
  let answerIdx = 0;

  const ask = (req: ChoiceReq): number[] => {
    if (req.options.length === 0) return [];
    if (req.options.length <= req.min && req.min === req.max) {
      // 고를 여지가 없으면 묻지 않는다
      return req.options.slice(0, req.min);
    }
    let ans: number[] | undefined = answers[answerIdx];
    if (ans === undefined) throw new StopForChoice(req);
    answerIdx++;
    ans = ans.filter((u) => req.options.includes(u)).slice(0, req.max);
    // 다시 계산할 때 선택지가 바뀌었으면 앞에서부터 채운다
    for (const o of req.options) if (ans.length < req.min && !ans.includes(o)) ans.push(o);
    return ans;
  };

  const makeCtx = (self: number, x: number): PlayCtx => ({
    self,
    x,
    flow,
    rng,
    op: (o) => emit(o),
    draw: drawCards,
    exhaustCard,
    addCard: (defId, where, free) => {
      const uid = newCard(defId);
      if (where === 'hand') {
        if (flow.hand.length >= HAND_LIMIT) flow.discard.push(uid);
        else flow.hand.push(uid);
      } else if (where === 'drawRandom') flow.draw.splice(rng.int(flow.draw.length + 1), 0, uid);
      else if (where === 'drawTop') flow.draw.push(uid);
      else flow.discard.push(uid);
      if (free) flags.freeThisTurn.add(uid);
      return uid;
    },
    moveToDrawTop: (uid) => {
      removeEverywhere(uid);
      flow.draw.push(uid);
    },
    gainEnergy: (n) => {
      energy += n;
      if (curAction) curAction.energyGained += n;
    },
    loseHp: (n) => {
      flow.hpLossCount++;
      emit({ k: 'hpLoss', n });
    },
    condReward: (cond, e, d) => {
      const ok = cond === 'oppVuln' && predicted.sides[other(pid)].vuln > 0;
      if (!ok || !curAction) return;
      const seq = (rewardSeq.get(curAction.uid) ?? 0) + 1;
      rewardSeq.set(curAction.uid, seq);
      const id = `${curAction.uid}#${seq}`;
      if (opts.suppress?.has(id)) return; // 결산에서 무효가 된 보상
      const reward: Reward = { id, energy: e, drawn: [], cond };
      energy += e;
      curAction.energyGained += e;
      reward.drawn = drawCards(d);
      curAction.rewards.push(reward);
      emit({ k: 'check', cond, rewardId: id });
    },
    setNoDraw: () => {
      flags.noDraw = true;
    },
    addRage: (n) => {
      flags.rage += n;
    },
    addDoubleTap: (n) => {
      flags.doubleTap += n;
    },
    addFlowPower: (p, n) => {
      flow.powers[p] += n;
    },
    setCorruption: () => {
      flow.powers.corruption = true;
    },
    playFree: (uid) => playCard(uid, 0, true),
    cardDef: (uid) => getCard(flow.cards[uid].defId),
    allAttackIds: () => Object.values(CARDS).filter((c) => c.type === 'Attack' && c.inPool).map((c) => c.id),
  });

  // 카드 한 장을 실제로 쓰는 과정 (손패에서 이미 빠진 상태)
  function playCard(uid: number, x: number, viaOther: boolean): void {
    const def = getCard(flow.cards[uid].defId);
    if (curAction) {
      curAction.playedTypes.push(def.type);
      if (viaOther) curAction.subPlays.push(def.id);
    }
    if (def.cost === -2) {
      // 사용 불가 카드(Havoc으로 뽑힌 상태 이상 등)는 소멸만
      exhaustCard(uid);
      return;
    }
    if (def.type === 'Attack' && flags.rage > 0) emit({ k: 'block', amount: flags.rage }, 'Rage');
    const times = def.type === 'Attack' && flags.doubleTap > 0 ? (flags.doubleTap--, 2) : 1;
    for (let t = 0; t < times; t++) {
      if (def.play) def.play(makeCtx(uid, x), ask);
    }
    if (viaOther) {
      if (def.type !== 'Power') exhaustCard(uid);
      return;
    }
    if (def.type === 'Power') return; // 파워는 사용 후 사라짐
    if (def.exhaust || (def.type === 'Skill' && flow.powers.corruption)) exhaustCard(uid);
    else if (!flow.exhaust.includes(uid)) flow.discard.push(uid);
  }

  // ── 턴 시작 ──
  drawCards(BASE_DRAW);
  if (flow.powers.brutality > 0) {
    flow.hpLossCount++;
    emit({ k: 'hpLoss', n: flow.powers.brutality }, 'Brutality');
    drawCards(flow.powers.brutality);
  }

  // ── 입력된 행동 다시 실행 ──
  let pending: TurnSim['pending'];
  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i];
    if (opts.forceCancel?.has(inp.uid) || !canPlay(flow, flags, inp.uid, energy)) {
      skipped.push(inp.uid);
      continue;
    }
    const def = getCard(flow.cards[inp.uid].defId);
    const cost = effectiveCost(flow, flags, inp.uid, energy);
    const x = def.cost === -1 ? energy : 0;
    flow.hand.splice(flow.hand.indexOf(inp.uid), 1);
    energy -= cost;
    const rec: ActionRecord = { uid: inp.uid, defId: def.id, cost, energyGained: 0, ops: [], playedTypes: [], subPlays: [], rewards: [] };
    curAction = rec;
    sink = rec;
    curSrc = def.id;
    answers = inp.choices;
    answerIdx = 0;
    plan.actions.push(rec);
    try {
      playCard(inp.uid, x, false);
    } catch (e) {
      if (e instanceof StopForChoice) {
        pending = { inputIndex: i, req: e.req };
        break;
      }
      throw e;
    }
    curAction = null;
  }

  // ── 턴 종료 ──
  if (opts.finish && !pending) {
    sink = plan.endOps;
    curSrc = 'turnEnd';
    for (const uid of [...flow.hand]) {
      const def = getCard(flow.cards[uid].defId);
      if (def.id === 'Burn') emit({ k: 'thorns', amount: 2, to: 'self' }, 'Burn');
    }
    for (const uid of [...flow.hand]) {
      if (getCard(flow.cards[uid].defId).ethereal) exhaustCard(uid);
    }
    flow.discard.push(...flow.hand);
    flow.hand = [];
    if (opts.forceCancel) {
      for (const uid of opts.forceCancel) {
        if (flow.draw.includes(uid)) {
          flow.draw.splice(flow.draw.indexOf(uid), 1);
          flow.discard.push(uid);
        }
      }
    }
  }

  return { flow, energy, plan, pending, skipped, predicted, flags, conditional: env.conditional };
}
