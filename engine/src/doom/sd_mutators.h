//
// [sharedoom] Mutators (sd_mutators.c), after Doom 64 Splitscreen's
// mp_mutator.c by Vio: its list minus Instagib (the Unmaker's, a Doom 64
// weapon). Bits of sd_rules.mutators; one randomizer and one loadout at a
// time (Full beats Item; Rockets beats Super Shotguns beats Slappers).
// Netgames only (deathmatch, team games and co-op), never single player.
//

#ifndef SD_MUTATORS_H
#define SD_MUTATORS_H

#include "d_player.h"
#include "info.h"

#define SD_MUT_ITEMRANDOM  1    // every pickup a random pickup (re-rolled when it respawns)
#define SD_MUT_FULLRANDOM  2    // items, monsters and scenery random; a random weapon on spawn
#define SD_MUT_ROCKETS     4    // Rocket Arena: a launcher with endless rockets, no other weapons
#define SD_MUT_SSG         8    // Super Shotguns: the super shotgun and 20 shells, shells only
#define SD_MUT_SLAPPERS   16    // Slappers Only: fists; weapons are berserk packs

int  SD_Mutators(void);                     // the bits in effect in this game
int  SD_MutatorThing(int type);             // P_SpawnMapThing: the type to spawn instead (-1: none)
int  SD_MutatorRespawn(int type);           // P_RespawnSpecials: re-rolled
int  SD_MutatorDrop(int type);              // P_KillMobj: a monster's dropped item (-1: none)
void SD_MutatorLoadout(player_t *pl);       // P_SpawnPlayer: weapons on every spawn
void SD_MutatorsTicker(void);               // endless ammo
void SD_MutatorsLevelStart(void);           // the level's random numbers
int  SD_MutatorsSave(byte *buf, int max);
int  SD_MutatorsLoad(const byte *buf, int len);

#endif
