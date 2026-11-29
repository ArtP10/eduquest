import { Component, inject } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
import { PixelIcon } from './shared/pixel-icon';
import { AuthHeader } from './auth/auth-header/auth-header';
import { RoomSession } from './core/room-session.service';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, PixelIcon, AuthHeader],
  templateUrl: './app.html',
  styleUrl: './app.scss'
})
export class App {
  private readonly session = inject(RoomSession);

  protected readonly inActiveMatch = () => !!this.session.roomCode() && this.session.status() === 'playing';
}
