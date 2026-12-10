// 덱풀 생성 (기획서 "덱풀 구성 시스템"): 이미 뽑힌 카드와 연관도가 높은 카드의 확률을 조금씩 올린다.
// 조합을 보장하지 않는다: 바닥 가중치 1, 천장 wCap, 묶음 삽입 없음.
import { POOL_CARD_IDS } from './cards.ts';
import { Rng } from './rng.ts';
import synergyData from './data/synergy.json';

export interface PoolConfig {
  size: number;
  alpha: number;
  wCap: number;
  dupDecay: number;
}

export const DEFAULT_POOL_CONFIG: PoolConfig = { size: 36, alpha: 0.5, wCap: 3, dupDecay: 0.8 };

export interface PoolPick {
  card: string;
  /** 뽑힐 때의 가중치와 확률 (로그용) */
  weight: number;
  prob: number;
}

export interface PoolResult {
  seed: number;
  config: PoolConfig;
  synergySource: string;
  picks: PoolPick[];
}

const pairs = (synergyData as { pairs: Record<string, { s: number }> }).pairs;

export function synergy(a: string, b: string): number {
  const k = a < b ? `${a}|${b}` : `${b}|${a}`;
  return pairs[k]?.s ?? 0;
}

export function generatePool(seed: number, config: PoolConfig = DEFAULT_POOL_CONFIG, candidates = POOL_CARD_IDS): PoolResult {
  const rng = new Rng(seed);
  const picks: PoolPick[] = [];
  const count = new Map<string, number>();
  for (let i = 0; i < config.size; i++) {
    const weights = candidates.map((c) => {
      let sum = 0;
      for (const p of picks) if (p.card !== c) sum += synergy(p.card, c);
      const w = Math.min(config.wCap, 1 + config.alpha * sum);
      return w * Math.pow(config.dupDecay, count.get(c) ?? 0);
    });
    const total = weights.reduce((a, b) => a + b, 0);
    let r = rng.next() * total;
    let idx = 0;
    for (; idx < weights.length - 1; idx++) {
      r -= weights[idx];
      if (r < 0) break;
    }
    const card = candidates[idx];
    picks.push({ card, weight: weights[idx], prob: weights[idx] / total });
    count.set(card, (count.get(card) ?? 0) + 1);
  }
  return { seed, config, synergySource: (synergyData as { source: string }).source, picks };
}

/** 같은 카드를 묶어 장수로 센다 */
export function poolCounts(pool: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of pool) m.set(c, (m.get(c) ?? 0) + 1);
  return m;
}
