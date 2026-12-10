import { cardName, getCard } from './cards.ts';
import type { Match } from './match.ts';
import type { CardView, MatchView } from './protocol.ts';
import { canPlay, effectiveCost } from './turn.ts';
import type { PID, PlayerFlow } from './types.ts';
import { other } from './types.ts';

function cardView(flow: PlayerFlow, uid: number, playable = false, cost: number | null = null): CardView {
  const inst = flow.cards[uid];
  const def = getCard(inst.defId);
  return { uid, id: def.id, cost: def.cost === -2 ? null : cost ?? (def.cost === -1 ? -1 : def.cost), playable, bonus: inst.bonus };
}

/** 플레이어 한 명에게 보낼 화면 정보. 상대의 손패·더미·예고 수치는 넣지 않는다. */
export function buildView(m: Match, pid: PID, now: number): MatchView {
  const me = m.players[pid];
  const op = m.players[other(pid)];
  const sim = m.sims?.[pid];
  const flow = sim?.flow ?? m.flows?.[pid];
  const opp = other(pid);
  let hand: CardView[] = [];
  let preview: MatchView['me']['preview'] = null;
  if (flow) {
    hand = flow.hand.map((u) => {
      const playable = !!sim && !sim.pending && !me.turnDone && m.phase === 'action' && canPlay(flow, sim.flags, u, sim.energy);
      const cost = getCard(flow.cards[u].defId).cost === -2 ? null : effectiveCost(flow, sim?.flags, u, sim?.energy ?? 0);
      return cardView(flow, u, playable, getCard(flow.cards[u].defId).cost === -1 ? -1 : cost);
    });
  }
  if (sim) {
    const p = sim.predicted.sides;
    preview = {
      attack: p[opp].incoming + p[pid].combust,
      block: p[pid].block + p[pid].metallicize,
      conditional: [...new Set(sim.conditional)],
    };
  }
  const pending = sim?.pending?.req ?? null;
  const pubSide = (i: PID) => {
    const { incoming: _i, ...rest } = (m.phase === 'action' || m.phase === 'augmentPrompt' ? m.turnCombat : m.combat).sides[i];
    return rest;
  };
  const ls = m.lastSettle;
  return {
    matchId: m.id,
    phase: m.phase,
    serverNow: now,
    you: pid,
    nicks: [m.players[0].nick, m.players[1].nick],
    pool: m.poolCards,
    turn: m.turn,
    maxTurns: m.maxTurns,
    priority: m.priority,
    coinPriority: m.log.coinPriority,
    me: {
      augment: me.augment,
      augmentUsed: me.augmentUsed,
      canStealPriority: m.canStealPriority(pid),
      deck: me.deck,
      fillerBasics: me.fillerBasics,
      autoFilled: me.autoFilled,
      ready: me.ready,
      deckDeadline: me.deckDeadline,
      promptAnswered: me.promptAnswer !== null,
      turnDone: me.turnDone,
      hand,
      drawCount: flow?.draw.length ?? 0,
      drawPile: flow ? flow.draw.map((u) => cardView(flow, u)).sort((a, b) => cardName(a.id).localeCompare(cardName(b.id), 'ko')) : [],
      discard: flow ? flow.discard.map((u) => cardView(flow, u)) : [],
      exhaust: flow ? flow.exhaust.map((u) => cardView(flow, u)) : [],
      energy: sim?.energy ?? 0,
      pending,
      pendingCards: pending && flow ? pending.options.map((u) => cardView(flow, u)) : [],
      preview,
      played: sim ? sim.plan.actions.map((a) => a.defId) : [],
    },
    opp: {
      ready: op.ready,
      augmentChosen: op.augment !== null,
      promptAnswered: op.promptAnswer !== null,
      turnDone: op.turnDone,
      deck: m.deckVisibleToOpponent(opp) ? [...op.deck, ...op.fillerBasics] : null,
      augment: m.phase === 'result' ? op.augment : null,
    },
    sides: [pubSide(0), pubSide(1)],
    actionDeadline: m.actionDeadline,
    settle:
      m.phase === 'settle' && ls
        ? { turn: ls.turn, priority: ls.priority, events: ls.events, startEvents: m.log.turns[m.log.turns.length - 1]?.events.slice(0, m.turnStartEvents.length) ?? [] }
        : null,
    result:
      m.phase === 'result'
        ? { winner: m.winner, reason: m.endReason ?? '', decks: [[...m.players[0].deck, ...m.players[0].fillerBasics], [...m.players[1].deck, ...m.players[1].fillerBasics]] }
        : null,
  };
}
