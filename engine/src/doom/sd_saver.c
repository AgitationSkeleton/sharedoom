//
// [sharedoom] Screensaver mode. The shell (src/shell/saver.js) starts one
// level per engine with -sdsaver: single player on Ultra-Violence, or a
// deathmatch skirmish with three rule bots. Here player 1 becomes a bot as
// well, so nobody's input reaches the game; the level never goes to an
// intermission; and the shell reads sharedoom_saver_status() to roll the
// next level once this one is over:
//   - an exit, or a frag or time limit (G_DoCompleted is skipped);
//   - single player: the bot died (it is never reborn);
//   - the time cap passed (-sdsaver seconds).
// Deathmatch: the view follows one bot and moves to another when it dies,
// or every 45 seconds. The view is not game state, so nothing here
// changes the simulation's random numbers.
//
// Never in demos; never online (the shell only starts it as a local game).
//

#include <stdlib.h>
#include <string.h>

#include "doomdef.h"
#include "doomstat.h"
#include "d_main.h"
#include "d_event.h"
#include "g_game.h"
#include "hu_stuff.h"
#include "i_timer.h"
#include "m_argv.h"
#include "p_local.h"
#include "s_sound.h"
#include "st_stuff.h"
#include "am_map.h"
#include "sd_bots.h"
#include "sd_saver.h"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define SD_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define SD_EXPORT
#endif

// why the level is over (sharedoom_saver_status [1])
#define SAVER_EXIT  1   // an exit line, or a frag or time limit
#define SAVER_DIED  2   // single player: the bot died
#define SAVER_CAP   3   // the time cap

#define FOLLOW_TICS (45 * TICRATE)  // deathmatch: another bot after this long
#define DEAD_TICS   (2 * TICRATE)   // a death shows this long

boolean sd_saver;

static int saver_cap;       // seconds, 0 = none
static int saver_done;      // SAVER_*, 0 = playing
static int deadtics;        // the watched player has been dead this long
static int viewtics;        // ... watched this long
static int switches;        // view changes (tests)
static int nonlevel;        // tics outside a level (tests: never an intermission)
static boolean started;
static int pending;         // test request (sharedoom_saver_test), run inside the next tic
static unsigned int view_rng;

static int ViewRandom(int n)
{
    view_rng = view_rng * 1103515245u + 12345u;
    return (int) ((view_rng >> 16) % (unsigned) n);
}

void SD_SaverFromArgs(void)
{
    int i = M_CheckParm("-sdsaver");

    sd_saver = false;
    sd_botexit = false;
    if (i <= 0 || demoplayback)
        return;
    sd_saver = true;
    sd_botexit = true;      // single player: bots look for the exit (sd_bots.c)
    saver_cap = (i + 1 < myargc && myargv[i + 1][0] != '-') ? atoi(myargv[i + 1]) : 0;
    view_rng = (unsigned) I_GetTimeMS() * 2654435761u + 1;
}

// After the rule bots took their slots: player 1 is one more bot.
void SD_SaverAssign(void)
{
    if (!sd_saver || sd_isbot[0])
        return;
    playeringame[0] = true;
    sd_isbot[0] = true;
    sd_numbots++;
}

void SD_SaverCmd(int p, ticcmd_t *cmd)
{
    if (!sd_saver)
        return;
    if (p == 0 && gamestate != GS_LEVEL)
        nonlevel++;
    // single player: a dead bot stays dead (a reborn would restart the level)
    if (!deathmatch && players[p].playerstate == PST_DEAD)
        cmd->buttons &= ~BT_USE;
}

static void Done(int why)
{
    if (!saver_done)
        saver_done = why;
}

boolean SD_SaverCompleted(void)
{
    if (!sd_saver)
        return false;
    gameaction = ga_nothing;
    Done(SAVER_EXIT);
    return true;
}

static void Follow(int p)
{
    if (p == displayplayer)
        return;
    displayplayer = p;
    viewtics = 0;
    deadtics = 0;
    switches++;
    ST_Start();
    HU_Start();
    S_UpdateSounds(players[p].mo);
    if (automapactive)
        AM_initVariables();
}

// a living player other than the one watched, at random (-1: none)
static int PickOther(void)
{
    int list[MAXPLAYERS], n = 0, i;

    for (i = 0; i < MAXPLAYERS; i++)
        if (playeringame[i] && i != displayplayer && players[i].playerstate == PST_LIVE && players[i].mo)
            list[n++] = i;
    return n ? list[ViewRandom(n)] : -1;
}

static void Spectate(void)
{
    player_t *v = &players[displayplayer];
    int next;

    if (!started)
    {
        int list[MAXPLAYERS], n = 0, i;
        started = true;
        for (i = 0; i < MAXPLAYERS; i++)
            if (playeringame[i])
                list[n++] = i;
        if (n)
            Follow(list[ViewRandom(n)]);
        viewtics = 0;
        return;
    }
    // a death: show it a moment, then another bot (bots respawn fast, so this runs on after a respawn too)
    if (!playeringame[displayplayer] || v->playerstate != PST_LIVE || deadtics > 0)
    {
        if (++deadtics < DEAD_TICS)
            return;
        deadtics = 0;
        next = PickOther();
        if (next >= 0)
            Follow(next);
        return;
    }
    if (++viewtics >= FOLLOW_TICS)
    {
        next = PickOther();
        if (next >= 0)
            Follow(next);
        else
            viewtics = 0;
    }
}

void SD_SaverTicker(void)
{
    if (!sd_saver || demoplayback || saver_done)
        return;

    if (pending)
    {
        int what = pending;
        pending = 0;
        if (what == 1 && players[displayplayer].mo && players[displayplayer].health > 0)
            P_DamageMobj(players[displayplayer].mo, NULL, NULL, 10000);
        else if (what == 2)
            G_ExitLevel();
    }

    if (saver_cap > 0 && leveltime >= saver_cap * TICRATE)
    {
        Done(SAVER_CAP);
        return;
    }
    if (deathmatch)
    {
        Spectate();
        return;
    }
    started = true;
    if (players[consoleplayer].playerstate == PST_DEAD)
    {
        if (++deadtics >= DEAD_TICS)
            Done(SAVER_DIED);
    }
    else
        deadtics = 0;
}

//
// The shell's view (src/engine/engine.js saverStatus):
// [0] screensaver on  [1] done: SAVER_* (0 = playing)  [2] displayplayer
// [3] leveltime  [4] cap (s)  [5] deathmatch  [6] tics outside a level
// [7] view changes  [8] player 1 is a bot  [9] bots  [10] exit lines found
// [11] tics bots spent heading for the exit  [12] gamestate
//
static int sstatus[16];

SD_EXPORT int *sharedoom_saver_status(void)
{
    memset(sstatus, 0, sizeof(sstatus));
    sstatus[0] = sd_saver;
    sstatus[1] = saver_done;
    sstatus[2] = displayplayer;
    sstatus[3] = leveltime;
    sstatus[4] = saver_cap;
    sstatus[5] = deathmatch;
    sstatus[6] = nonlevel;
    sstatus[7] = switches;
    sstatus[8] = sd_isbot[0];
    sstatus[9] = sd_numbots;
    sstatus[10] = sd_botexitstat[0];
    sstatus[11] = sd_botexitstat[1];
    sstatus[12] = gamestate;
    return sstatus;
}

// Tests (tools/verify/screensaver.py): 1 kill the watched player, 2 exit the level.
SD_EXPORT void sharedoom_saver_test(int what)
{
    if (sd_saver)
        pending = what;
}
