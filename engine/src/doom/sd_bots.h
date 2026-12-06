//
// [sharedoom] Bots: Vio's Doom 64 splitscreen bots (b_bot.c, GPL-3),
// ported to vanilla Doom. See sd_bots.c.
//
// How they plug in (the whole API):
//   SD_BotsAssign(n)    after playeringame[] is set from the game settings
//                       (n = human players): bots take the next free slots
//                       (sd_rules.bots of them). Every node does the same,
//                       so netgames agree on who is a bot.
//   SD_BotsInit()       at the end of P_SetupLevel: builds the level's
//                       navigation graph.
//   SD_BotTiccmd(p,cmd) in G_Ticker, for each bot slot, replacing the
//                       (empty) network command: the bot's input for this
//                       tic, computed inside the simulation from shared
//                       state only, with the bots' own random numbers
//                       (never P_Random), so netgames stay in sync without
//                       sending bot input and demos are untouched.
//   SD_BotsForget(mo)   from P_RemoveMobj: no bot keeps a removed thing.
//   SD_BotDamage()      from P_DamageMobj: per-skill damage scale.
//

#ifndef SD_BOTS_H
#define SD_BOTS_H

#include "doomdef.h"
#include "d_ticcmd.h"
#include "p_mobj.h"

extern boolean sd_isbot[MAXPLAYERS];
extern int     sd_numbots;

void SD_BotsAssign(int numhumans);
void SD_BotsInit(void);
void SD_BotTiccmd(int player, ticcmd_t *cmd);
void SD_BotsForget(mobj_t *mo);
int  SD_BotDamage(mobj_t *source, int damage);

// Online (sd_online.c): a slot becomes a bot or stops being one mid-level,
// and the bots' state travels in a drop-in joiner's snapshot.
void SD_BotSetSlot(int player, boolean bot);
int  SD_BotsSave(byte *buf, int max);
int  SD_BotsLoad(const byte *buf, int len);

// tests: navigation graph size, switch presses, shots fired per player
extern int sd_botstats[4 + MAXPLAYERS];

// [sharedoom] Screensaver (sd_saver.c): in single player and co-op, bots head
// for the level's exit and press exit switches, and value keys. Off = as before.
extern boolean sd_botexit;
extern int     sd_botexitstat[2];   // exit lines found, tics spent heading for one

#endif
