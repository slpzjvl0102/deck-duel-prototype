import { describe, expect, it } from 'vitest';
import {
  CARDS, POOL_CARD_IDS, EXCLUDED, generatePool, newCombat, newFlow, simulateTurn, settle, Rng, Match, RULES,
  type PlayerFlow, type PID, type TurnSim,
} from '../src/index.ts';

/** 원하는 손패로 시작하는 흐름 상태 (draw 맨 위 5장이 손패가 됨) */
function flowWith(hand: string[], rest: string[] = []): PlayerFlow {
  const f = newFlow([], new Rng(1));
  const add = (id: string) => {
    const uid = f.nextUid++;
    f.cards[uid] = { uid, defId: id };
    return uid;
  };
  const restU = rest.map(add);
  const handU = hand.map(add).reverse();
  f.draw = [...restU, ...handU];
  return f;
}
const uidOf = (f: PlayerFlow, id: string, nth = 0) =>
  Object.values(f.cards).filter((c) => c.defId === id)[nth].uid;

function turn(pid: PID, f: PlayerFlow, plays: (string | [string, number[]])[], combat = newCombat()): TurnSim {
  const seen = new Map<string, number>();
  const inputs = plays.map((p) => {
    const [id, ch] = Array.isArray(p) ? p : [p, undefined];
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    return { uid: uidOf(f, id, n), choices: ch ? [ch] : [] };
  });
  return simulateTurn(f, inputs, { pid, seed: 7, combat, finish: true });
}

describe('카드 목록', () => {
  it('덱풀 후보는 Ironclad 75장 - 기본 3장 - 제외 4장 = 68장', () => {
    expect(POOL_CARD_IDS.length).toBe(68);
    for (const e of EXCLUDED) expect(CARDS[e]).toBeUndefined();
  });
});

describe('덱풀', () => {
  it('같은 시드면 같은 덱풀, 36장, 후보 카드만', () => {
    const a = generatePool(123);
    const b = generatePool(123);
    expect(a.picks.map((p) => p.card)).toEqual(b.picks.map((p) => p.card));
    expect(a.picks.length).toBe(36);
    for (const p of a.picks) expect(POOL_CARD_IDS).toContain(p.card);
    for (const p of a.picks) expect(p.weight).toBeLessThanOrEqual(3);
  });
});

