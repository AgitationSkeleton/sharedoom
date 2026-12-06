//
// [sharedoom] Obituaries in multiplayer, and the message priority that keeps
// them and CTF announcements on the message line (sd_obit.c), after Doom 64
// Splitscreen's killfeed (mp_main.c MP_Obituary, MP_MessageLocked) by Vio.
//

#ifndef SD_OBIT_H
#define SD_OBIT_H

#include "d_player.h"
#include "p_mobj.h"

// message priorities: a higher one isn't replaced by a lower one while it shows
enum { SD_MSG_NORMAL, SD_MSG_OBIT, SD_MSG_CTF };

// hooks (each called from one spot, marked [sharedoom] there)
void SD_Obituary(mobj_t *target, mobj_t *inflictor, mobj_t *source, int damage); // P_DamageMobj
void SD_Message(int player, const char *msg, int prio);   // a ranked message (sd_ctf.c Announce)
int  SD_MessageGate(player_t *pl, int shown);              // HU_Ticker, SD_LocalTicker
const char *SD_MessageBrief(const char *msg);              // an obituary's short form, or NULL

#endif
