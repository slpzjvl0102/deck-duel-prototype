import type { ActionRecord, Combat, Op, PID, SettleEvent, Side } from './types.ts';
import { other } from './types.ts';
import { cardName } from './cards.ts';

export function newSide(): Side {
  return {
    score: 0,
    block: 0,
    str: 0,
    vuln: 0,
    weak: 0,
    metallicize: 0,
    combust: 0,
    demonForm: 0,
    juggernaut: 0,
    barricade: false,
    rupture: 0,
    flameBarrier: 0,
    tempStr: 0,
    incoming: 0,
  };
}

export function newCombat(): Combat {
  return { sides: [newSide(), newSide()] };
}

export function cloneCombat(c: Combat): Combat {
  return { sides: [{ ...c.sides[0] }, { ...c.sides[1] }] };
}

export interface ResolveEnv {
  /** 상대가 이번 턴 Attack을 썼는지. undefined면 아직 모름(예고 계산). */
  oppUsedAttack?: boolean;
  /** 예고 계산이면 true: 조건 검사를 하지 않고 조건부 목록에만 적는다. */
  preview: boolean;
  invalid: { pid: PID; rewardId: string }[];
  conditional: string[];
  events: SettleEvent[];
}

const STATUS_KO = { vuln: '취약', weak: '약화' } as const;

export function attackDamage(atk: Side, def: Side, base: number, strMul = 1): number {
  let d = base + atk.str * strMul;
  if (atk.weak > 0) d *= 0.75;
  if (def.vuln > 0) d *= 1.5;
  return Math.max(0, Math.floor(d));
}

function gainBlock(c: Combat, pid: PID, amount: number, src: string, env: ResolveEnv) {
  const s = c.sides[pid];
  const t = c.sides[other(pid)];
  s.block += amount;
  env.events.push({ pid, src, kind: 'block', target: pid, amount, text: `방어 +${amount}` });
  if (s.juggernaut > 0 && amount > 0) {
    t.incoming += s.juggernaut;
    env.events.push({ pid, src: 'Juggernaut', kind: 'damage', target: other(pid), amount: s.juggernaut, text: `Juggernaut 피해 ${s.juggernaut}` });
  }
}

function loseHp(c: Combat, pid: PID, n: number, src: string, env: ResolveEnv) {
  const s = c.sides[pid];
  c.sides[other(pid)].score += n;
  env.events.push({ pid, src, kind: 'hpLoss', target: other(pid), amount: n, text: `HP 소모 ${n} → 상대 점수 +${n}` });
  if (s.rupture > 0) {
    s.str += s.rupture;
    env.events.push({ pid, src: 'Rupture', kind: 'str', target: pid, amount: s.rupture, text: `힘 +${s.rupture}` });
  }
}

export function resolveOp(c: Combat, pid: PID, op: Op, src: string, env: ResolveEnv) {
  const s = c.sides[pid];
  const opp = other(pid);
  const t = c.sides[opp];
  switch (op.k) {
    case 'attack':
    case 'bodySlam': {
      const base = op.k === 'attack' ? op.base : s.block;
      const hits = op.k === 'attack' ? op.hits : 1;
      const strMul = op.k === 'attack' ? op.strMul ?? 1 : 1;
      for (let i = 0; i < hits; i++) {
        const d = attackDamage(s, t, base, strMul);
        t.incoming += d;
        env.events.push({ pid, src, kind: 'damage', target: opp, amount: d, text: `피해 ${d}` });
        if (t.flameBarrier > 0) {
          s.incoming += t.flameBarrier;
          env.events.push({ pid: opp, src: 'Flame Barrier', kind: 'damage', target: pid, amount: t.flameBarrier, text: `반격 피해 ${t.flameBarrier}` });
        }
      }
      break;
    }
    case 'thorns': {
      const target = op.to === 'self' ? pid : opp;
      c.sides[target].incoming += op.amount;
      env.events.push({ pid, src, kind: 'damage', target, amount: op.amount, text: `피해 ${op.amount}` });
      break;
    }
    case 'block':
      gainBlock(c, pid, op.amount, src, env);
      break;
    case 'doubleBlock':
      gainBlock(c, pid, s.block, src, env);
      break;
    case 'status': {
      const target = op.who === 'self' ? pid : opp;
      c.sides[target][op.s] += op.n;
      env.events.push({ pid, src, kind: 'status', target, amount: op.n, text: `${STATUS_KO[op.s]} ${op.n}` });
      break;
    }
    case 'str': {
      const target = op.who === 'self' ? pid : opp;
      c.sides[target].str += op.n;
      env.events.push({ pid, src, kind: 'str', target, amount: op.n, text: `힘 ${op.n >= 0 ? '+' : ''}${op.n}` });
      break;
    }
    case 'tempStr':
      s.str += op.n;
      s.tempStr += op.n;
      env.events.push({ pid, src, kind: 'str', target: pid, amount: op.n, text: `힘 +${op.n} (이번 턴)` });
      break;
    case 'multStr': {
      const gain = s.str * (op.mul - 1);
      s.str += gain;
      env.events.push({ pid, src, kind: 'str', target: pid, amount: gain, text: `힘 ×${op.mul}` });
      break;
    }
    case 'hpLoss':
      loseHp(c, pid, op.n, src, env);
      break;
    case 'power':
      if (op.p === 'barricade') s.barricade = true;
      else s[op.p] += op.n;
      env.events.push({ pid, src, kind: 'power', target: pid, amount: op.n, text: `${cardName(src)} 발동` });
      break;
    case 'flameBarrier':
      s.flameBarrier += op.n;
      env.events.push({ pid, src, kind: 'power', target: pid, amount: op.n, text: `반격 ${op.n}` });
      break;
    case 'condStr':
      if (env.oppUsedAttack === undefined) {
        env.conditional.push(`${cardName(src)}: 상대가 공격 카드를 쓰면 힘 +${op.n}`);
      } else if (env.oppUsedAttack) {
        s.str += op.n;
        env.events.push({ pid, src, kind: 'condOk', target: pid, amount: op.n, text: `조건 충족: 힘 +${op.n}` });
      } else {
        env.events.push({ pid, src, kind: 'condFail', target: pid, text: '조건 불충족 (상대가 공격 카드를 쓰지 않음)' });
      }
      break;
    case 'check':
      if (env.preview) {
        env.conditional.push(`${cardName(src)}: 보상은 상대가 취약일 때만 유지`);
      } else if (t.vuln > 0) {
        env.events.push({ pid, src, kind: 'condOk', target: pid, text: '보상 조건 유지 (상대 취약)' });
      } else {
        env.events.push({ pid, src, kind: 'condFail', target: pid, text: '보상 조건 무효 (상대 취약 아님)' });
        env.invalid.push({ pid, rewardId: op.rewardId });
      }
      break;
  }
}

