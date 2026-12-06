// ============================================================================
// ALLYBOT 7-MINIGAME PURE ENGINE SUITE — UNIFIED REGISTRY & BARREL EXPORTS
// Pure TypeScript ESM — Zero External Dependencies
// ============================================================================

export * from './types.js';
export * from './wordle.js';
export * from './lms-quiz.js';
export * from './blackjack.js';
export * from './uno.js';
export * from './cash-and-guns.js';
export * from './ludo.js';
export * from './werewolf.js';

import type { BaseGameAction, GameEngine } from './types.js';
import { WordleEngine } from './wordle.js';
import { LmsQuizEngine } from './lms-quiz.js';
import { BlackjackEngine } from './blackjack.js';
import { UnoEngine } from './uno.js';
import { CashAndGunsEngine } from './cash-and-guns.js';
import { LudoEngine } from './ludo.js';
import { WerewolfEngine } from './werewolf.js';

export type ArcadeGameType =
  | 'wordle'
  | 'lms_quiz'
  | 'blackjack'
  | 'uno'
  | 'cash_and_guns'
  | 'ludo'
  | 'werewolf';

export interface ArcadeEngineMap {
  readonly wordle: WordleEngine;
  readonly lms_quiz: LmsQuizEngine;
  readonly blackjack: BlackjackEngine;
  readonly uno: UnoEngine;
  readonly cash_and_guns: CashAndGunsEngine;
  readonly ludo: LudoEngine;
  readonly werewolf: WerewolfEngine;
}

export function createArcadeEngineRegistry(): ArcadeEngineMap {
  return {
    wordle: new WordleEngine(),
    lms_quiz: new LmsQuizEngine(),
    blackjack: new BlackjackEngine(),
    uno: new UnoEngine(),
    cash_and_guns: new CashAndGunsEngine(),
    ludo: new LudoEngine(),
    werewolf: new WerewolfEngine(),
  };
}

export function createAllArcadeEngines(): GameEngine<any, BaseGameAction>[] {
  const reg = createArcadeEngineRegistry();
  return [
    reg.wordle,
    reg.lms_quiz,
    reg.blackjack,
    reg.uno,
    reg.cash_and_guns,
    reg.ludo,
    reg.werewolf,
  ];
}
