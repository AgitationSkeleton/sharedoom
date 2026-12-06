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

#else

#define sd_online false

#endif

#endif
