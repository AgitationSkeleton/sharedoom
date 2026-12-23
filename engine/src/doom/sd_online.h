//
// [sharedoom] Online games through the web shell's room: the lockstep, slot
// changes during a game (drop-in, bots), snapshots for drop-in joiners, and
// chat on the HUD. See sd_online.c for the protocol.
//

#ifndef SD_ONLINE_H
#define SD_ONLINE_H

#include "doomtype.h"

#ifdef __EMSCRIPTEN__

extern boolean sd_online;          // an online game (-sdnet host|join)

void SD_OnlineFromArgs(void);      // D_ConnectNetGame, after SD_LocalFromArgs
void SD_OnlineSettings(void);      // end of LoadGameSettings: slots, players

struct player_s;
unsigned SD_OnlineTurnAhead(const struct player_s *player);   // R_SetupFrame: angle_t
boolean SD_OnlineOwnView(const struct player_s *player, unsigned *ahead); // R_SetupFrame, interpolated

extern boolean sd_predicting;      // own moves run for a frame: no pickups, lines, sounds
void SD_PredictBegin(void);        // around D_Display: own moves ahead of the host
void SD_PredictEnd(void);
boolean SD_Predicted(const struct player_s *player);
void SD_PredictView(const struct player_s *player, fixed_t *x, fixed_t *y); // R_SetupFrame: a correction fading out
boolean SD_OnlineShotHeard(void *origin, int sfx);   // S_StartSound: a shot's sound played ahead already
struct mobj_s;
void SD_UnlagBegin(struct player_s *pl);   // p_pspr.c: around a player's hitscan or melee attack,
void SD_UnlagEnd(void);                    // the others where its ticcmd saw them (unlagged)
void SD_UnlagHit(struct mobj_s *shooter, struct mobj_s *th, fixed_t *x, fixed_t *y, fixed_t *z); // PTR_ShootTraverse

#else

#define sd_online false
#define sd_predicting false
#define SD_UnlagBegin(pl) ((void) 0)
#define SD_UnlagEnd() ((void) 0)
#define SD_UnlagHit(a, b, x, y, z) ((void) 0)

#endif

#endif
