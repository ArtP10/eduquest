import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { RoomSession } from './room-session.service';

/** On `/`: while a room is active, send the user back into its game route (the room screen used to live at `/`). */
export const redirectToActiveRoom: CanActivateFn = () => {
  const route = inject(RoomSession).activeGameRoute();
  return route ? inject(Router).parseUrl(route) : true;
};

/** On a game route: only reachable while in a room of that game; otherwise back to `/`. */
export function requireActiveRoom(gameId: string): CanActivateFn {
  return () => {
    const session = inject(RoomSession);
    if (session.roomCode() && session.gameId() === gameId) return true;
    return inject(Router).parseUrl('/');
  };
}
