//
// [sharedoom] Local players: splitscreen for 2-4 players on one node, and
// gamepad input for every local player (single-player included).
//
// - `-sdlocal N` makes this node run N local players as players 0..N-1 of a
//   netgame without a network (co-op, or deathmatch with -deathmatch).
//   d_loop.c asks SD_BuildLocalTiccmd for one ticcmd per local player each
//   tic (sd_local in d_loop.h is the seam the online code can carry over).
// - The keyboard and mouse belong to one local player (sharedoom_local_keyboard);
//   that player's ticcmd comes from G_BuildTiccmd as always (touch too).
// - Gamepads are read by the shell (src/input/gamepad.js), which hands each
//   local player's analog values and buttons to the engine here. They merge
//   into that player's ticcmd, like the touch sticks (sd_touch.c), so demos
//   and netgames stay in sync.
//

#include <limits.h>
#include <stdlib.h>
#include <string.h>

#include "doomdef.h"
#include "doomstat.h"
#include "d_loop.h"
#include "g_game.h"
#include "m_argv.h"
#include "m_controls.h"
#include "m_menu.h"
#include "m_misc.h"
#include "am_map.h"
#include "hu_stuff.h"
#include "p_local.h"
#include "crispy.h"
#include "sd_local.h"
#include "sd_rando.h"
#include "sd_obit.h"
#include "sd_touch.h"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define SD_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define SD_EXPORT
#endif

extern byte consistancy[MAXPLAYERS][BACKUPTICS];   // g_game.c
void AM_Start(void);                               // am_map.c

sd_view_t sd_views[4];
int sd_split_side = 0;

static int keyboard_local = 0;    // local player with keyboard and mouse, -1 none
static int building = 0;          // local player whose ticcmd is being built

// Pad state per local player, from the shell.
#define PAD_MAXMOVE 0x32          // forwardmove[1], the run speed
enum { PAD_ATTACK = 1, PAD_USE = 2, PAD_JUMP = 4 };
enum { PRESS_NEXT = 1, PRESS_PREV = 2, PRESS_WEAPON = 3, PRESS_AUTOMAP = 4, PRESS_CENTER = 5 };

static struct
{
    int forward, side;    // per tic, ticcmd units
    int turn;             // angleturn per tic
    int look;             // lookdir per tic
    int held;             // PAD_* bits
    int cycle;            // latched weapon cycle (+1 next, -1 previous)
    int weapon;           // latched weapon number, -1 none
    int center;           // latched look centering
} pads[4];

void SD_LocalFromArgs(void)
{
    //!
    // @arg <n>
    // @category net
    //
    // [sharedoom] Splitscreen: n (2-4) local players on this node.
    //
    int i = M_CheckParmWithArgs("-sdlocal", 1);
    int n = i > 0 ? atoi(myargv[i + 1]) : 1;

    if (n < 1)
    {
        n = 1;
    }
    if (n > MAXPLAYERS)
    {
        n = MAXPLAYERS;
    }
    memset(pads, 0, sizeof(pads));
    memset(sd_views, 0, sizeof(sd_views));
    for (i = 0; i < MAXPLAYERS; i++)
    {
        pads[i].weapon = -1;
        sd_local.player[i] = i;
    }
    sd_local.count = n;
    sd_local.build = SD_BuildLocalTiccmd;
}

boolean SD_LocalGame(void)
{
    return sd_local.count > 1 && netgame && !demoplayback;
}

int SD_LocalIndex(int playernum)
{
    int i;

    for (i = 0; i < sd_local.count; i++)
    {
        if (sd_local.player[i] == playernum)
        {
            return i;
        }
    }
    return -1;
}

// ---- ticcmds ---------------------------------------------------------------

static int Clamp(int v, int lim)
{
    return v > lim ? lim : v < -lim ? -lim : v;
}

// Doom's prev/next weapon order (g_game.c weapon_order_table) for any player.
static const weapontype_t weapon_order[][2] = {
    { wp_fist, wp_fist }, { wp_chainsaw, wp_fist }, { wp_pistol, wp_pistol },
    { wp_shotgun, wp_shotgun }, { wp_supershotgun, wp_shotgun },
    { wp_chaingun, wp_chaingun }, { wp_missile, wp_missile },
    { wp_plasma, wp_plasma }, { wp_bfg, wp_bfg },
};
#define NUMORDER (int) arrlen(weapon_order)

