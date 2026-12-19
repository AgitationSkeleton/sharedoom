//
// [sharedoom] Game rules in play: weapon stay, item respawn, friendly fire,
// exits, suicides, spawn spots and protection, keys, frag and time limits,
// map rotation. The rules themselves (and their defaults, which are vanilla)
// are in sd_rules.c; the reference for their meaning is Doom 64
// Splitscreen's mp_main.c by Vio.
//

#include <stdint.h>
#include <string.h>

#include "doomdef.h"
#include "d_main.h"
#include "doomstat.h"
#include "crispy.h"
#include "m_argv.h"
#include "g_game.h"
#include "p_local.h"
#include "d_loop.h"
#include "m_misc.h"
#include "sd_bots.h"
#include "sd_game.h"
#include "sd_online.h"
#include "sd_rules.h"
#include "sd_team.h"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define SD_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define SD_EXPORT
#endif

extern boolean net_client_connected;
boolean G_CheckSpot(int playernum, mapthing_t *mthing);
void P_SpawnPlayer(mapthing_t *mthing);
extern boolean secretexit;

static boolean spawnprot[MAXPLAYERS];   // invulnerable from spawn protection (not a sphere)
static int     rotnext;                 // next map chosen by the rotation (0 = none)
static int     levelsdone;              // levels finished in this engine instance (tests)
static int     deaths[MAXPLAYERS];      // per level, for the scoreboard only (never read by the game)

// does an SD_RULE_* value apply in this game? (single player: never)
static boolean RuleOn(int rule)
{
    if (!netgame)
        return false;
    return (rule & (deathmatch ? SD_RULE_DM : SD_RULE_COOP)) != 0;
}

// Vanilla: placed weapons stay in every netgame except altdeath.
boolean SD_WeaponStay(void)
{
    return deathmatch != 2 && RuleOn(sd_rules.weaponstay);
}

// Vanilla: items respawn only in altdeath (and Crispy's deathmatch 3).
static boolean AltDeath(void)
{
    return deathmatch == 2 || deathmatch == 3;
}

boolean SD_ItemRespawn(void)
{
    return AltDeath() || RuleOn(sd_rules.itemrespawn);
}

int SD_ItemRespawnTics(void)
{
    return (sd_rules.itemrespawntime > 0 ? sd_rules.itemrespawntime : 30) * TICRATE;
}

static boolean IsPowerup(int type)
{
    switch (type)
    {
    case MT_MISC12: case MT_MEGA: case MT_INV: case MT_MISC13:
    case MT_INS: case MT_MISC14: case MT_MISC15: case MT_MISC16:
        return true;
    }
    return false;
}

// Altdeath respawns everything it queued (vanilla); the item respawn rule
// brings powerups back only with powerupsrespawn, and never invulnerability
// or invisibility (vanilla never queues those two).
boolean SD_ItemMayRespawn(mapthing_t *mthing)
{
    int i;

    if (AltDeath())
        return true;
    for (i = 0; i < NUMMOBJTYPES; i++)
        if (mobjinfo[i].doomednum == mthing->type)
            break;
    if (i < NUMMOBJTYPES && IsPowerup(i))
        return sd_rules.powerupsrespawn && i != MT_INV && i != MT_INS;
    return true;
}

// Co-op and team games without friendly fire: teammates can't hurt each
// other, barrels a teammate set off included (SD_BarrelBlame: the barrel's
// blast counts as the player's), except by telefrag (a teleporting player
// never ends up inside another). One's own damage stays.
boolean SD_DamageAllowed(mobj_t *target, mobj_t *inflictor, mobj_t *source, int damage)
{
    if (sd_rules.friendlyfire || !netgame || (deathmatch && !SD_Teams()))
        return true;
    if (!target->player || !source || !source->player || source->player == target->player)
        return true;
    if (deathmatch && !SD_Teammates(source->player - players, target->player - players))
        return true;
    if (damage >= 1000)
    {
        sd_teamhits[0]++;   // (a count for tests only)
        return true;
    }
    sd_teamhits[1]++;
    return false;
}