describe('결산', () => {
  it('공격 − 상대 방어만큼 점수', () => {
    const f0 = flowWith(['Strike', 'Strike', 'Defend', 'Defend', 'Defend']);
    const f1 = flowWith(['Defend', 'Strike', 'Strike', 'Strike', 'Strike']);
    const t0 = turn(0, f0, ['Strike', 'Strike']);
    const t1 = turn(1, f1, ['Defend']);
    const r = settle(newCombat(), [t0.plan, t1.plan], 0);
    // 18 피해 - 8 방어 = 10
    expect(r.combat.sides[0].score).toBe(10);
    expect(r.combat.sides[1].score).toBe(0);
  });

  it('같은 순번이면 우선권 쪽이 먼저: 약화가 상대 공격에 적용되는지', () => {
    const f0 = flowWith(['Strike', 'Defend', 'Defend', 'Defend', 'Defend']);
    const f1 = flowWith(['Clothesline', 'Defend', 'Defend', 'Defend', 'Defend']);
    const t0 = turn(0, f0, ['Strike']);
    const t1 = turn(1, f1, ['Clothesline']);
    // P1 우선권: Clothesline(약화 3)이 먼저 → P0 Strike 9 × 0.75 = 6
    expect(settle(newCombat(), [t0.plan, t1.plan], 1).combat.sides[0].score).toBe(6);
    // P0 우선권: Strike가 먼저 → 9
    expect(settle(newCombat(), [t0.plan, t1.plan], 0).combat.sides[0].score).toBe(9);
  });

  it('n번째 카드끼리 짝짓는다 (실제 시각 아님)', () => {
    const f0 = flowWith(['Strike', 'Strike', 'Defend', 'Defend', 'Defend']);
    const f1 = flowWith(['Defend', 'Intimidate', 'Defend', 'Defend', 'Defend']);
    const t0 = turn(0, f0, ['Strike', 'Strike']);
    const t1 = turn(1, f1, ['Defend', 'Intimidate']);
    // P1 우선권. 1번째: P1 Defend, P0 Strike(9). 2번째: P1 Intimidate(약화), P0 Strike(6) → 15 - 8 = 7
    const r = settle(newCombat(), [t0.plan, t1.plan], 1);
    expect(r.combat.sides[0].score).toBe(7);
  });

  it('HP 소모는 방어와 상관없이 상대 점수', () => {
    const f0 = flowWith(['Hemokinesis', 'Defend', 'Defend', 'Defend', 'Defend']);
    const f1 = flowWith(['Impervious', 'Defend', 'Defend', 'Defend', 'Defend']);
    const r = settle(newCombat(), [turn(0, f0, ['Hemokinesis']).plan, turn(1, f1, ['Impervious']).plan], 0);
    expect(r.combat.sides[1].score).toBe(2);
    expect(r.combat.sides[0].score).toBe(0);
  });

  it('Spot Weakness는 상대가 실제로 Attack을 썼을 때만', () => {
    const f0 = flowWith(['Spot Weakness', 'Strike', 'Defend', 'Defend', 'Defend']);
    const t0 = turn(0, f0, ['Spot Weakness', 'Strike']);
    const atk = turn(1, flowWith(['Strike', 'Defend', 'Defend', 'Defend', 'Defend']), ['Strike']);
    const def = turn(1, flowWith(['Defend', 'Defend', 'Defend', 'Defend', 'Defend']), ['Defend']);
    expect(settle(newCombat(), [t0.plan, atk.plan], 0).combat.sides[0].str).toBe(4);
    expect(settle(newCombat(), [t0.plan, def.plan], 0).combat.sides[0].str).toBe(0);
    // 예고에서는 조건부로만 표시
    expect(t0.conditional.length).toBeGreaterThan(0);
  });

  it('Flame Barrier 이후 타격마다 반격, 방어 상쇄 후 점수', () => {
    const t0 = turn(0, flowWith(['Flame Barrier', 'Defend', 'Defend', 'Defend', 'Defend']), ['Flame Barrier']);
    const t1 = turn(1, flowWith(['Twin Strike', 'Defend', 'Defend', 'Defend', 'Defend']), ['Twin Strike']);
    const r = settle(newCombat(), [t0.plan, t1.plan], 0);
    // P1: 반격 6×2 = 12, 방어 0 → P0 +12. P0: 14 피해 - 16 방어 → 0
    expect(r.combat.sides[0].score).toBe(12);
    expect(r.combat.sides[1].score).toBe(0);
  });

  it('Metallicize·Combust는 턴 종료 시 (점수 계산 전) 발동', () => {
    const t0 = turn(0, flowWith(['Metallicize', 'Combust', 'Defend', 'Defend', 'Defend']), ['Metallicize', 'Combust']);
    const t1 = turn(1, flowWith(['Strike', 'Defend', 'Defend', 'Defend', 'Defend']), ['Strike']);
    const r = settle(newCombat(), [t0.plan, t1.plan], 0);
    // P1 Strike 9 - Metallicize 4 = 5 → P1 +5, Combust HP 1 → P1 +1. P0: Combust 7 → +7
    expect(r.combat.sides[1].score).toBe(6);
    expect(r.combat.sides[0].score).toBe(7);
  });
});

describe('행동 단계', () => {
  it('에너지가 부족한 카드는 쓰지 못한다', () => {
    const f = flowWith(['Bludgeon', 'Strike', 'Defend', 'Defend', 'Defend']);
    const t = turn(0, f, ['Strike', 'Bludgeon']);
    expect(t.plan.actions.map((a) => a.defId)).toEqual(['Strike']);
    expect(t.skipped.length).toBe(1);
  });

  it('선택이 필요한 카드는 답이 올 때까지 멈춘다', () => {
    const f = flowWith(['True Grit', 'Strike', 'Defend', 'Defend', 'Defend']);
    const t = simulateTurn(f, [{ uid: uidOf(f, 'True Grit'), choices: [] }], { pid: 0, seed: 1, combat: newCombat() });
    expect(t.pending?.req.from).toBe('hand');
    const t2 = simulateTurn(f, [{ uid: uidOf(f, 'True Grit'), choices: [[uidOf(f, 'Strike')]] }], { pid: 0, seed: 1, combat: newCombat() });
    expect(t2.pending).toBeUndefined();
    expect(t2.flow.exhaust).toContain(uidOf(f, 'Strike'));
  });

  it('Dropkick 보상은 예측상 상대가 취약일 때 지급되고, 무효 처리되면 지급되지 않는다', () => {
    const f = flowWith(['Bash', 'Dropkick', 'Strike', 'Defend', 'Defend'], ['Strike', 'Strike']);
    const ok = turn(0, f, ['Bash', 'Dropkick']);
    expect(ok.plan.actions[1].rewards.length).toBe(1);
    expect(ok.flow.discard.length + ok.flow.hand.length).toBeGreaterThan(0);
    const id = ok.plan.actions[1].rewards[0].id;
    const sup = simulateTurn(f, [{ uid: uidOf(f, 'Bash'), choices: [] }, { uid: uidOf(f, 'Dropkick'), choices: [] }],
      { pid: 0, seed: 7, combat: newCombat(), suppress: new Set([id]) });
    expect(sup.plan.actions[1].rewards.length).toBe(0);
    expect(sup.energy).toBe(ok.energy - 1);
  });

  it('결산에서 상대가 취약이 아니면 보상 무효로 판정', () => {
    const f = flowWith(['Dropkick', 'Defend', 'Defend', 'Defend', 'Defend']);
    const c = newCombat();
    c.sides[1].vuln = 1;
    const t = turn(0, f, ['Dropkick'], c);
    expect(t.plan.actions[0].rewards.length).toBe(1);
    const r = settle(newCombat(), [t.plan, { startOps: [], actions: [], endOps: [] }], 0);
    expect(r.invalid.length).toBe(1);
  });

  it('Corruption이면 Skill 비용 0, 사용 후 소멸', () => {
    const f = flowWith(['Corruption', 'Defend', 'Shrug It Off', 'Defend', 'Defend']);
    const t = turn(0, f, ['Corruption', 'Defend', 'Shrug It Off', 'Defend']);
    expect(t.plan.actions.length).toBe(4);
    expect(t.flow.exhaust.length).toBe(3);
  });
});

