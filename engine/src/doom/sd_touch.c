//
// [sharedoom] Touch controls: the engine side.
//
// The web shell (src/input/touch.js) implements the touch controls of id
// Software's Doom Classic for iOS (DOOM-IOS2, iphone_async.cpp
// iphoneBuildTiccmd): sticks, rotor, tilt, fire, tap-to-use, weapon select.
// Analog stick values cannot travel as key events, so the shell hands them to
// the engine here and G_BuildTiccmd merges them into the local ticcmd. Every
// effect goes through the ticcmd, so demos and netgames stay in sync.
//

#include <string.h>

#include "doomdef.h"
#include "doomstat.h"
#include "d_event.h"
#include "p_local.h"
#include "am_map.h"
#include "crispy.h"
#include "sd_touch.h"
#include "sd_local.h"

void AM_Start(void);   // am_map.c (not in its header)
int SD_ST_Palette(void); // st_stuff.c

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define SD_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define SD_EXPORT
#endif

// iOS clamps touch movement to its TURBOTHRESHOLD (0x32), Doom's run speed.
#define TOUCH_MAXMOVE 0x32

static struct
{
    int active;          // touch controls in use this game
    int forward, side;   // continuous, per tic
    int turn;            // continuous angleturn per tic (stick, tilt)
    int turn_accum;      // one-shot angleturn (rotor), cleared every tic
    int fire;            // held
    int use;             // latched tap
    int attack;          // latched tap (intermission: any tap continues)
    int weapon;          // latched weapon number, -1 none
    int cycle;           // latched "next weapon"
    int autouse;         // auto-use setting
    int look_accum;      // one-shot lookdir (swipe look), cleared every tic
} touch = { 0, 0, 0, 0, 0, 0, 0, 0, -1, 0, 1, 0 };

SD_EXPORT void sharedoom_touch_active(int on) { touch.active = on; }

SD_EXPORT void sharedoom_touch_axes(int forward, int side, int turn, int fire)
{
    touch.forward = forward;
    touch.side = side;
    touch.turn = turn;
    touch.fire = fire;
}

SD_EXPORT void sharedoom_touch_add_turn(int turn) { touch.turn_accum += turn; }

// [sharedoom] the Modern layout's swipe look: lookdir units (with mouse look on)
SD_EXPORT void sharedoom_touch_add_look(int look) { touch.look_accum += look; }

// what: 1 use, 2 weapon (arg = weapontype_t), 3 attack, 4 next weapon,
//       5 auto-use setting (arg = on)
SD_EXPORT void sharedoom_touch_press(int what, int arg)
{
    switch (what)
    {
        case 1: touch.use = 1; break;
        case 2: touch.weapon = arg; break;
        case 3: touch.attack = 1; break;
        case 4: touch.cycle = 1; break;
        case 5: touch.autouse = arg; break;
    }
}

int SD_TouchCycle(void)
{
    int c = touch.cycle;
    touch.cycle = 0;
    return c;
}

//
// Auto-use (iOS P_TestUseLines): is a usable line in front of the player,
// within use range and not behind a closed opening? Read-only: this runs
// while building the ticcmd, outside the simulation.
//
static boolean usable_found;

static boolean PTR_TestUse(intercept_t *in)
{
    if (!in->d.line->special)
    {
        P_LineOpening(in->d.line);
        if (openrange <= 0)
        {
            return false;   // a wall: stop looking
        }
        return true;        // keep looking through openings
    }
    usable_found = true;
    return false;
}

static boolean SD_TestUseLines(player_t *player)
{
    int angle;
    fixed_t x1, y1, x2, y2;

    if (!player->mo)
    {
        return false;
    }
    usable_found = false;
    angle = player->mo->angle >> ANGLETOFINESHIFT;
    x1 = player->mo->x;
    y1 = player->mo->y;
    x2 = x1 + (USERANGE >> FRACBITS) * finecosine[angle];
    y2 = y1 + (USERANGE >> FRACBITS) * finesine[angle];
    P_PathTraverse(x1, y1, x2, y2, PT_ADDLINES, PTR_TestUse);
    return usable_found;
}

static int Clamp(int v, int lim)
{
    return v > lim ? lim : v < -lim ? -lim : v;
}

