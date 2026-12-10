// 임시 콘텐츠: StS1 Ironclad 카드의 강화 수치 (커피님 결정, 2026-12-10).
// 제외 카드와 해석은 docs/card-exclusions.md 참고.
import type { CardType, ChoiceReq, PlayerFlow, Rarity } from './types.ts';
import type { PlayCtx } from './turn.ts';

export type Ask = (req: ChoiceReq) => number[];

export interface CardDef {
  id: string;
  type: CardType;
  rarity: Rarity;
  /** -1 = X, -2 = 사용 불가 */
  cost: number;
  text: string;
  ethereal?: boolean;
  exhaust?: boolean;
  innate?: boolean;
  /** 덱풀 후보인지 (기본 카드·상태 이상·제외 카드는 false) */
  inPool: boolean;
  canPlay?: (flow: PlayerFlow, uid: number) => boolean;
  play?: (c: PlayCtx, ask: Ask) => void;
}

type Def = Omit<CardDef, 'inPool'> & { inPool?: boolean };
const list: Def[] = [];
const card = (d: Def) => list.push(d);
const atk = (base: number, hits = 1) => ({ k: 'attack' as const, base, hits });

const isAttack = (c: PlayCtx, uid: number) => c.cardDef(uid).type === 'Attack';
const otherHand = (c: PlayCtx) => c.flow.hand.filter((u) => u !== c.self);

// ── 기본 카드 (덱풀 제외, 시간 초과 충원용) ──
card({ id: 'Strike', type: 'Attack', rarity: 'basic', cost: 1, text: '피해 9', inPool: false, play: (c) => c.op(atk(9)) });
card({ id: 'Defend', type: 'Skill', rarity: 'basic', cost: 1, text: '방어 8', inPool: false, play: (c) => c.op({ k: 'block', amount: 8 }) });
card({
  id: 'Bash', type: 'Attack', rarity: 'basic', cost: 2, text: '피해 10, 취약 3', inPool: false,
  play: (c) => { c.op(atk(10)); c.op({ k: 'status', who: 'opp', s: 'vuln', n: 3 }); },
});

// ── 상태 이상 ──
card({ id: 'Wound', type: 'Status', rarity: 'status', cost: -2, text: '사용 불가', inPool: false });
card({ id: 'Dazed', type: 'Status', rarity: 'status', cost: -2, text: '사용 불가. 휘발성', ethereal: true, inPool: false });
card({ id: 'Burn', type: 'Status', rarity: 'status', cost: -2, text: '사용 불가. 턴 종료 시 손에 있으면 나에게 피해 2', inPool: false });