// A barrel a player sets off (shot, or caught in another barrel's blast that
// player set off) explodes as that player's: its blast's source (A_Explode:
// the barrel's target) is the player, so the friendly fire rule and the frags
// see who did it. Vanilla only remembers a shooter whose hit the barrel
// survived. Netgames only, never in a demo (single player and demos as
// vanilla).
// A Chocolate Doom server's game (-sdchoco): vanilla game logic only, so every client of the
// server plays the same game: none of ShareDoom's netgame changes (barrels, shared keys).
static boolean SD_ChocoGame(void)
{
    static int choco = -1;
    if (choco < 0)
        choco = M_CheckParm("-sdchoco") > 0;
    return choco;
}

void SD_BarrelBlame(mobj_t *barrel, mobj_t *source)
{
    if (SD_ChocoGame())
        return;
    if (barrel->type == MT_BARREL && source && source->player && netgame && !demoplayback && !demorecording)
        barrel->target = source;
}

// Co-op: a key one player picks up is every player's (each gets it, with a
// short message; the key stays in the map, as vanilla leaves keys in a
// netgame). Game logic, so every node does the same. Not single player, not
// deathmatch, never in a demo.
void SD_ShareCard(player_t *player, int card)
{
    static const char *const names[NUMCARDS] = {
        "blue keycard", "yellow keycard", "red keycard", "blue skull key", "yellow skull key", "red skull key" };
    static char text[MAXPLAYERS][40];
    int p;

    if (!netgame || deathmatch || demoplayback || demorecording || card < 0 || card >= NUMCARDS || SD_ChocoGame())
        return;
    for (p = 0; p < MAXPLAYERS; p++)
    {
        player_t *q = &players[p];
        if (!playeringame[p] || q == player || q->cards[card])
            continue;
        q->cards[card] = true;
        q->bonuscount += 6;         // (p_inter.c BONUSADD: the pickup flash)
        M_snprintf(text[p], sizeof(text[p]), "Your team has the %s.", names[card]);
        q->message = text[p];
    }
}

// A death of one's own making counts against the victim (vanilla) unless
// suicidefrags is off.
boolean SD_CountFrag(player_t *killer, player_t *victim)
{
    return sd_rules.suicidefrags || (killer && killer != victim);
}

boolean SD_ExitAllowed(int special)
{
    if (!deathmatch || sd_rules.dmexit)
        return true;
    return !(special == 11 || special == 51 || special == 52 || special == 124);
}

// Respawn at the deathmatch start farthest from every living opponent. At
// level start (no player has a body yet) the vanilla random pick is kept.
boolean SD_SpawnFarthest(int playernum)
{
    int i, q, best = -1, n = deathmatch_p - deathmatchstarts;
    fixed_t bestd = -1;

    if (!sd_rules.spawnfarthest || !players[playernum].mo || SD_CTF())
        return false;
    for (i = 0; i < n; i++)
    {
        fixed_t x = deathmatchstarts[i].x << FRACBITS, y = deathmatchstarts[i].y << FRACBITS;
        fixed_t near = INT32_MAX;

        if (!P_CheckPosition(players[playernum].mo, x, y))
            continue;
        for (q = 0; q < MAXPLAYERS; q++)
        {
            mobj_t *mo = players[q].mo;
            fixed_t d;
            if (q == playernum || !playeringame[q] || !mo || mo->health <= 0 || SD_Teammates(playernum, q))
                continue;   // (team games: away from the other teams)
            d = P_AproxDistance(mo->x - x, mo->y - y);
            if (d < near)
                near = d;
        }
        if (near == INT32_MAX)
            return false;   // nobody alive to keep away from: random start
        if (near > bestd)
        {
            bestd = near;
            best = i;
        }
    }
    if (best < 0 || !G_CheckSpot(playernum, &deathmatchstarts[best]))
        return false;
    deathmatchstarts[best].type = playernum + 1;
    P_SpawnPlayer(&deathmatchstarts[best]);
    return true;
}

// Invulnerable for a few seconds after every (re)spawn in a netgame; firing
// ends it early (a sphere's own invulnerability is kept).
void SD_SpawnProtect(player_t *p)
{
    int n = p - players;

    spawnprot[n] = false;
    if (!netgame || sd_rules.spawnprotect <= 0 || demoplayback)
        return;
    p->powers[pw_invulnerability] = sd_rules.spawnprotect * TICRATE;
    spawnprot[n] = true;
}

void SD_SpawnProtectEnd(player_t *p)
{
    int n = p - players;

    if (!spawnprot[n])
        return;
    spawnprot[n] = false;
    if (p->powers[pw_invulnerability] <= sd_rules.spawnprotect * TICRATE)
        p->powers[pw_invulnerability] = 0;
}

