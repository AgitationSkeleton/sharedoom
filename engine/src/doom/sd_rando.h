//
// [sharedoom] The Randomizer: every thing a map places may become another
// placeable thing, rolled at level load from a seed the shell gives
// (-sdrando <seed>). A port of PsyDoomX's Randomizer.cpp (see sd_rando.c).
// Single player only: never in a netgame, deathmatch, splitscreen or a demo.
//

#ifndef SD_RANDO_H
#define SD_RANDO_H

#include "doomtype.h"
#include "info.h"
#include "p_mobj.h"

boolean    SD_RandoOn(void);               // a Randomizer game is being played
boolean    SD_RandoDmThings(void);         // P_SpawnMapThing: deathmatch-only things take part
void       SD_RandoLevel(void);            // P_SetupLevel, after the things: roll, starting weapon
void       SD_RandoSky(void);              // G_DoLoadLevel, before R_InitSkyMap
int        SD_RandoMusic(int mnum);        // S_Start: another of the game's level tracks
mobjtype_t SD_OrigType(const mobj_t *mo);  // what a thing was placed as (boss specials)
boolean    SD_BossDeathAllowed(const mobj_t *mo); // A_BossDeath: only things placed as a boss
boolean    SD_KeenDieAllowed(const mobj_t *mo);   // A_KeenDie: only things placed as a Keen
void       SD_RandoKilled(mobj_t *target); // P_KillMobj: a rolled thing still owes its special
boolean    SD_NoSaves(void);               // Randomizer or Ultra Nightmare: no saving or loading

boolean    SD_CheckBossEnd(mobjtype_t type); // p_enemy.c: CheckBossEnd for this map

#endif
