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

// Stand-ins (-sdstandins): the shell put Doom II's (and registered Doom's) art and sounds into
// a Doom 1 IWAD for the Randomizer or a mutator, so their things work here too: the
// megasphere can be picked up, the shareware game can use the plasma rifle and BFG.
boolean    SD_Standins(void);
boolean    SD_CellWeapons(void);           // the plasma rifle and BFG may be used

// The Randomizer's nightmare monsters: PSX Doom's subtractive blend (r_things.c)
byte      *SD_NightmareMap(void);          // a tranmap for it, built on first use
extern int sd_nightmare_drawn;             // sprites drawn with it (tests)

#endif
