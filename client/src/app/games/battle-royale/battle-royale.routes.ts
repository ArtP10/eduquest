import { Routes } from '@angular/router';
import { BattleRoyaleRoom } from './battle-royale-room';

/** Child routes of the lazy `games/battle-royale` route (see core/games.ts). Phaser and the Colyseus SDK only load here. */
export const BATTLE_ROYALE_ROUTES: Routes = [{ path: '', component: BattleRoyaleRoom }];