boolean SD_KeepKeys(void)
{
    return netgame && !deathmatch && sd_rules.keepkeys;
}

// The shell's pause stops time in a game that runs entirely on this machine
// (single player, or a netgame with only local players and bots).
boolean SD_LocalPause(void)
{
    return !net_client_connected && !sd_online;  // [sharedoom] nor an online game
}

// [sharedoom] online snapshot (sd_online.c): the rules' own state, then the
// teams' (CTF flags, captures, the mutators' random numbers)
int SD_GameSave(byte *buf, int max)
{
    const int n = sizeof(spawnprot) + sizeof(int) + sizeof(deaths);
    if (max < n)
        return 0;
    memcpy(buf, spawnprot, sizeof(spawnprot));
    memcpy(buf + sizeof(spawnprot), &rotnext, sizeof(int));
    memcpy(buf + sizeof(spawnprot) + sizeof(int), deaths, sizeof(deaths));
    return n + SD_TeamsSave(buf + n, max - n);
}

int SD_GameLoad(const byte *buf, int len)
{
    const int n = sizeof(spawnprot) + sizeof(int);
    if (len < n)
        return 0;
    memcpy(spawnprot, buf, sizeof(spawnprot));
    memcpy(&rotnext, buf + sizeof(spawnprot), sizeof(int));
    if (len >= n + (int) sizeof(deaths))
        memcpy(deaths, buf + n, sizeof(deaths));
    if (len > n + (int) sizeof(deaths))
        SD_TeamsLoad(buf + n + sizeof(deaths), len - n - sizeof(deaths));
    return len;
}

// Co-op on a map without a start for a bot's slot: give it a free spot next
// to player 1's start (which then serves for its respawns too).
static void CoopBotStarts(void)
{
    static const int offs[8][2] = { { 48, 0 }, { -48, 0 }, { 0, 48 }, { 0, -48 },
                                    { 48, 48 }, { -48, 48 }, { 48, -48 }, { -48, -48 } };
    int p, i, k, q;

    if (deathmatch || !playerstartsingame[0])
        return;
    for (p = 1; p < MAXPLAYERS; p++)
    {
        if (!sd_isbot[p] || players[p].mo || playerstartsingame[p])
            continue;
        for (k = 1; k <= 3; k++)
        {
            for (i = 0; i < 8; i++)
            {
                mapthing_t spot = playerstarts[0];
                fixed_t x, y;
                spot.x += offs[(i + p) & 7][0] * k;
                spot.y += offs[(i + p) & 7][1] * k;
                x = spot.x << FRACBITS;
                y = spot.y << FRACBITS;
                if (R_PointInSubsector(x, y)->sector != R_PointInSubsector(playerstarts[0].x << FRACBITS,
                                                                         playerstarts[0].y << FRACBITS)->sector)
                    continue;
                for (q = 0; q < MAXPLAYERS; q++)
                    if (players[q].mo && P_AproxDistance(players[q].mo->x - x, players[q].mo->y - y) < 40 * FRACUNIT)
                        break;
                if (q < MAXPLAYERS)
                    continue;
                spot.type = p + 1;
                playerstarts[p] = spot;
                playerstartsingame[p] = true;
                P_SpawnPlayer(&spot);
                goto next;
            }
        }
      next:;
    }
}

void SD_PlayerDied(player_t *p)
{
    deaths[p - players]++;
    SD_CTFPlayerDied(p);    // a carrier drops the flag
}

void SD_LevelStart(void)
{
    memset(spawnprot, 0, sizeof(spawnprot));
    memset(deaths, 0, sizeof(deaths));
    if (sd_numbots)
        CoopBotStarts();
    SD_BotsInit();
}

// a player's frag count as the status bar shows it: kills minus suicides
static int Frags(int p)
{
    int i, n = 0;

    for (i = 0; i < MAXPLAYERS; i++)
        n += (i == p) ? -players[p].frags[i] : players[p].frags[i];
    return n;
}