export interface TurnPlan {
  startOps: { src: string; op: Op }[];
  actions: ActionRecord[];
  endOps: { src: string; op: Op }[];
}

export const EMPTY_PLAN: TurnPlan = { startOps: [], actions: [], endOps: [] };

/** 턴 시작 시 공개적으로 적용되는 전투 효과 (Demon Form). */
export function applyTurnStart(c: Combat, events: SettleEvent[]) {
  for (const pid of [0, 1] as PID[]) {
    const s = c.sides[pid];
    if (s.demonForm > 0) {
      s.str += s.demonForm;
      events.push({ pid, src: 'Demon Form', kind: 'str', target: pid, amount: s.demonForm, text: `힘 +${s.demonForm}` });
    }
  }
}

export interface SettleResult {
  combat: Combat;
  events: SettleEvent[];
  invalid: { pid: PID; rewardId: string }[];
  conditional: string[];
  /** 결산에서 상대가 방어를 넘겨 점수를 얻었는지 (Blood for Blood 셈용) */
  tookDamage: [boolean, boolean];
  gained: [number, number];
}

/**
 * 한 턴의 결산. 같은 순번(n번째 사용 카드)끼리 짝지어 우선권 쪽을 먼저 처리한다.
 * preview=true면 한쪽 행동만 넣고 예고 수치를 계산하는 용도.
 */
export function settle(start: Combat, plans: [TurnPlan, TurnPlan], priority: PID, preview = false): SettleResult {
  const c = cloneCombat(start);
  for (const s of c.sides) s.incoming = 0;
  const env: ResolveEnv = { preview, invalid: [], conditional: [], events: [] };
  const order: PID[] = [priority, other(priority)];
  const usedAttack = plans.map((p) => p.actions.some((a) => a.playedTypes.includes('Attack')));
  const scoreBefore = [c.sides[0].score, c.sides[1].score];

  const run = (pid: PID, src: string, op: Op) => {
    env.oppUsedAttack = preview ? undefined : usedAttack[other(pid)];
    resolveOp(c, pid, op, src, env);
  };

  for (const pid of order) for (const o of plans[pid].startOps) run(pid, o.src, o.op);

  const n = Math.max(plans[0].actions.length, plans[1].actions.length);
  for (let i = 0; i < n; i++) {
    for (const pid of order) {
      const a = plans[pid].actions[i];
      if (!a) continue;
      env.events.push({ pid, src: a.defId, kind: 'play', text: `${cardName(a.defId)} 사용`, order: i });
      for (const op of a.ops) run(pid, a.defId, op);
    }
  }

  // 턴 종료 효과: 모든 카드 처리 뒤, 점수 계산 전
  for (const pid of order) {
    const s = c.sides[pid];
    if (s.metallicize > 0) run(pid, 'Metallicize', { k: 'block', amount: s.metallicize });
    if (s.combust > 0) {
      run(pid, 'Combust', { k: 'hpLoss', n: 1 });
      run(pid, 'Combust', { k: 'thorns', amount: s.combust, to: 'opp' });
    }
    for (const o of plans[pid].endOps) run(pid, o.src, o.op);
  }

  const tookDamage: [boolean, boolean] = [false, false];
  for (const pid of order) {
    const s = c.sides[pid];
    const net = Math.max(0, s.incoming - s.block);
    c.sides[other(pid)].score += net;
    tookDamage[pid] = net > 0;
    env.events.push({
      pid: other(pid),
      src: 'score',
      kind: 'score',
      target: other(pid),
      amount: net,
      text: `받은 피해 ${s.incoming} − 방어 ${s.block} = ${net}점`,
    });
  }
  for (const s of c.sides) {
    const left = Math.max(0, s.block - s.incoming);
    s.block = s.barricade ? left : 0;
    s.incoming = 0;
    s.str -= s.tempStr;
    s.tempStr = 0;
    s.flameBarrier = 0;
    if (s.vuln > 0) s.vuln--;
    if (s.weak > 0) s.weak--;
  }
  const gained: [number, number] = [c.sides[0].score - scoreBefore[0], c.sides[1].score - scoreBefore[1]];
  return { combat: c, events: env.events, invalid: env.invalid, conditional: env.conditional, tookDamage, gained };
}
