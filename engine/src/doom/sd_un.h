//
// [sharedoom] Ultra Nightmare (-sdun with -skill 5): Nightmare, no saving or
// loading, and death sends the player back to the IWAD's first map with a new
// game's inventory. Also the death ghosts the shell fetches from the master
// server: drawn at their spots as translucent dead status-bar faces, with the
// player's name and time above them. Visual only: no thinker, no RNG, nothing
// in the simulation, so demos and the game stay untouched.
//

#ifndef SD_UN_H
#define SD_UN_H

#include "doomtype.h"
#include "d_player.h"
#include "r_defs.h"

boolean SD_UnOn(void);                  // an Ultra Nightmare game is being played
boolean SD_UnReborn(void);              // G_DoReborn: true when it restarted the run
void    SD_UnPlayerDied(player_t *p);   // P_KillMobj: where and when (for the shell)
void    SD_UnLevelStart(void);          // P_SetupLevel: ghosts belong to one map
void    SD_GhostSprites(sector_t *sec); // R_AddSprites: this sector's ghosts
void    SD_GhostNames(void);            // D_Display, after the view: names near the player

#endif
