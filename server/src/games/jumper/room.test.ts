import { describe, expect, it } from 'vitest';
import type { Quiz } from '@eduquest/shared/platform/quiz';
import { createRoomDirectory } from '../../platform/rooms.js';
import { createRoom, deleteRoom, getRoom, getRoomStatus } from './room.js';

const quiz: Quiz = {
  id: 'quiz-1',
  title: 'Test quiz',
  questions: [{ text: 'Q1', choices: ['a', 'b', 'c', 'd'], correctIndex: 0, seconds: 10 }]
};

describe('Jumper rooms in the platform directory', () => {
  it("registers each new room under gameId 'jumper' with its code, invite link and quiz", () => {
    const directory = createRoomDirectory({ baseUrl: 'http://client' });
    const room = createRoom(directory, { quiz });
    try {
      expect(room.inviteLink).toBe(`http://client/join/${room.code}`);
      expect(directory.get(room.code)).toEqual({
        code: room.code,
        inviteLink: room.inviteLink,
        gameId: 'jumper',
        sessionRef: room.code,
        quizId: 'quiz-1'
      });
    } finally {
      deleteRoom(directory, room.code);
    }
  });

  it('removes the directory entry together with the Jumper room', () => {
    const directory = createRoomDirectory();
    const room = createRoom(directory, { quiz });
    deleteRoom(directory, room.code);
    expect(getRoom(room.code)).toBeNull();
    expect(directory.get(room.code)).toBeUndefined();
  });

  it('maps match phases to platform room status', () => {
    const directory = createRoomDirectory();
    const room = createRoom(directory, { quiz });
    try {
      expect(getRoomStatus(room.code)).toBe('lobby');
      for (const phase of ['climbing', 'frozen', 'results'] as const) {
        room.status = phase;
        expect(getRoomStatus(room.code)).toBe('playing');
      }
      room.status = 'ended';
      expect(getRoomStatus(room.code)).toBe('ended');
    } finally {
      deleteRoom(directory, room.code);
    }
    expect(getRoomStatus(room.code)).toBeUndefined();
  });
});
