//
// [sharedoom] Game rules for deathmatch / co-op / skirmish: the one shared
// contract between the shell, the rules+bots code and the netcode.
//
// - The shell passes rules on the command line:  -sdrules key=value,key=value
//   (sd_rules.c parses them into sd_rules; unknown keys are ignored).
// - Netgames: the host's sd_rules travel to every node with the game
//   settings, so all nodes simulate the same rules (netcode packs/unpacks
//   the struct with SD_RulesPack / SD_RulesUnpack).
// - Every engine instance starts from SD_RulesDefaults(): nothing from a
//   previous game, demo or mode can leak into the next one.
//
// Defaults reproduce vanilla behaviour exactly (demo compatible).
// Enforcement: sd_game.c (rules), sd_bots.c (bots). Altdeath (deathmatch 2)
// always keeps vanilla's own item rules: no weapon stay, items and powerups
// respawn (after itemrespawntime).
//

#ifndef SD_RULES_H
#define SD_RULES_H

#include "doomtype.h"

// Rules that can apply to deathmatch, co-op, or both.
#define SD_RULE_OFF   0
#define SD_RULE_DM    1
#define SD_RULE_COOP  2
#define SD_RULE_BOTH  3

typedef struct
{
    int fraglimit;          // 0 = none
    int timelimit;          // minutes, 0 = none
    int weaponstay;         // SD_RULE_*; vanilla: co-op and deathmatch 1 (never altdeath)
    int itemrespawn;        // SD_RULE_*; vanilla: off (altdeath always respawns)
    int itemrespawntime;    // seconds (vanilla 30)
    int powerupsrespawn;    // 0/1 (never invulnerability/invisibility)
    int friendlyfire;       // 0/1 co-op and team games (vanilla 1)
    int dmexit;             // 0/1 exits allowed in deathmatch (vanilla 1)
    int suicidefrags;       // 0/1 suicides subtract a frag (vanilla 1)
    int spawnfarthest;      // 0/1 DM respawn at the spot farthest from others
    int spawnprotect;       // seconds of protection after spawning, 0 = off
    int keepkeys;           // 0/1 co-op keeps keys on death
    int bots;               // number of bot players (fill free slots)
    int botskill;           // 0..3 Easy, Normal, Hard, Nightmare
    int maploop;            // 0/1 after the last map of the set, back to the first
    int mapset[40];         // map rotation (MAPxx numbers or episode*10+map), 0-terminated
    // Teams, CTF and mutators (sd_team.c, sd_ctf.c, sd_mutators.c), after
    // Doom 64 Splitscreen by Vio. Never in a Chocolate game (-sdchoco).
    int teamplay;           // 0/1 team deathmatch (deathmatch games only)
    int ctf;                // 0/1 capture the flag (a team game of red and blue)
    int capturelimit;       // CTF captures that win the map, 0 = none
    int mutators;           // SD_MUT_* bits (sd_mutators.h), 0 = none
    int seed;               // the randomizer mutators' seed (the same on every node)
    int team[4];            // each player slot's team (SD_TEAM_*), "team=0/1/0/1"
} sd_rules_t;

extern sd_rules_t sd_rules;

void SD_RulesDefaults(void);
void SD_RulesFromArgs(void);           // reads -sdrules; call once at startup
int  SD_RulesPack(byte *buf, int max); // for the netcode; returns bytes written
void SD_RulesUnpack(const byte *buf, int len);

#endif