// ── Common ──
card({ id: 'Anger', type: 'Attack', rarity: 'common', cost: 0, text: '피해 8. 버린 더미에 이 카드 복사본 추가', play: (c) => { c.op(atk(8)); c.addCard('Anger', 'discard'); } });
card({ id: 'Body Slam', type: 'Attack', rarity: 'common', cost: 0, text: '현재 방어만큼 피해', play: (c) => c.op({ k: 'bodySlam' }) });
card({
  id: 'Clash', type: 'Attack', rarity: 'common', cost: 0, text: '손패가 전부 공격 카드일 때만 사용. 피해 18',
  canPlay: (f) => f.hand.every((u) => getCard(f.cards[u].defId).type === 'Attack'),
  play: (c) => c.op(atk(18)),
});
card({ id: 'Cleave', type: 'Attack', rarity: 'common', cost: 1, text: '피해 11', play: (c) => c.op(atk(11)) });
card({
  id: 'Clothesline', type: 'Attack', rarity: 'common', cost: 2, text: '피해 14, 약화 3',
  play: (c) => { c.op(atk(14)); c.op({ k: 'status', who: 'opp', s: 'weak', n: 3 }); },
});
card({ id: 'Flex', type: 'Skill', rarity: 'common', cost: 0, text: '힘 +4. 턴 종료 시 힘 -4', play: (c) => c.op({ k: 'tempStr', n: 4 }) });
card({
  id: 'Havoc', type: 'Skill', rarity: 'common', cost: 0, text: '뽑을 더미 맨 위 카드를 사용하고 소멸',
  play: (c) => {
    if (c.flow.draw.length === 0) {
      if (c.flow.discard.length === 0) return;
      c.flow.draw = c.rng.shuffle(c.flow.discard);
      c.flow.discard = [];
    }
    const top = c.flow.draw.pop()!;
    c.playFree(top);
  },
});
card({
  id: 'Headbutt', type: 'Attack', rarity: 'common', cost: 1, text: '피해 12. 버린 더미 1장을 뽑을 더미 맨 위로',
  play: (c, ask) => {
    c.op(atk(12));
    const [pick] = ask({ prompt: '뽑을 더미 맨 위로 올릴 카드', from: 'discard', options: [...c.flow.discard], min: 1, max: 1 });
    if (pick !== undefined) c.moveToDrawTop(pick);
  },
});
card({ id: 'Heavy Blade', type: 'Attack', rarity: 'common', cost: 2, text: '피해 14. 힘 5배 적용', play: (c) => c.op({ k: 'attack', base: 14, hits: 1, strMul: 5 }) });
card({ id: 'Iron Wave', type: 'Attack', rarity: 'common', cost: 1, text: '방어 7, 피해 7', play: (c) => { c.op({ k: 'block', amount: 7 }); c.op(atk(7)); } });
card({
  id: 'Perfected Strike', type: 'Attack', rarity: 'common', cost: 2, text: '피해 6 + 이름에 "타격"이 든 카드당 +3',
  play: (c) => {
    const f = c.flow;
    const n = [...f.hand, ...f.draw, ...f.discard, c.self].filter((u) => cardName(f.cards[u].defId).includes('타격')).length;
    c.op(atk(6 + 3 * n));
  },
});
card({ id: 'Pommel Strike', type: 'Attack', rarity: 'common', cost: 1, text: '피해 10, 드로우 2', play: (c) => { c.op(atk(10)); c.draw(2); } });
card({ id: 'Shrug It Off', type: 'Skill', rarity: 'common', cost: 1, text: '방어 11, 드로우 1', play: (c) => { c.op({ k: 'block', amount: 11 }); c.draw(1); } });
card({ id: 'Sword Boomerang', type: 'Attack', rarity: 'common', cost: 1, text: '피해 3 × 4회', play: (c) => c.op(atk(3, 4)) });
card({
  id: 'Thunderclap', type: 'Attack', rarity: 'common', cost: 1, text: '피해 7, 취약 1',
  play: (c) => { c.op(atk(7)); c.op({ k: 'status', who: 'opp', s: 'vuln', n: 1 }); },
});
card({
  id: 'True Grit', type: 'Skill', rarity: 'common', cost: 1, text: '방어 9. 손패 1장을 골라 소멸',
  play: (c, ask) => {
    c.op({ k: 'block', amount: 9 });
    const [pick] = ask({ prompt: '소멸시킬 카드', from: 'hand', options: otherHand(c), min: 1, max: 1 });
    if (pick !== undefined) c.exhaustCard(pick);
  },
});
card({ id: 'Twin Strike', type: 'Attack', rarity: 'common', cost: 1, text: '피해 7 × 2회', play: (c) => c.op(atk(7, 2)) });
card({
  id: 'Warcry', type: 'Skill', rarity: 'common', cost: 0, exhaust: true, text: '드로우 2. 손패 1장을 뽑을 더미 맨 위로. 소멸',
  play: (c, ask) => {
    c.draw(2);
    const [pick] = ask({ prompt: '뽑을 더미 맨 위로 올릴 카드', from: 'hand', options: otherHand(c), min: 1, max: 1 });
    if (pick !== undefined) c.moveToDrawTop(pick);
  },
});
card({ id: 'Wild Strike', type: 'Attack', rarity: 'common', cost: 1, text: '피해 17. 뽑을 더미에 상처 1장', play: (c) => { c.op(atk(17)); c.addCard('Wound', 'drawRandom'); } });

