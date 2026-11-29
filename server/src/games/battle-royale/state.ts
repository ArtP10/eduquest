import { schema, t, type SchemaType } from '@colyseus/schema';

// Uses the decorator-free `schema()` builder on purpose: the `@type()`
// decorators need `experimentalDecorators` + `useDefineForClassFields: false`,
// which the server tsconfig (ES2022 target, define semantics) doesn't use.

/** Spike state: just enough to prove sync and expose the room code. Gameplay fields come in task 3.1. */
export const BattleRoyaleState = schema(
  {
    /** Platform room code (human-facing), set on create. */
    code: t.string(),
    status: t.string().default('lobby'),
    playerCount: t.number().default(0)
  },
  'BattleRoyaleState'
);
export type BattleRoyaleState = SchemaType<typeof BattleRoyaleState>;
