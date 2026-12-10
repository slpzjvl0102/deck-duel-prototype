// 서버 ↔ 클라이언트 메시지
import type { AugmentId } from './match.ts';
import type { ChoiceReq, PID, SettleEvent, Side } from './types.ts';

export type ClientMsg =
  | { t: 'queue'; nick: string }
  | { t: 'cancelQueue' }
  | { t: 'augment'; id: AugmentId }
  | { t: 'deck'; cards: string[] }
  | { t: 'ready'; ready: boolean }
  | { t: 'prompt'; use: boolean }
  | { t: 'play'; uid: number }
  | { t: 'choose'; picks: number[] }
  | { t: 'endTurn' }
  | { t: 'animDone' }
  | { t: 'leave' };

export interface CardView {
  uid: number;
  id: string;
  cost: number | null; // null = 사용 불가
  playable: boolean;
  bonus?: number;
}

export interface PublicSide extends Omit<Side, 'incoming'> {}

export interface MatchView {
  matchId: string;
  phase: 'prep' | 'augmentPrompt' | 'action' | 'settle' | 'result';
  serverNow: number;
  you: PID;
  nicks: [string, string];
  pool: string[];
  turn: number;
  maxTurns: number;
  priority: PID;
  coinPriority: PID | null;
  me: {
    augment: AugmentId | null;
    augmentUsed: boolean;
    canStealPriority: boolean;
    deck: string[];
    fillerBasics: string[];
    autoFilled: string[];
    ready: boolean;
    deckDeadline: number | null;
    promptAnswered: boolean;
    turnDone: boolean;
    hand: CardView[];
    drawCount: number;
    /** 뽑을 더미 내용. 뽑는 순서가 드러나지 않게 정렬해서 보낸다 */
    drawPile: CardView[];
    discard: CardView[];
    exhaust: CardView[];
    energy: number;
    pending: ChoiceReq | null;
    pendingCards: CardView[];
    preview: { attack: number; block: number; conditional: string[] } | null;
    played: string[];
  };
  opp: {
    ready: boolean;
    augmentChosen: boolean;
    promptAnswered: boolean;
    turnDone: boolean;
    deck: string[] | null; // null = 숨김
    augment: AugmentId | null; // 판이 끝난 뒤에만 공개
  };
  sides: [PublicSide, PublicSide];
  actionDeadline: number;
  settle: { turn: number; priority: PID; events: SettleEvent[]; startEvents: SettleEvent[] } | null;
  result: { winner: PID | null; reason: string; decks: [string[], string[]] } | null;
}

export type ServerMsg =
  | { t: 'queued'; since: number }
  | { t: 'idle' }
  | { t: 'matched'; nicks: [string, string]; you: PID; startsAt: number }
  | { t: 'view'; view: MatchView }
  | { t: 'error'; msg: string };