void SD_RulesTicker(void)
{
    int p;

    SD_TeamsTicker();   // CTF flags, endless ammo

    if (gameaction != ga_nothing || demoplayback)
        return;

    if (SD_TeamLimit())
    {
        G_ExitLevel();  // a team's frag or capture limit
        return;
    }

    if (deathmatch && sd_rules.fraglimit > 0 && !SD_Teams())
    {
        for (p = 0; p < MAXPLAYERS; p++)
        {
            if (playeringame[p] && Frags(p) >= sd_rules.fraglimit)
            {
                G_ExitLevel();
                return;
            }
        }
    }

    if (sd_rules.timelimit > 0 && leveltime >= sd_rules.timelimit * 60 * TICRATE)
        G_ExitLevel();
}

// the current map as the rotation names it: MAPxx number or episode*10+map
static int MapNum(void)
{
    return (gamemode == commercial) ? gamemap : gameepisode * 10 + gamemap;
}

// After any exit (or a limit) the next map of the rotation; secret exits too
// (a secret map outside the rotation is never entered). After the last map,
// back to the first with maploop, else the normal progression.
void SD_Rotation(wbstartstruct_t *wm)
{
    int i, n = 0, cur = MapNum(), next = 0;

    levelsdone++;
    rotnext = 0;
    while (n < (int) (sizeof(sd_rules.mapset) / sizeof(int)) && sd_rules.mapset[n])
        n++;
    if (!n)
        return;
    for (i = 0; i < n && sd_rules.mapset[i] != cur; i++)
        ;
    if (i == n)
        next = sd_rules.mapset[0];          // off the rotation: back into it
    else if (i + 1 < n)
        next = sd_rules.mapset[i + 1];
    else if (sd_rules.maploop)
        next = sd_rules.mapset[0];
    if (!next)
        return;

    rotnext = next;
    secretexit = false;
    wm->next = ((gamemode == commercial) ? next : next % 10) - 1;
}

boolean SD_Rotating(void)
{
    return rotnext != 0;
}

void SD_RotationWorldDone(void)
{
    if (rotnext && gamemode != commercial)
        gameepisode = rotnext / 10;
    rotnext = 0;
}

//
// Game and bot state for the shell and tests (see Engine.gameStatus()).
//
static int gstatus[64];

SD_EXPORT int *sharedoom_game_status(void)
{
    int p;

    memset(gstatus, 0, sizeof(gstatus));
    gstatus[0] = gamestate;
    gstatus[1] = gameepisode;
    gstatus[2] = gamemap;
    gstatus[3] = deathmatch;
    gstatus[4] = netgame;
    gstatus[5] = leveltime;
    gstatus[6] = sd_numbots;
    gstatus[7] = levelsdone;
    gstatus[8] = sd_rules.fraglimit;
    gstatus[9] = sd_rules.timelimit;
    gstatus[10] = sd_rules.maploop;
    gstatus[11] = sd_rules.botskill;
    gstatus[12] = sd_botstats[0];   // navigation graph: subsectors
    gstatus[13] = sd_botstats[1];   // ... and edges
    gstatus[14] = sd_botstats[2];   // switch presses by bots
    gstatus[15] = sd_rules.weaponstay | (sd_rules.itemrespawn << 2) | (sd_rules.friendlyfire << 4) |
                  (sd_rules.dmexit << 5) | (sd_rules.suicidefrags << 6) | (sd_rules.spawnfarthest << 7) |
                  (sd_rules.keepkeys << 8) | (sd_rules.powerupsrespawn << 9);
    for (p = 0; p < MAXPLAYERS && p < 4; p++)
    {
        int *s = &gstatus[16 + p * 8];
        mobj_t *mo = players[p].mo;
        s[0] = playeringame[p] | (sd_isbot[p] << 1);
        s[1] = Frags(p);
        s[2] = players[p].health;
        s[3] = players[p].playerstate;
        s[4] = (playeringame[p] && mo) ? mo->x >> FRACBITS : 0;
        s[5] = (playeringame[p] && mo) ? mo->y >> FRACBITS : 0;
        s[6] = sd_botstats[4 + p];  // tics a bot held fire
        s[7] = players[p].readyweapon;
    }
    gstatus[48] = sd_rules.mapset[0];
    {
        extern int sd_wipes;
        gstatus[49] = sd_wipes;     // screen wipes started (d_main.c D_Display)
    }
    gstatus[50] = gamemission;      // (doom2, pack_tnt, pack_plut, pack_nerve, pack_master...: d_mode.h)
    gstatus[51] = gamemode;         // (shareware, registered, commercial, retail)
    gstatus[52] = (crispy->havee1m10 ? 1 : 0) | (crispy->havemap33 ? 2 : 0);   // the Xbox levels (src/wad/xbox.js)
    return gstatus;
}

