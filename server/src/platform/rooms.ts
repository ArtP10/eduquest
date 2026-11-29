import crypto from 'node:crypto';

/**
 * One platform-level room: just enough to resolve a code or invite link to
 * the game that owns it. Players, host, lobby status, quiz and match state
 * are owned by the game (see design.md decision 2) — the platform never
 * reads them.
 */
export interface RoomEntry {
  code: string;
  inviteLink: string;
  gameId: string;
  /** Game-defined session id (e.g. the Jumper room key, or a Colyseus roomId). */
  sessionRef: string;
  quizId?: string;
}

export interface RoomDirectory {
  /** Throws if `entry.code` is already registered. */
  register(entry: RoomEntry): void;
  get(code: string): RoomEntry | undefined;
  remove(code: string): void;
  /** A code not currently registered in this directory. */
  generateCode(): string;
  buildInviteLink(code: string): string;
}

// Unambiguous alphabet (no 0/O/1/I) for typeable room codes.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

export function createRoomDirectory({ baseUrl = '' }: { baseUrl?: string } = {}): RoomDirectory {
  const entries = new Map<string, RoomEntry>();

  return {
    register(entry) {
      if (entries.has(entry.code)) {
        throw new Error(`Room code "${entry.code}" is already registered`);
      }
      entries.set(entry.code, { ...entry });
    },
    get(code) {
      return entries.get(code);
    },
    remove(code) {
      entries.delete(code);
    },
    generateCode() {
      let code: string;
      do {
        code = Array.from({ length: CODE_LENGTH }, () =>
          CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]
        ).join('');
      } while (entries.has(code));
      return code;
    },
    buildInviteLink(code) {
      return `${baseUrl}/join/${code}`;
    }
  };
}