// ── Uncommon ──
card({ id: 'Battle Trance', type: 'Skill', rarity: 'uncommon', cost: 0, text: '드로우 4. 이번 턴 더 이상 드로우 불가', play: (c) => { c.draw(4); c.setNoDraw(); } });
card({
  id: 'Blood for Blood', type: 'Attack', rarity: 'uncommon', cost: 3,
  text: '피해 22. HP를 잃은 횟수당 비용 -1 (HP 소모 효과, 또는 결산에서 상대가 방어를 넘겨 점수를 얻은 턴)',
  play: (c) => c.op(atk(22)),
});
card({ id: 'Bloodletting', type: 'Skill', rarity: 'uncommon', cost: 0, text: 'HP 3 소모(상대 점수 +3), 에너지 +3', play: (c) => { c.loseHp(3); c.gainEnergy(3); } });
card({
  id: 'Burning Pact', type: 'Skill', rarity: 'uncommon', cost: 1, text: '손패 1장을 골라 소멸, 드로우 3',
  play: (c, ask) => {
    const [pick] = ask({ prompt: '소멸시킬 카드', from: 'hand', options: otherHand(c), min: 1, max: 1 });
    if (pick !== undefined) c.exhaustCard(pick);
    c.draw(3);
  },
});
card({ id: 'Carnage', type: 'Attack', rarity: 'uncommon', cost: 2, ethereal: true, text: '휘발성. 피해 28', play: (c) => c.op(atk(28)) });
card({ id: 'Combust', type: 'Power', rarity: 'uncommon', cost: 1, text: '턴 종료 시 HP 1 소모(상대 점수 +1), 상대에게 피해 7', play: (c) => c.op({ k: 'power', p: 'combust', n: 7 }) });
card({ id: 'Dark Embrace', type: 'Power', rarity: 'uncommon', cost: 1, text: '카드가 소멸될 때마다 드로우 1', play: (c) => c.addFlowPower('darkEmbrace', 1) });
card({ id: 'Disarm', type: 'Skill', rarity: 'uncommon', cost: 1, exhaust: true, text: '상대 힘 -3. 소멸', play: (c) => c.op({ k: 'str', who: 'opp', n: -3 }) });
card({
  id: 'Dropkick', type: 'Attack', rarity: 'uncommon', cost: 1, text: '피해 8. 상대가 취약이면 에너지 +1, 드로우 1 (조건부 보상)',
  play: (c) => { c.op(atk(8)); c.condReward('oppVuln', 1, 1); },
});
card({
  id: 'Dual Wield', type: 'Skill', rarity: 'uncommon', cost: 1, text: '손패의 공격/파워 카드 1장을 골라 복사본 2장 추가',
  play: (c, ask) => {
    const opts = otherHand(c).filter((u) => ['Attack', 'Power'].includes(c.cardDef(u).type));
    const [pick] = ask({ prompt: '복사할 카드', from: 'hand', options: opts, min: 1, max: 1 });
    if (pick !== undefined) for (let i = 0; i < 2; i++) c.addCard(c.cardDef(pick).id, 'hand');
  },
});
card({ id: 'Entrench', type: 'Skill', rarity: 'uncommon', cost: 1, text: '현재 방어 2배', play: (c) => c.op({ k: 'doubleBlock' }) });
card({ id: 'Evolve', type: 'Power', rarity: 'uncommon', cost: 1, text: '상태 이상 카드를 뽑을 때마다 드로우 2', play: (c) => c.addFlowPower('evolve', 2) });
card({ id: 'Feel No Pain', type: 'Power', rarity: 'uncommon', cost: 1, text: '카드가 소멸될 때마다 방어 4', play: (c) => c.addFlowPower('feelNoPain', 4) });
card({ id: 'Fire Breathing', type: 'Power', rarity: 'uncommon', cost: 1, text: '상태 이상 카드를 뽑을 때마다 상대에게 피해 10', play: (c) => c.addFlowPower('fireBreathing', 10) });
card({
  id: 'Flame Barrier', type: 'Skill', rarity: 'uncommon', cost: 2, text: '방어 16. 이번 턴 공격받을 때마다(이후 타격) 반격 피해 6',
  play: (c) => { c.op({ k: 'block', amount: 16 }); c.op({ k: 'flameBarrier', n: 6 }); },
});
card({ id: 'Ghostly Armor', type: 'Skill', rarity: 'uncommon', cost: 1, ethereal: true, text: '휘발성. 방어 13', play: (c) => c.op({ k: 'block', amount: 13 }) });
card({ id: 'Hemokinesis', type: 'Attack', rarity: 'uncommon', cost: 1, text: 'HP 2 소모(상대 점수 +2), 피해 20', play: (c) => { c.loseHp(2); c.op(atk(20)); } });
card({
  id: 'Infernal Blade', type: 'Skill', rarity: 'uncommon', cost: 0, exhaust: true, text: '무작위 공격 카드 1장을 손패에 추가(이번 턴 비용 0). 소멸',
  play: (c) => { c.addCard(c.rng.pick(c.allAttackIds()), 'hand', true); },
});
card({ id: 'Inflame', type: 'Power', rarity: 'uncommon', cost: 1, text: '힘 +3', play: (c) => c.op({ k: 'str', who: 'self', n: 3 }) });
card({ id: 'Intimidate', type: 'Skill', rarity: 'uncommon', cost: 0, exhaust: true, text: '상대 약화 2. 소멸', play: (c) => c.op({ k: 'status', who: 'opp', s: 'weak', n: 2 }) });
card({ id: 'Metallicize', type: 'Power', rarity: 'uncommon', cost: 1, text: '턴 종료 시 방어 4', play: (c) => c.op({ k: 'power', p: 'metallicize', n: 4 }) });
card({ id: 'Power Through', type: 'Skill', rarity: 'uncommon', cost: 1, text: '손패에 상처 2장, 방어 20', play: (c) => { c.addCard('Wound', 'hand'); c.addCard('Wound', 'hand'); c.op({ k: 'block', amount: 20 }); } });
card({ id: 'Pummel', type: 'Attack', rarity: 'uncommon', cost: 1, exhaust: true, text: '피해 2 × 5회. 소멸', play: (c) => c.op(atk(2, 5)) });
card({ id: 'Rage', type: 'Skill', rarity: 'uncommon', cost: 0, text: '이번 턴 공격 카드를 쓸 때마다 방어 5', play: (c) => c.addRage(5) });
card({
  id: 'Rampage', type: 'Attack', rarity: 'uncommon', cost: 1, text: '피해 8. 쓸 때마다 이 카드 피해 +8 (판 동안)',
  play: (c) => {
    const inst = c.flow.cards[c.self];
    c.op(atk(8 + (inst.bonus ?? 0)));
    inst.bonus = (inst.bonus ?? 0) + 8;
  },
});
card({ id: 'Reckless Charge', type: 'Attack', rarity: 'uncommon', cost: 0, text: '피해 10. 뽑을 더미에 현기증 1장', play: (c) => { c.op(atk(10)); c.addCard('Dazed', 'drawRandom'); } });
card({ id: 'Rupture', type: 'Power', rarity: 'uncommon', cost: 1, text: 'HP를 잃을 때마다 힘 +2', play: (c) => c.op({ k: 'power', p: 'rupture', n: 2 }) });
card({
  id: 'Second Wind', type: 'Skill', rarity: 'uncommon', cost: 1, text: '손패의 공격 카드가 아닌 카드 전부 소멸, 장당 방어 7',
  play: (c) => {
    for (const u of otherHand(c).filter((u) => !isAttack(c, u))) {
      c.exhaustCard(u);
      c.op({ k: 'block', amount: 7 });
    }
  },
});
card({ id: 'Seeing Red', type: 'Skill', rarity: 'uncommon', cost: 0, exhaust: true, text: '에너지 +2. 소멸', play: (c) => c.gainEnergy(2) });
card({ id: 'Sentinel', type: 'Skill', rarity: 'uncommon', cost: 1, text: '방어 8. 이 카드가 소멸되면 에너지 +3', play: (c) => c.op({ k: 'block', amount: 8 }) });
card({
  id: 'Sever Soul', type: 'Attack', rarity: 'uncommon', cost: 2, text: '손패의 공격 카드가 아닌 카드 전부 소멸, 피해 22',
  play: (c) => {
    for (const u of otherHand(c).filter((u) => !isAttack(c, u))) c.exhaustCard(u);
    c.op(atk(22));
  },
});
card({
  id: 'Shockwave', type: 'Skill', rarity: 'uncommon', cost: 2, exhaust: true, text: '상대 약화 5, 취약 5. 소멸',
  play: (c) => { c.op({ k: 'status', who: 'opp', s: 'weak', n: 5 }); c.op({ k: 'status', who: 'opp', s: 'vuln', n: 5 }); },
});
card({ id: 'Spot Weakness', type: 'Skill', rarity: 'uncommon', cost: 1, text: '상대가 이번 턴 공격 카드를 1장 이상 쓰면 힘 +4 (결산 때 판정)', play: (c) => c.op({ k: 'condStr', n: 4, cond: 'oppUsedAttack' }) });
card({
  id: 'Uppercut', type: 'Attack', rarity: 'uncommon', cost: 2, text: '피해 13, 약화 2, 취약 2',
  play: (c) => { c.op(atk(13)); c.op({ k: 'status', who: 'opp', s: 'weak', n: 2 }); c.op({ k: 'status', who: 'opp', s: 'vuln', n: 2 }); },
});
card({ id: 'Whirlwind', type: 'Attack', rarity: 'uncommon', cost: -1, text: '피해 8 × X회', play: (c) => { if (c.x > 0) c.op(atk(8, c.x)); } });

