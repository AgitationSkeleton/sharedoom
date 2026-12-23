//
// [sharedoom] Netgame state for the web shell and the tests (the transport is
// net_web.c; startup is in d_net.c).
//

#ifdef __EMSCRIPTEN__

#include <string.h>
#include <emscripten.h>

#include "doomdef.h"
#include "doomstat.h"
#include "d_loop.h"
#include "net_client.h"
#include "net_server.h"
#include "p_mobj.h"
#include "sd_online.h"

boolean SD_OnlineStarted(void);
int SD_OnlineDesyncs(void);

static int status[32];

// [0] netgame  [1] connected to a server  [2] consoleplayer  [3] players in
// the game  [4] gametic  [5] gamestate  [6] deathmatch  [7] online desyncs
// [8 + 6*i ...] player i: in game, x, y (map units), health, frags, kills
EMSCRIPTEN_KEEPALIVE int *sharedoom_net_status(void)
{
    int i, j, n = 0;

    memset(status, 0, sizeof(status));
    status[0] = netgame;
    status[1] = net_client_connected || SD_OnlineStarted();
    status[2] = consoleplayer;
    for (i = 0; i < MAXPLAYERS; i++)
    {
        int *p = &status[8 + 6 * i];
        int frags = 0;

        if (!playeringame[i])
        {
            continue;
        }
        n++;
        p[0] = 1;
        if (players[i].mo)
        {
            p[1] = players[i].mo->x >> FRACBITS;
            p[2] = players[i].mo->y >> FRACBITS;
        }
        p[3] = players[i].health;
        for (j = 0; j < MAXPLAYERS; j++)
        {
            frags += j == i ? -players[i].frags[j] : players[i].frags[j];
        }
        p[4] = frags;
        p[5] = players[i].killcount;
    }
    status[3] = n;
    status[4] = gametic;
    status[5] = gamestate;
    status[6] = deathmatch;
    status[7] = SD_OnlineDesyncs();
    return status;
}

// What the last frame drew (tests and diagnostics: input delay): the view's x,
// y, z (fixed point) and angle, the frames drawn, and the times the view's own
// player stood in front of it (r_things.c: never drawn); the weapon's and the
// flash's state drawn (-1 none), the sounds started from this page's player
// (sd_online.c), and that player's ammo for its weapon in the game (not drawn
// ahead; -1 none).
int sd_drawnpsp[2] = { -1, -1 };
static int view[10];
EMSCRIPTEN_KEEPALIVE int *sharedoom_view(void)
{
    extern fixed_t viewx, viewy, viewz;
    extern angle_t viewangle;
    extern int sd_framesdrawn;
    extern int sd_ownsprites;
    extern int sd_ownsounds;
    player_t *pl = &players[consoleplayer];
    int am = weaponinfo[pl->readyweapon].ammo;

    view[0] = viewx;
    view[1] = viewy;
    view[2] = viewz;
    view[3] = (int) viewangle;
    view[4] = sd_framesdrawn;
    view[5] = sd_ownsprites;
    view[6] = sd_drawnpsp[0];
    view[7] = sd_drawnpsp[1];
    view[8] = sd_ownsounds;
    view[9] = am < NUMAMMO ? pl->ammo[am] : -1;
    return view;
}

// Draw (and play) this page's own shots ahead of the host online (sd_online.c); the old
// setting back. -1: only ask.
EMSCRIPTEN_KEEPALIVE int sharedoom_fireahead(int on)
{
    extern int sd_fireahead;
    int was = sd_fireahead;

    if (on >= 0)
        sd_fireahead = on;
    return was;
}

// Leave the netgame without waiting (Quit Game in the shell): the server and
// the other players hear it at once instead of timing us out.
// One player's mobj in full (tests and diagnostics): x, y, z, angle, momx, momy, momz,
// health, flags, readyweapon, state, ammo[0..3], extern prndindex.
static int pmobj[20];
EMSCRIPTEN_KEEPALIVE int *sharedoom_player_mobj(int i)
{
    extern int prndindex;
    mobj_t *mo;

    memset(pmobj, 0, sizeof(pmobj));
    if (i < 0 || i >= MAXPLAYERS || !playeringame[i] || !(mo = players[i].mo))
    {
        return pmobj;
    }
    pmobj[0] = mo->x; pmobj[1] = mo->y; pmobj[2] = mo->z; pmobj[3] = (int) mo->angle;
    pmobj[4] = mo->momx; pmobj[5] = mo->momy; pmobj[6] = mo->momz;
    pmobj[7] = mo->health; pmobj[8] = mo->flags; pmobj[9] = players[i].readyweapon;
    pmobj[10] = (int) (mo->state - states);
    pmobj[11] = players[i].ammo[0]; pmobj[12] = players[i].ammo[1];
    pmobj[13] = players[i].ammo[2]; pmobj[14] = players[i].ammo[3];
    pmobj[15] = prndindex; pmobj[16] = gametic;
    return pmobj;
}

// Where player i's body was drawn in the last frame (the camera's smoothing between its last two
// tics, as r_things.c draws it): x, y, the game tic, the fraction used (tests: netsmooth.py).
EMSCRIPTEN_KEEPALIVE int *sharedoom_drawn_mobj(int i)
{
    extern fixed_t fractionaltic;
    static int out[4];
    mobj_t *mo;

    memset(out, 0, sizeof(out));
    if (i < 0 || i >= MAXPLAYERS || !playeringame[i] || !(mo = players[i].mo))
        return out;
    if (mo->interp == true)
    {
        out[0] = mo->oldx + FixedMul(mo->x - mo->oldx, fractionaltic);
        out[1] = mo->oldy + FixedMul(mo->y - mo->oldy, fractionaltic);
    }
    else
    {
        out[0] = mo->x;
        out[1] = mo->y;
    }
    out[2] = gametic;
    out[3] = fractionaltic;
    return out;
}

EMSCRIPTEN_KEEPALIVE void sharedoom_net_quit(void)
{
    if (sd_online)
    {
        return;     // (online: the room tells the others)
    }
    D_QuitNetGame();
}

#endif
