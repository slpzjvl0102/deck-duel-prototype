export type PID = 0 | 1;
export const other = (p: PID): PID => (p === 0 ? 1 : 0);

export type CardType = 'Attack' | 'Skill' | 'Power' | 'Status';
export type Rarity = 'basic' | 'common' | 'uncommon' | 'rare' | 'status';

/** 결산 때 계산하는 전투 수치 효과. who는 카드를 쓴 쪽 기준. */
export type Op =
  | { k: 'attack'; base: number; hits: number; strMul?: number }
  | { k: 'bodySlam' }
  | { k: 'thorns'; amount: number; to: 'self' | 'opp' } // 힘·약화·취약 영향 없는 피해
  | { k: 'block'; amount: number }
  | { k: 'doubleBlock' }
  | { k: 'status'; who: 'self' | 'opp'; s: 'vuln' | 'weak'; n: number }
  | { k: 'str'; who: 'self' | 'opp'; n: number }
  | { k: 'tempStr'; n: number }
  | { k: 'multStr'; mul: number }
  | { k: 'hpLoss'; n: number }
  | { k: 'power'; p: 'metallicize' | 'combust' | 'demonForm' | 'juggernaut' | 'barricade' | 'rupture'; n: number }
  | { k: 'flameBarrier'; n: number }
  | { k: 'condStr'; n: number; cond: 'oppUsedAttack' }
  | { k: 'check'; cond: 'oppVuln'; rewardId: string };

export interface CardInst {
  uid: number;
  defId: string;
  /** Rampage처럼 판 동안 쌓이는 값 */
  bonus?: number;
}

export interface FlowPowers {
  corruption: boolean;
  darkEmbrace: number;
  evolve: number;
  feelNoPain: number;
  fireBreathing: number;
  berserk: number;
  brutality: number;
}

/** 손패·더미 등 카드 흐름 상태. 플레이어 본인만 본다. 턴 사이에 유지된다. */
export interface PlayerFlow {
  cards: Record<number, CardInst>;
  draw: number[]; // 끝이 맨 위
  hand: number[];
  discard: number[];
  exhaust: number[];
  powers: FlowPowers;
  /** Blood for Blood용: HP를 잃은 횟수 */
  hpLossCount: number;
  nextUid: number;
}

export interface Side {
  score: number;
  block: number;
  str: number;
  vuln: number;
  weak: number;
  metallicize: number;
  combust: number;
  demonForm: number;
  juggernaut: number;
  barricade: boolean;
  rupture: number;
  flameBarrier: number;
  tempStr: number;
  /** 이번 턴 받은 피해 합 (결산 끝에 방어와 상쇄) */
  incoming: number;
}

export interface Combat {
  sides: [Side, Side];
}

export interface ChoiceReq {
  prompt: string;
  from: 'hand' | 'discard' | 'exhaust';
  options: number[];
  min: number;
  max: number;
}

export interface ActionInput {
  uid: number;
  /** 카드가 요구한 선택에 대한 답 (순서대로) */
  choices: number[][];
}

export interface Reward {
  id: string;
  energy: number;
  drawn: number[];
  cond: 'oppVuln';
}

export interface ActionRecord {
  uid: number;
  defId: string;
  cost: number;
  energyGained: number;
  ops: Op[];
  /** 이 행동으로 실제 쓰인 카드 타입 (Havoc·Double Tap 포함) */
  playedTypes: CardType[];
  /** 이 행동 중 다른 카드 효과로 사용된 카드 (Havoc) */
  subPlays: string[];
  rewards: Reward[];
}

export interface SettleEvent {
  pid: PID;
  src: string; // 카드 id 또는 'turnStart' / 'turnEnd' / 'score'
  kind:
    | 'play'
    | 'damage'
    | 'block'
    | 'status'
    | 'str'
    | 'hpLoss'
    | 'power'
    | 'condFail'
    | 'condOk'
    | 'score'
    | 'cancel';
  target?: PID;
  amount?: number;
  text: string;
  /** 'play' 이벤트에서 몇 번째 사용 카드인지 (0부터) */
  order?: number;
}