// ── Rare ──
card({ id: 'Barricade', type: 'Power', rarity: 'rare', cost: 2, text: '방어가 턴마다 사라지지 않음', play: (c) => c.op({ k: 'power', p: 'barricade', n: 1 }) });
card({
  id: 'Berserk', type: 'Power', rarity: 'rare', cost: 0, text: '나에게 취약 1. 다음 턴부터 턴 시작 시 에너지 +1',
  play: (c) => { c.op({ k: 'status', who: 'self', s: 'vuln', n: 1 }); c.addFlowPower('berserk', 1); },
});
card({ id: 'Bludgeon', type: 'Attack', rarity: 'rare', cost: 3, text: '피해 42', play: (c) => c.op(atk(42)) });
card({ id: 'Brutality', type: 'Power', rarity: 'rare', cost: 0, innate: true, text: '선천성. 다음 턴부터 턴 시작 시 HP 1 소모(상대 점수 +1), 드로우 1', play: (c) => c.addFlowPower('brutality', 1) });
card({ id: 'Corruption', type: 'Power', rarity: 'rare', cost: 2, text: '스킬 비용 0, 사용한 스킬은 소멸', play: (c) => c.setCorruption() });
card({ id: 'Demon Form', type: 'Power', rarity: 'rare', cost: 3, text: '다음 턴부터 턴 시작 시 힘 +3', play: (c) => c.op({ k: 'power', p: 'demonForm', n: 3 }) });
card({ id: 'Double Tap', type: 'Skill', rarity: 'rare', cost: 1, text: '이번 턴 다음 공격 카드 2장을 2번씩 발동', play: (c) => c.addDoubleTap(2) });
card({
  id: 'Exhume', type: 'Skill', rarity: 'rare', cost: 0, exhaust: true, text: '소멸 더미 1장(발굴 제외)을 손패로. 소멸',
  play: (c, ask) => {
    const opts = c.flow.exhaust.filter((u) => c.cardDef(u).id !== 'Exhume');
    const [pick] = ask({ prompt: '손패로 가져올 카드', from: 'exhaust', options: opts, min: 1, max: 1 });
    if (pick !== undefined) {
      c.flow.exhaust.splice(c.flow.exhaust.indexOf(pick), 1);
      if (c.flow.hand.length < 10) c.flow.hand.push(pick);
      else c.flow.discard.push(pick);
    }
  },
});
card({
  id: 'Fiend Fire', type: 'Attack', rarity: 'rare', cost: 2, exhaust: true, text: '손패 전부 소멸, 장당 피해 10. 소멸',
  play: (c) => {
    const cards = otherHand(c);
    for (const u of cards) c.exhaustCard(u);
    if (cards.length > 0) c.op(atk(10, cards.length));
  },
});
card({ id: 'Immolate', type: 'Attack', rarity: 'rare', cost: 2, text: '피해 28. 버린 더미에 화상 1장', play: (c) => { c.op(atk(28)); c.addCard('Burn', 'discard'); } });
card({ id: 'Impervious', type: 'Skill', rarity: 'rare', cost: 2, exhaust: true, text: '방어 40. 소멸', play: (c) => c.op({ k: 'block', amount: 40 }) });
card({ id: 'Juggernaut', type: 'Power', rarity: 'rare', cost: 2, text: '방어를 얻을 때마다 상대에게 피해 7', play: (c) => c.op({ k: 'power', p: 'juggernaut', n: 7 }) });
card({ id: 'Limit Break', type: 'Skill', rarity: 'rare', cost: 1, text: '힘 2배', play: (c) => c.op({ k: 'multStr', mul: 2 }) });
card({
  id: 'Offering', type: 'Skill', rarity: 'rare', cost: 0, exhaust: true, text: 'HP 6 소모(상대 점수 +6), 에너지 +2, 드로우 5. 소멸',
  play: (c) => { c.loseHp(6); c.gainEnergy(2); c.draw(5); },
});