static boolean Selectable(const player_t *p, weapontype_t w)
{
    if (w == wp_supershotgun && !crispy->havessg)
    {
        return false;
    }
    if ((w == wp_plasma || w == wp_bfg) && gamemission == doom && !SD_CellWeapons())
    {
        return false;
    }
    if (!p->weaponowned[w])
    {
        return false;
    }
    if (w == wp_fist && p->weaponowned[wp_chainsaw] && !p->powers[pw_strength])
    {
        return false;
    }
    return true;
}

static int NextWeapon(const player_t *p, int dir)
{
    weapontype_t w = p->pendingweapon == wp_nochange ? p->readyweapon : p->pendingweapon;
    int i, start;

    for (i = 0; i < NUMORDER && weapon_order[i][0] != w; i++)
    {
    }
    if (i >= NUMORDER)
    {
        return -1;
    }
    start = i;
    do
    {
        i = (i + dir + NUMORDER) % NUMORDER;
    } while (i != start && !Selectable(p, weapon_order[i][0]));
    return weapon_order[i][1];
}

// Merge local player `local`'s gamepad into its ticcmd.
static void ApplyPad(int local, ticcmd_t *cmd)
{
    player_t *player;
    int w = -1;

    if (local < 0 || local >= MAXPLAYERS)
    {
        return;
    }
    player = &players[SD_PLAYER(local)];

    if (pads[local].held & PAD_ATTACK)
    {
        cmd->buttons |= BT_ATTACK;
    }
    if (pads[local].held & PAD_USE)
    {
        cmd->buttons |= BT_USE;
    }

    if (gamestate != GS_LEVEL)
    {
        pads[local].cycle = pads[local].center = 0;
        pads[local].weapon = -1;
        return;
    }

    cmd->forwardmove = Clamp(cmd->forwardmove + pads[local].forward, PAD_MAXMOVE);
    cmd->sidemove = Clamp(cmd->sidemove + pads[local].side, PAD_MAXMOVE);
    cmd->angleturn += pads[local].turn;
    if (player->playerstate == PST_LIVE)
    {
        cmd->lookdir += pads[local].look;
        if (pads[local].center)
        {
            cmd->lookfly = TOCENTER & 15;
        }
    }
    if ((pads[local].held & PAD_JUMP) && critical->jump)
    {
        cmd->arti |= AFLAG_JUMP;
    }

    if (pads[local].cycle)
    {
        w = NextWeapon(player, pads[local].cycle);
    }
    else if (pads[local].weapon >= 0 && pads[local].weapon < NUMWEAPONS)
    {
        // the ticcmd carries 0-7; the super shotgun comes through the shotgun
        w = pads[local].weapon == wp_supershotgun ? wp_shotgun : pads[local].weapon;
    }
    if (w >= 0)
    {
        cmd->buttons &= ~BT_WEAPONMASK;
        cmd->buttons |= BT_CHANGE | (w << BT_WEAPONSHIFT);
    }
    pads[local].cycle = pads[local].center = 0;
    pads[local].weapon = -1;
}

void SD_ApplyPad(ticcmd_t *cmd)
{
    ApplyPad(building, cmd);
}

int SD_BuildingLocal(void) // [sharedoom] sd_touch.c: whose touch set G_BuildTiccmd merges
{
    return building;
}

void SD_BuildLocalTiccmd(int local, ticcmd_t *cmd, int maketic)
{
    const int p = SD_PLAYER(local);

    if (local == keyboard_local)
    {
        // G_BuildTiccmd reads the keyboard, mouse and touch for consoleplayer
        const int console = consoleplayer;

        consoleplayer = p;
        building = local;
        G_BuildTiccmd(cmd, maketic);   // merges this player's pad too
        building = 0;
        consoleplayer = console;
    }
    else
    {
        // [sharedoom] splitscreen touch: this player's own controls (src/input/touch.js)
        if (SD_TouchTakeCycle(local))
        {
            pads[local].cycle = 1;
        }
        SD_ApplyTouchLocal(local, cmd);
        ApplyPad(local, cmd);
    }
    cmd->consistancy = consistancy[p][maketic % BACKUPTICS];
}

