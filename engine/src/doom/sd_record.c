//
// [sharedoom] Records for the shell's High Scores (see sd_record.h).
//

#include <string.h>

#include "doomdef.h"
#include "doomstat.h"
#include "g_game.h"
#include "sd_record.h"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define SD_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define SD_EXPORT
#endif

static int cheated;

void SD_RecordCheat(void)
{
    cheated = 1;
}

// [0] a cheat was used, [1] gamestate, [2] the level's time (tics), [3] par (tics),
// [4..6] kills, items, secrets, [7..9] their totals, [10] episode (1-based), [11] map,
// [12] skill, [13] demo playback or recording, [14] netgame, [15] deathmatch.
// [2..12] are the intermission's (wminfo), valid once a level is finished.
SD_EXPORT int *sharedoom_record_status(void)
{
    static int out[16];
    const wbplayerstruct_t *me = &wminfo.plyr[consoleplayer];

    memset(out, 0, sizeof(out));
    out[0] = cheated;
    out[1] = gamestate;
    out[2] = me->stime;
    out[3] = wminfo.partime;
    out[4] = me->skills;
    out[5] = me->sitems;
    out[6] = me->ssecret;
    out[7] = wminfo.maxkills;
    out[8] = wminfo.maxitems;
    out[9] = wminfo.maxsecret;
    out[10] = wminfo.epsd + 1;
    out[11] = wminfo.last + 1;
    out[12] = gameskill;
    out[13] = demoplayback || demorecording;
    out[14] = netgame;
    out[15] = deathmatch;
    return out;
}

// Tests only: leave the level as an exit switch would. Never in a demo.
SD_EXPORT int sharedoom_test_exit(void)
{
    if (gamestate != GS_LEVEL || demoplayback)
    {
        return 0;
    }
    G_ExitLevel();
    return 1;
}