describe('한 판 진행', () => {
  function setupMatch(aug: ['hideDeck' | 'stealPriority', 'hideDeck' | 'stealPriority'] = ['hideDeck', 'stealPriority']) {
    let now = 1000;
    const m = new Match('t1', 42, ['A', 'B'], now);
    m.chooseAugment(0, aug[0], now);
    m.chooseAugment(1, aug[1], now);
    const pool = m.poolCards;
    m.setDeck(0, pool.slice(0, 16));
    m.setDeck(1, pool.slice(16, 32));
    m.setReady(0, true, now);
    m.setReady(1, true, now);
    return { m, now };
  }

  it('증강 → 덱 → 5턴 → 결과, 로그 기록', () => {
    const { m } = setupMatch();
    let now = 2000;
    expect(m.phase).toBe('augmentPrompt');
    // 덱 숨기기: 1~2턴 비공개
    expect(m.deckVisibleToOpponent(0)).toBe(false);
    expect(m.deckVisibleToOpponent(1)).toBe(true);
    for (let t = 0; t < 7 && m.phase !== 'result'; t++) {
      m.answerPrompt(0, false, now);
      m.answerPrompt(1, t === 0, now);
      expect(m.phase).toBe('action');
      if (t === 0) expect(m.priority).toBe(1);
      for (const pid of [0, 1] as PID[]) {
        for (let k = 0; k < 10; k++) {
          const hand = m.sims![pid].flow.hand;
          const uid = hand.find((u) => m.play(pid, u));
          if (uid === undefined) break;
          const pend = m.sims![pid].pending;
          if (pend) m.choose(pid, pend.req.options.slice(0, pend.req.min));
        }
        m.endTurn(pid, now);
      }
      expect(m.phase).toBe('settle');
      m.animDone(0, now);
      m.animDone(1, now);
      if (m.turn === 3 && m.phase !== 'result') expect(m.deckVisibleToOpponent(0)).toBe(true);
      now += 1000;
    }
    expect(m.phase).toBe('result');
    expect(m.log.turns.length).toBeGreaterThanOrEqual(5);
    expect(m.log.result).toBeDefined();
    expect(m.log.decks[0].length).toBe(16);
  });

  it('덱 구성 시간 초과 시 덱풀 카드가 16장이 될 때까지 채운다', () => {
    const m = new Match('t2', 7, ['A', 'B'], 0);
    m.chooseAugment(0, 'hideDeck', 0);
    m.chooseAugment(1, 'hideDeck', 0);
    m.setDeck(0, m.poolCards.slice(0, 5));
    m.tick(RULES.deckBuildMs + 1);
    expect(m.players[0].deck.length).toBe(16);
    expect(m.players[1].deck.length).toBe(16);
    expect(m.phase).toBe('augmentPrompt');
  });

  it('양쪽이 같은 턴에 우선권 강탈을 쓰면 원래 보유자 유지', () => {
    const { m } = setupMatch(['stealPriority', 'stealPriority']);
    const base = m.basePriority;
    m.answerPrompt(0, true, 0);
    m.answerPrompt(1, true, 0);
    expect(m.priority).toBe(base);
    expect(m.canStealPriority(0)).toBe(false);
  });
});