// Frags as the status bar counts them: kills of others minus suicides.
int SD_Frags(int playernum)
{
    int i, n = 0;

    for (i = 0; i < MAXPLAYERS; i++)
    {
        n += i == playernum ? -players[playernum].frags[i] : players[playernum].frags[i];
    }
    return n;
}

// ---- splitscreen: keys, messages, sound ---------------------------------

static void ToggleAutomap(int local)
{
    if (local >= 0 && local < sd_local.count)
    {
        sd_views[local].automap = !sd_views[local].automap;
    }
}

boolean SD_LocalResponder(event_t *ev)
{
    int i;

    if (!SD_LocalGame() || ev->type != ev_keydown)
    {
        return false;
    }
    // the automap is per view: Tab opens the keyboard player's own
    if (ev->data1 == key_map_toggle)
    {
        ToggleAutomap(keyboard_local);
        return true;
    }
    // no chat between players on one screen
    if (ev->data2 == key_multi_msg)
    {
        return true;
    }
    for (i = 0; i < MAXPLAYERS; i++)
    {
        if (ev->data2 == key_multi_msgplayer[i])
        {
            return true;
        }
    }
    return false;
}

void SD_LocalTicker(void)
{
    int i;

    if (!SD_LocalGame())
    {
        return;
    }
    for (i = 0; i < sd_local.count; i++)
    {
        player_t *p = &players[SD_PLAYER(i)];
        int prio;

        if (sd_views[i].msgtics > 0)
        {
            sd_views[i].msgtics--;
        }
        // CTF > obituaries > the rest: drop an outranked message (chat always shows)
        prio = SD_MessageGate(p, sd_views[i].msgtics > 0 && !message_dontfuckwithme ?
                                 sd_views[i].msgprio : SD_MSG_NORMAL);
        if (p->message)
        {
            if (showMessages || message_dontfuckwithme)
            {
                const char *brief = SD_MessageBrief(p->message);
                M_StringCopy(sd_views[i].message, p->message, SD_MSGLEN);
                M_StringCopy(sd_views[i].brief, brief ? brief : "", SD_MSGLEN);
                sd_views[i].msgtics = HU_MSGTIMEOUT;
                sd_views[i].msgprio = prio;
            }
            p->message = NULL;      // HU_Ticker must not show it full-screen
        }
        if (p->playerstate == PST_REBORN)
        {
            sd_views[i].automap = false;
        }
    }
}

player_t *SD_SoundPlayer(mobj_t *origin)
{
    player_t *best = &players[displayplayer];
    fixed_t bestdist = INT_MAX;
    int i;

    if (!SD_LocalGame() || !origin)
    {
        return best;
    }
    for (i = 0; i < sd_local.count; i++)
    {
        player_t *p = &players[SD_PLAYER(i)];
        fixed_t d;

        if (!p->mo)
        {
            continue;
        }
        if (origin == p->mo || origin == p->so)
        {
            return p;       // a player's own sounds are local to that player
        }
        d = P_AproxDistance(origin->x - p->mo->x, origin->y - p->mo->y);
        if (d < bestdist)
        {
            bestdist = d;
            best = p;
        }
    }
    return best;
}

boolean SD_TouchAutomap(int on)
{
    if (!SD_LocalGame())
    {
        return false;
    }
    if (sd_views[0].automap != !!on)
    {
        ToggleAutomap(0);
    }
    return true;
}

// ---- shell API -------------------------------------------------------------

SD_EXPORT void sharedoom_local_keyboard(int local)
{
    keyboard_local = local;
}

int SD_KeyboardLocal(void) // [sharedoom] sd_online.c
{
    return keyboard_local;
}

SD_EXPORT void sharedoom_local_name(int local, const char *name)
{
    if (local >= 0 && local < 4 && name)
    {
        M_StringCopy(sd_views[local].name, name, sizeof(sd_views[local].name));
    }
}