#ifdef __EMSCRIPTEN__
//
// [sharedoom] The shell's scoreboard (src/shell/scoreboard.js): every
// player's stats, read only. Nothing here changes the game, so demos and
// netgames are untouched.
//
// [0] 1 (layout)  [1] gamestate  [2] deathmatch  [3] netgame  [4] leveltime
// [5] frag limit  [6] time limit (min)  [7] episode  [8] map  [9..11] total
// kills, items, secrets  [12] consoleplayer  [13] local players  [14..17]
// their slots (-1)  [18] commercial  [19] demo playing  [20] level title
// (a pointer to a C string)
// [24 + 16 * p ...] player p: [0] in game [1] bot [2] frags (kills of others
// minus suicides) [3] deaths [4] kills [5] items [6] secrets [7] health
// [8] playerstate [9..12] frags of p against each player [13] alive
// [14] team [15] the flag carried (CTF: 1 red, 2 blue, 0 none)
// Team games: [21] 1 team game, 3 CTF  [22] capture limit  [23] mutators
// [88..91] team scores (frags, or captures)  [92..93] the red and blue
// flags (0 home, 1 carried, 2 dropped)  [94..95] their carriers (-1)
// [96..99] each player's captures
//
const char *HU_SD_Title(void);
static int board[128];

SD_EXPORT int *sharedoom_scoreboard(void)
{
    int p, i;

    memset(board, 0, sizeof(board));
    board[0] = 1;
    board[1] = gamestate;
    board[2] = deathmatch;
    board[3] = netgame;
    board[4] = leveltime;
    board[5] = sd_rules.fraglimit;
    board[6] = sd_rules.timelimit;
    board[7] = gameepisode;
    board[8] = gamemap;
    board[9] = totalkills;
    board[10] = totalitems;
    board[11] = totalsecret;
    board[12] = consoleplayer;
    board[13] = sd_local.count;
    for (i = 0; i < 4; i++)
        board[14 + i] = i < sd_local.count ? sd_local.player[i] : -1;
    board[18] = gamemode == commercial;
    board[19] = demoplayback;
    board[20] = (int) (intptr_t) HU_SD_Title();
    board[21] = SD_Teams() | (SD_CTF() << 1);
    board[22] = sd_rules.capturelimit;
    board[23] = sd_rules.mutators;
    for (i = 0; i < 4; i++)
        board[88 + i] = SD_TeamScore(i);
    for (i = 0; i < 2; i++)
    {
        board[92 + i] = sd_flags[i].state;
        board[94 + i] = SD_CTF() ? sd_flags[i].carrier : -1;
    }
    for (p = 0; p < MAXPLAYERS && p < 4; p++)
    {
        int *s = &board[24 + 16 * p];
        player_t *pl = &players[p];
        s[0] = playeringame[p];
        s[1] = sd_isbot[p];
        s[2] = SD_Teams() ? SD_PlayerScore(p) : Frags(p);
        s[3] = deaths[p];
        s[4] = pl->killcount;
        s[5] = pl->itemcount;
        s[6] = pl->secretcount;
        s[7] = pl->health;
        s[8] = pl->playerstate;
        for (i = 0; i < 4 && i < MAXPLAYERS; i++)
            s[9 + i] = pl->frags[i];
        s[13] = playeringame[p] && pl->playerstate == PST_LIVE && pl->mo != NULL;
        s[14] = SD_Team(p);
        s[15] = SD_CTFCarrying(p);
        board[96 + p] = sd_captures[p];
    }
    return board;
}
#endif

// [sharedoom] A line's special in the current level (tests: the Xbox secret exits, p_setup.c), -1 if none.
SD_EXPORT int sharedoom_line_special(int n)
{
    return (gamestate == GS_LEVEL && n >= 0 && n < numlines) ? lines[n].special : -1;
}

// [sharedoom] how many things of this editor number the level has now (tests: tools/verify/xbox.py)
SD_EXPORT int sharedoom_count_things(int doomednum)
{
    thinker_t *th;
    int n = 0;

    if (gamestate != GS_LEVEL)
        return -1;
    for (th = thinkercap.next; th != &thinkercap; th = th->next)
        if (th->function.acp1 == (actionf_p1) P_MobjThinker && ((mobj_t *) th)->info->doomednum == doomednum)
            n++;
    return n;
}
