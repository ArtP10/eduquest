import { Component } from '@angular/core';
import { Lobby } from '../lobby/lobby';

/**
 * Platform entry screen at `/`: the lobby's create/join form. Once a room is
 * created or joined the user is taken to that game's lazy route (see
 * core/games.ts); while a room is active, `/` redirects back into it
 * (see core/room-guards.ts), so Home never bundles any game code.
 */
@Component({
  selector: 'app-home',
  imports: [Lobby],
  templateUrl: './home.html',
  styleUrl: './home.scss'
})
export class Home {}
