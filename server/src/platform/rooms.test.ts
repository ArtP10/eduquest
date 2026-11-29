import { describe, expect, it, vi } from 'vitest';
import { createRoomDirectory } from './rooms.js';

describe('RoomDirectory', () => {
  it('generates 6-char codes from the unambiguous alphabet', () => {
    const directory = createRoomDirectory();
    for (let i = 0; i < 200; i++) {
      expect(directory.generateCode()).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    }
  });

  it('never generates a code that is already registered', async () => {
    const crypto = (await import('node:crypto')).default;
    const directory = createRoomDirectory();
    directory.register({ code: 'AAAAAA', inviteLink: '/join/AAAAAA', gameId: 'jumper', sessionRef: 'AAAAAA' });
    // First six draws spell the taken code AAAAAA, the next six spell BBBBBB.
    let draws = 0;
    const spy = vi
      .spyOn(crypto, 'randomInt')
      .mockImplementation(((max: number) => (++draws <= 6 ? 0 : 1) % max) as typeof crypto.randomInt);
    try {
      expect(directory.generateCode()).toBe('BBBBBB');
    } finally {
      spy.mockRestore();
    }
  });

  it('registers, resolves and removes entries', () => {
    const directory = createRoomDirectory({ baseUrl: 'http://client' });
    const entry = { code: 'ABC234', inviteLink: 'http://client/join/ABC234', gameId: 'jumper', sessionRef: 'ABC234', quizId: 'q1' };
    directory.register(entry);
    expect(directory.get('ABC234')).toEqual(entry);
    directory.remove('ABC234');
    expect(directory.get('ABC234')).toBeUndefined();
  });

  it('rejects registering a code twice', () => {
    const directory = createRoomDirectory();
    const entry = { code: 'ABC234', inviteLink: '/join/ABC234', gameId: 'jumper', sessionRef: 'ABC234' };
    directory.register(entry);
    expect(() => directory.register({ ...entry, gameId: 'other' })).toThrow();
    expect(directory.get('ABC234')?.gameId).toBe('jumper');
  });

  it('builds invite links as `${baseUrl}/join/${code}`', () => {
    expect(createRoomDirectory({ baseUrl: 'http://localhost:4200' }).buildInviteLink('XYZ789')).toBe(
      'http://localhost:4200/join/XYZ789'
    );
    expect(createRoomDirectory().buildInviteLink('XYZ789')).toBe('/join/XYZ789');
  });
});