SD_EXPORT void sharedoom_split_side(int on)
{
    sd_split_side = on != 0;
}

SD_EXPORT void sharedoom_pad_axes(int local, int forward, int side, int turn, int look)
{
    if (local >= 0 && local < 4)
    {
        pads[local].forward = forward;
        pads[local].side = side;
        pads[local].turn = turn;
        pads[local].look = look;
    }
}

SD_EXPORT void sharedoom_pad_buttons(int local, int held)
{
    if (local >= 0 && local < 4)
    {
        pads[local].held = held;
    }
}

// what: 1 next weapon, 2 previous weapon, 3 weapon (arg), 4 automap, 5 center view
SD_EXPORT void sharedoom_pad_press(int local, int what, int arg)
{
    if (local < 0 || local >= 4)
    {
        return;
    }
    switch (what)
    {
        case PRESS_NEXT: pads[local].cycle = 1; break;
        case PRESS_PREV: pads[local].cycle = -1; break;
        case PRESS_WEAPON: pads[local].weapon = arg; break;
        case PRESS_CENTER: pads[local].center = 1; break;
        case PRESS_AUTOMAP:
            if (gamestate != GS_LEVEL)
            {
                break;
            }
            if (SD_LocalGame())
            {
                ToggleAutomap(local);
            }
            else if (automapactive)
            {
                AM_Stop();
            }
            else
            {
                AM_Start();
            }
            break;
    }
}

// [sharedoom] Tests only (tools/verify/splitscreen.py): every weapon the game has and full
// ammo for one local player, like IDKFA (which netgames, splitscreen included, refuse).
SD_EXPORT int sharedoom_test_weapons(int local)
{
    player_t *p;
    int i;

    if (local < 0 || local >= sd_local.count || gamestate != GS_LEVEL || demoplayback)
    {
        return 0;
    }
    p = &players[SD_PLAYER(local)];
    if (!p->mo || p->playerstate != PST_LIVE)
    {
        return 0;
    }
    for (i = 0; i < NUMWEAPONS; i++)
    {
        if ((i == wp_plasma || i == wp_bfg) && !SD_CellWeapons())
        {
            continue;
        }
        if (i == wp_supershotgun && !crispy->havessg)
        {
            continue;
        }
        p->weaponowned[i] = true;
    }
    if (!p->backpack)
    {
        for (i = 0; i < NUMAMMO; i++)
        {
            p->maxammo[i] *= 2;
        }
        p->backpack = true;
    }
    for (i = 0; i < NUMAMMO; i++)
    {
        p->ammo[i] = p->maxammo[i];
    }
    return 1;
}

// One game player's state, for the shell and tests (by local index).
static int pstatus[16];

SD_EXPORT int *sharedoom_player_status(int local)
{
    player_t *p;

    memset(pstatus, 0, sizeof(pstatus));
    if (local < 0 || local >= sd_local.count)
    {
        return pstatus;
    }
    p = &players[SD_PLAYER(local)];
    pstatus[0] = playeringame[SD_PLAYER(local)];
    pstatus[1] = p->playerstate;
    pstatus[2] = p->health;
    pstatus[3] = p->readyweapon;
    if (p->mo)
    {
        pstatus[4] = p->mo->x >> FRACBITS;
        pstatus[5] = p->mo->y >> FRACBITS;
        pstatus[6] = (int) (p->mo->angle >> 16);
    }
    pstatus[7] = SD_Frags(SD_PLAYER(local));
    pstatus[8] = sd_views[local].automap;
    pstatus[9] = sd_local.count;
    pstatus[10] = SD_SplitViews();
    pstatus[11] = netgame;
    pstatus[12] = deathmatch;
    pstatus[13] = p->lookdir;
    pstatus[14] = p->ammo[am_clip];
    {   // [sharedoom] weapons owned, one bit each (the pad's D-pad weapon pairs)
        int w, owned = 0;
        for (w = 0; w < NUMWEAPONS; w++)
            if (p->weaponowned[w]) owned |= 1 << w;
        pstatus[15] = owned;
    }
    return pstatus;
}
