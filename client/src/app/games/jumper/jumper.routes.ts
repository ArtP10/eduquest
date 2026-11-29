import { Routes } from '@angular/router';
import { JumperRoom } from './jumper-room';

/** Child routes of the lazy `games/jumper` route (see core/games.ts). Everything here, Phaser included, lives in a lazy chunk. */
export const JUMPER_ROUTES: Routes = [{ path: '', component: JumperRoom }];
