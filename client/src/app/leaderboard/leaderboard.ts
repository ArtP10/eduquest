import { Component, inject } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { RoomSession } from '../core/room-session.service';
import { PixelIcon } from '../shared/pixel-icon';

@Component({
  selector: 'app-leaderboard',
  imports: [PixelIcon, DecimalPipe],
  templateUrl: './leaderboard.html',
  styleUrl: './leaderboard.scss'
})
export class Leaderboard {
  protected readonly session = inject(RoomSession);
}
