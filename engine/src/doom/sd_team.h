//
// [sharedoom] Team deathmatch (sd_team.c) and capture the flag (sd_ctf.c),
// after Doom 64 Splitscreen's mp_main.c / mp_ctf.c by Vio.
//
// The rules come from sd_rules (teamplay, ctf, capturelimit, team[]), so
// every node of a netgame plays the same; with the defaults (teamplay 0)
// every hook below does nothing and the game is vanilla.
//
// Teams: up to four (red, blue, green, brown) in team deathmatch, red and
// blue in CTF. Each player slot has a team (sd_rules.team[]); players wear
// their team's colour (the player translations, plus a blue one). A team's
// score is its members' frags (kills of the other teams minus teamkills and
// suicides), or its captures in CTF.
//

#ifndef SD_TEAM_H
#define SD_TEAM_H

#include "d_player.h"
#include "p_mobj.h"

enum { SD_TEAM_RED, SD_TEAM_BLUE, SD_TEAM_GREEN, SD_TEAM_BROWN, SD_NUMTEAMS };

// a free mobj flag bit: wear the blue team translation (r_things.c)
#define SD_MF_TEAMBLUE 0x10000000

boolean SD_Teams(void);                 // a team game is on
boolean SD_CTF(void);                   // ... and it is capture the flag
int     SD_Team(int player);            // the slot's team (CTF: red or blue)
boolean SD_Teammates(int a, int b);     // two different players on one team
int     SD_TeamScore(int team);         // frags, or captures in CTF
int     SD_PlayerScore(int player);     // one player's part of it
boolean SD_TeamPlaying(int team);       // anybody in the game on it
extern int sd_teamhits[2];              // tests: hits on teammates let through (telefrags)
                                        // and stopped (no friendly fire, barrels included)

// hooks (each called from one spot, marked [sharedoom] there)
void    SD_TeamColor(mobj_t *mo, int player);       // P_SpawnPlayer
byte   *SD_TeamBlueTable(void);                     // R_DrawVisSprite (SD_MF_TEAMBLUE)
int     SD_TeamFace(int player);                    // status bar face background
byte   *SD_TeamFaceTranslation(int player);         // ... and its colour translation (NULL: none)
void    SD_TeamFragsBox(player_t *pl, int *frags);  // status bar FRAGS: the team's score
void    SD_TeamKeyBoxes(player_t *pl, int *boxes);  // status bar keys: the carried flag
int     SD_TeamOnMap(player_t *viewer, int other);  // automap: -1 vanilla, -2 hide, else the team
const char *SD_TeamHudText(void);                   // the HUD's team score line (or NULL)
boolean SD_TeamLimit(void);                         // SD_RulesTicker: frag / capture limit
void    SD_TeamsPreThings(void);                    // P_SetupLevel, before P_LoadThings
void    SD_TeamsLevelSetup(void);                   // P_SetupLevel, before the players spawn
void    SD_TeamsTicker(void);                       // every tic (SD_RulesTicker)
int     SD_TeamsSave(byte *buf, int max);           // online snapshot (SD_GameSave)
int     SD_TeamsLoad(const byte *buf, int len);

// capture the flag (sd_ctf.c)
enum { SD_FLAG_HOME, SD_FLAG_CARRIED, SD_FLAG_DROPPED };

typedef struct
{
    int     state;          // SD_FLAG_*
    int     carrier;        // player number while carried, else -1
    int     returntic;      // leveltime when a dropped flag goes home
    fixed_t homex, homey;   // the base
    fixed_t x, y;           // where it is now (for the automap and tests)
} sd_flag_t;

extern sd_flag_t sd_flags[2];
extern int       sd_captures[MAXPLAYERS];

void    SD_CTFLevelSetup(void);                     // bases, team starts, the flags
void    SD_CTFAddStart(const mapthing_t *mt);       // P_SpawnMapThing: a deathmatch start
void    SD_CTFClearStarts(void);                    // P_SetupLevel: a new map
boolean SD_CTFSpawn(int player);                    // G_DeathMatchSpawnPlayer: a team start
boolean SD_CTFTouch(mobj_t *special, mobj_t *toucher); // P_TouchSpecialThing: handled?
void    SD_CTFPlayerDied(player_t *pl);             // drop the flag
void    SD_CTFTicker(void);
int     SD_CTFCarrying(int player);                 // the team of the flag carried + 1, or 0
boolean SD_CTFIsFlag(mobj_t *mo);
int     SD_CTFFlagValue(int player, mobj_t *mo);   // bots: how much a flag is worth
fixed_t SD_CTFFlagFloat(const mobj_t *mo, fixed_t frac); // R_ProjectSprite: drawn this far up
boolean SD_CTFOwnMark(const mobj_t *mo, const player_t *viewer); // R_ProjectSprite: the viewer's own carried flag
int     SD_CTFFlagThings(int t, int *athome);  // tests: things of flag t's type; one at its base?
int     SD_CTFSave(byte *buf, int max);
int     SD_CTFLoad(const byte *buf, int len);

#endif
