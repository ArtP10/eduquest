// Colyseus message and HTTP contract of the battle royale game, shared between
// the server and the client. Synced room state (players, chests, zone) is NOT
// described here: it travels through @colyseus/schema and its classes stay
// server-side. Only the private, per-player messages and the result shape live
// here, so the correct answer of a chest question can never leak into a type
// the client receives.

/** Colyseus room type name registered by the server (`client.create(...)`). */
export const BATTLE_ROYALE_ROOM_NAME = 'battle_royale';

/**
 * Path prefix under which the battle royale owns its HTTP and WebSocket traffic
 * on the shared server: the Colyseus SDK endpoint is `${serverUrl}${prefix}`
 * (matchmaking at `${prefix}/matchmake/*`, room sockets at
 * `${prefix}/{processId}/{roomId}`) and the code resolver at
 * `${prefix}/rooms/:code`.
 */
export const BATTLE_ROYALE_HTTP_PREFIX = '/games/battle-royale';

/** Message type names, so both sides agree on the strings. */
export const BR_MESSAGE = {
  // client -> server
  /** Host only, in the lobby, with at least the minimum players. No payload. */
  start: 'start',
  move: 'move',
  attack: 'attack',
  useItem: 'useItem',
  openChest: 'openChest',
  answer: 'answer',
  // server -> client (private)
  question: 'question',
  chestResult: 'chestResult',
  rejected: 'rejected'
} as const;

export type BrMessageType = (typeof BR_MESSAGE)[keyof typeof BR_MESSAGE];

// --- Join / create ---

/** Options passed to `client.create`/`client.joinById`. */
export interface BrJoinOptions {
  displayName: string;
  /** Platform access token; omitted for guests. */
  authToken?: string;
}

export interface BrCreateOptions extends BrJoinOptions {
  quizId: string;
}

/**
 * Messages a `create`/`joinById` can be rejected with (the Colyseus
 * `ServerError.message` the SDK rejects with), so the client can map them to UI copy.
 */
export const BR_JOIN_ERROR = {
  displayNameRequired: 'A display name is required.',
  quizRequired: 'A quiz is required.',
  quizNotFound: 'The selected quiz could not be loaded.',
  roomFull: 'Room is full.',
  notInLobby: 'The match has already started.'
} as const;

/** `GET /games/battle-royale/rooms/:code` response. */
export interface BrRoomLookupResponse {
  /** Colyseus room id, for `client.joinById`. */
  roomId: string;
}

// --- Client -> Server inputs (never state) ---

/** Desired movement direction; the server normalizes it and applies its own speed. */
export interface MoveInput {
  x: number;
  y: number;
}

/** Throw a mudball toward an aim direction (normalized server-side). */
export interface AttackInput {
  aimX: number;
  aimY: number;
}

/**
 * Reserved: loot applies immediately in the demo (design §5), so there is no
 * inventory to use yet. Kept so the input surface is complete and stable.
 */
export interface UseItemInput {
  itemId: string;
}

export interface OpenChestRequest {
  chestId: string;
}

export interface AnswerRequest {
  chestId: string;
  choiceIndex: 0 | 1 | 2 | 3;
}

// --- Server -> Client (private to one player) ---

/**
 * A chest question. Deliberately has NO correct index: correctness is
 * resolved server-side only.
 */
export interface QuestionMessage {
  chestId: string;
  text: string;
  choices: [string, string, string, string];
  /** Time limit of this question, from the quiz. */
  seconds: number;
  /** Server epoch ms after which the answer is treated as a timeout. */
  deadline: number;
}

export type LootCategory = 'ammo' | 'health' | 'speed';

export type ChestOutcome = 'loot' | 'wrong' | 'timeout';

export interface ChestResultMessage {
  chestId: string;
  outcome: ChestOutcome;
  /** Present only when `outcome === 'loot'`. */
  loot?: LootCategory;
}

export type RejectReason =
  | 'out-of-range'
  | 'chest-unavailable'
  | 'already-answering'
  | 'not-alive'
  | 'not-playing'
  // `start` rejections
  | 'not-host'
  | 'not-lobby'
  | 'not-enough-players';

export interface RejectedMessage {
  /** The message type that was rejected. */
  type: BrMessageType;
  reason: RejectReason;
}

// --- Results ---

export interface BrPlayerResultStats {
  /** 1 = winner or shared first place in a draw; same-tick knock-outs share a placement. */
  placement: number;
  kills: number;
  survivalMs: number;
  questionsServed: number;
  questionsCorrect: number;
}

export interface BrPlayerResult extends BrPlayerResultStats {
  sessionId: string;
  displayName: string;
  /** Set for logged-in players; undefined for guests. */
  userId?: string;
}

export interface BrMatchResult {
  quizId: string;
  durationMs: number;
  players: BrPlayerResult[];
}