/** 규칙과 맞지 않아 뺀 카드 (docs/card-exclusions.md) */
export const EXCLUDED = ['Feed', 'Reaper', 'Searing Blow', 'Armaments'];
export const BASIC_CARDS = ['Strike', 'Defend', 'Bash'];

export const CARDS: Record<string, CardDef> = {};
for (const d of list) {
  CARDS[d.id] = { ...d, inPool: d.inPool ?? true };
}

export function getCard(id: string): CardDef {
  const c = CARDS[id];
  if (!c) throw new Error(`unknown card ${id}`);
  return c;
}

/** 화면에 보이는 한국어 이름 (내부 id·이미지 파일명은 영어 그대로) */
export const CARD_NAMES_KO: Record<string, string> = {
  "Strike": "타격",
  "Defend": "수비",
  "Bash": "강타",
  "Wound": "상처",
  "Dazed": "현기증",
  "Burn": "화상",
  "Anger": "분노",
  "Body Slam": "몸통 박치기",
  "Clash": "격돌",
  "Cleave": "가르기",
  "Clothesline": "목 후려치기",
  "Flex": "힘주기",
  "Havoc": "대혼란",
  "Headbutt": "박치기",
  "Heavy Blade": "육중한 칼날",
  "Iron Wave": "강철 파도",
  "Perfected Strike": "완벽한 타격",
  "Pommel Strike": "자루 타격",
  "Shrug It Off": "털어내기",
  "Sword Boomerang": "부메랑 검",
  "Thunderclap": "천둥소리",
  "True Grit": "굳은 의지",
  "Twin Strike": "이중 타격",
  "Warcry": "함성",
  "Wild Strike": "거친 타격",
  "Battle Trance": "전투 무아지경",
  "Blood for Blood": "피에는 피",
  "Bloodletting": "사혈",
  "Burning Pact": "불타는 계약",
  "Carnage": "대학살",
  "Combust": "연소",
  "Dark Embrace": "어둠의 포옹",
  "Disarm": "무장 해제",
  "Dropkick": "드롭킥",
  "Dual Wield": "쌍수 무기",
  "Entrench": "참호",
  "Evolve": "진화",
  "Feel No Pain": "무통",
  "Fire Breathing": "불꽃 숨결",
  "Flame Barrier": "화염 장벽",
  "Ghostly Armor": "유령 갑옷",
  "Hemokinesis": "혈류 조종",
  "Infernal Blade": "지옥의 칼날",
  "Inflame": "발화",
  "Intimidate": "위협",
  "Metallicize": "금속화",
  "Power Through": "밀어붙이기",
  "Pummel": "연타",
  "Rage": "격노",
  "Rampage": "광란",
  "Reckless Charge": "무모한 돌진",
  "Rupture": "파열",
  "Second Wind": "재충전",
  "Seeing Red": "격분",
  "Sentinel": "파수꾼",
  "Sever Soul": "영혼 절단",
  "Shockwave": "충격파",
  "Spot Weakness": "약점 포착",
  "Uppercut": "어퍼컷",
  "Whirlwind": "소용돌이",
  "Barricade": "바리케이드",
  "Berserk": "광전사",
  "Bludgeon": "몽둥이질",
  "Brutality": "잔혹함",
  "Corruption": "타락",
  "Demon Form": "악마 형상",
  "Double Tap": "연속 공격",
  "Exhume": "발굴",
  "Fiend Fire": "악마의 불길",
  "Immolate": "제물",
  "Impervious": "철벽",
  "Juggernaut": "저거너트",
  "Limit Break": "한계 돌파",
  "Offering": "공물"
};

export function cardName(id: string): string {
  return CARD_NAMES_KO[id] ?? id;
}

export const POOL_CARD_IDS = Object.values(CARDS)
  .filter((c) => c.inPool)
  .map((c) => c.id);