void SD_ApplyTouch(ticcmd_t *cmd)
{
    player_t *player = &players[consoleplayer];
    boolean use;

    if (!touch.active)
    {
        return;
    }

    if (gamestate != GS_LEVEL)
    {
        // at intermissions, all taps equal attack
        if (touch.attack)
        {
            cmd->buttons |= BT_ATTACK;
        }
        touch.attack = touch.use = 0;
        touch.weapon = -1;
        touch.turn_accum = touch.look_accum = 0;
        return;
    }
    touch.attack = 0;

    // no movement while the automap is up (drags pan the map instead)
    if (automapactive)
    {
        touch.use = 0;
        touch.turn_accum = touch.look_accum = 0;
        return;
    }

    // dead: only the respawn button, which is a use
    if (player->playerstate == PST_DEAD)
    {
        if (touch.use)
        {
            cmd->buttons |= BT_USE;
        }
        touch.use = 0;
        touch.turn_accum = touch.look_accum = 0;
        return;
    }

    cmd->forwardmove = Clamp(cmd->forwardmove + touch.forward, TOUCH_MAXMOVE);
    cmd->sidemove = Clamp(cmd->sidemove + touch.side, TOUCH_MAXMOVE);
    cmd->angleturn += touch.turn + touch.turn_accum;
    touch.turn_accum = 0;
    if (player->playerstate == PST_LIVE && crispy->mouselook)
    {
        cmd->lookdir += touch.look_accum;
    }
    touch.look_accum = 0;

    if (touch.fire)
    {
        cmd->buttons |= BT_ATTACK;
    }

    // A tap uses; with auto-use, a usable line in front presses use by
    // itself and a tap briefly cancels it (works around bad auto-uses).
    // (Keyboard and mouse use keep working as before.)
    use = touch.use;
    if (touch.autouse && SD_TestUseLines(player))
    {
        use = !use;
    }
    if (use)
    {
        cmd->buttons |= BT_USE;
    }
    touch.use = 0;

    if (touch.weapon >= 0 && touch.weapon < NUMWEAPONS)
    {
        int w = touch.weapon;
        // The ticcmd carries weapons 0-7; the super shotgun is reached
        // through the shotgun, as with Doom's own "3" key.
        if (w == wp_supershotgun)
        {
            w = wp_shotgun;
        }
        cmd->buttons &= ~BT_WEAPONMASK;
        cmd->buttons |= BT_CHANGE | (w << BT_WEAPONSHIFT);
    }
    touch.weapon = -1;
}

//
// What the shell's touch overlay needs to know each frame.
//
static int status[32];

SD_EXPORT int *sharedoom_status(void)
{
    player_t *p = &players[consoleplayer];
    int i;

    memset(status, 0, sizeof(status));
    status[0] = gamestate;
    status[1] = automapactive;
    status[2] = menuactive;
    status[3] = demoplayback;
    status[4] = usergame;
    status[5] = p->playerstate;
    status[6] = p->readyweapon;
    for (i = 0; i < NUMWEAPONS && i < 9; i++)
    {
        status[7 + i] = p->weaponowned[i];
    }
    for (i = 0; i < NUMAMMO; i++)
    {
        status[16 + i] = p->ammo[i];
    }
    status[20] = gamemode == commercial;
    status[21] = netgame;
    status[22] = deathmatch;
    status[23] = paused;
    status[24] = gamemode == shareware;
    if (p->mo)
    {
        // for tests and the shell: map units and the angle in 1/65536 turns
        status[25] = p->mo->x >> FRACBITS;
        status[26] = p->mo->y >> FRACBITS;
        status[27] = (int) (p->mo->angle >> 16);
    }
    status[28] = p->health;
    status[29] = gametic;
    status[30] = gameskill;     // [sharedoom] the shell's save metadata
    status[31] = SD_ST_Palette(); // the screen palette (0 normal, 1-8 red, 9-12 pickup, 13 radsuit)
    return status;
}

SD_EXPORT void sharedoom_automap_touch(float dx, float dy, float zoom)
{
    SD_AutomapTouch(dx, dy, zoom);
}

SD_EXPORT void sharedoom_automap(int on)
{
    if (gamestate != GS_LEVEL || SD_TouchAutomap(on)) // [sharedoom] splitscreen: player 1's view
    {
        return;
    }
    if (on && !automapactive)
    {
        AM_Start();
    }
    else if (!on && automapactive)
    {
        AM_Stop();
    }
}
