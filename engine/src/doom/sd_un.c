//
// [sharedoom] Ultra Nightmare and its death ghosts (see sd_un.h).
//
// Ghosts: the shell fetches a map's ghosts from the master server when the
// level starts and hands them over (sharedoom_ghost_add). Each is drawn as a
// dead marine (the player sprite's last death frame, PLAYN0, from the game's own
// sprites) lying at its spot like any corpse, lit by its sector,
// added to the sprite list while the BSP walk visits its sector, so walls and
// things in front hide it as they hide any sprite. Nothing is spawned: the
// simulation, the RNG, demos and saves never see a ghost. The name and time
// show above a ghost only when it is near, or near the middle of the view.
//

#include <ctype.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "doomdef.h"
#include "doomstat.h"
#include "g_game.h"
#include "hu_stuff.h"
#include "m_argv.h"
#include "m_misc.h"
#include "crispy.h"
#include "p_local.h"
#include "r_local.h"
#include "r_bmaps.h"
#include "v_trans.h"
#include "v_video.h"
#include "i_video.h"
#include "i_swap.h"
#include "w_wad.h"
#include "z_zone.h"
#include "sd_rando.h"
#include "st_stuff.h"
#include "sd_un.h"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define SD_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define SD_EXPORT
#endif

extern vissprite_t *R_NewVisSprite(void);
extern int totalleveltimes;
extern int framecount;

// ---- on or off ---------------------------------------------------------------------------------

static int un_arg = -1;

boolean SD_UnOn(void)
{
    if (un_arg < 0)
    {
        un_arg = M_CheckParm("-sdun") > 0;
    }
    return un_arg && !netgame && !deathmatch && !demoplayback && !demorecording && gameskill == sk_nightmare;
}

// ---- death --------------------------------------------------------------------------------------

static int un_deaths, un_x, un_y, un_angle, un_episode, un_map, un_tics, un_levels;

boolean SD_UnReborn(void)
{
    if (!SD_UnOn())
    {
        return false;
    }
    // the IWAD's first map with a new game's inventory (G_InitNew: every player reborn)
    G_DeferedInitNew(gameskill, 1, 1);
    return true;
}

void SD_UnPlayerDied(player_t *p)
{
    if (!SD_UnOn() || p != &players[consoleplayer] || !p->mo)
    {
        return;
    }
    un_deaths++;
    un_x = p->mo->x >> FRACBITS;
    un_y = p->mo->y >> FRACBITS;
    un_angle = (int) (p->mo->angle >> 16);
    un_episode = gameepisode;
    un_map = gamemap;
    un_tics = totalleveltimes + leveltime;   // the run's play time (G_InitNew zeroes it)
}

// ---- ghosts -------------------------------------------------------------------------------------

#define MAXGHOSTS 200
#define MINZ (FRACUNIT * 4)
#define NAME_NEAR (192 * FRACUNIT)   // a ghost this near shows its name
#define NAME_LOOK (768 * FRACUNIT)   // ... and one near the middle of the view up to this far

typedef struct
{
    fixed_t x, y;
    sector_t *sec;
    char label[40];
    // this frame's projection (for the names)
    int frame, sx, sy;
    fixed_t dist;
    boolean center;
} ghost_t;

static ghost_t ghosts[MAXGHOSTS];
static int numghosts, ghosts_drawn, names_drawn;
static int names_bottom;          // tests: the lowest name's bottom edge since the last clear (320x200)
extern lighttable_t **spritelights;   // r_things.c: this sector's light (set before the ghosts)
#define DEAD_FRAME 13                 // N: PLAYN0, the body as it stays

void SD_UnLevelStart(void)
{
    numghosts = 0;               // the shell sends the new map's
    un_levels++;
}

SD_EXPORT void sharedoom_ghosts_clear(void)
{
    numghosts = 0;
    names_bottom = 0;
}

// A ghost at map units (x, y); label: "NAME" and the time, shown above it ("" for none).
SD_EXPORT int sharedoom_ghost_add(int x, int y, const char *label)
{
    ghost_t *g;

    if (!SD_UnOn() || gamestate != GS_LEVEL || numghosts >= MAXGHOSTS || !numsectors)
    {
        return 0;
    }
    g = &ghosts[numghosts++];
    memset(g, 0, sizeof(*g));
    g->x = x << FRACBITS;
    g->y = y << FRACBITS;
    g->sec = R_PointInSubsector(g->x, g->y)->sector;
    M_StringCopy(g->label, label ? label : "", sizeof(g->label));
    g->frame = -1;
    return numghosts;
}

void SD_GhostSprites(sector_t *sec)
{
    const spriteframe_t *sf;
    int i, lump;
    boolean flip;

    if (!numghosts || SPR_PLAY >= numsprites || sprites[SPR_PLAY].numframes <= DEAD_FRAME)
    {
        return;
    }
    sf = &sprites[SPR_PLAY].spriteframes[DEAD_FRAME];
    lump = sf->lump[0];
    flip = (boolean) sf->flip[0];
    for (i = 0; i < numghosts; i++)
    {
        ghost_t *g = &ghosts[i];
        fixed_t tr_x, tr_y, tz, tx, xscale, gz, gzt, left;
        int x1, x2, index;
        vissprite_t *vis;

        if (g->sec != sec)
        {
            continue;
        }
        tr_x = g->x - viewx;
        tr_y = g->y - viewy;
        tz = FixedMul(tr_x, viewcos) + FixedMul(tr_y, viewsin);
        if (tz < MINZ)
        {
            continue;
        }
        xscale = FixedDiv(projection, tz);
        tx = -(FixedMul(tr_y, viewcos) - FixedMul(tr_x, viewsin));
        if (abs(tx) > (tz << 2))
        {
            continue;
        }
        // as R_ProjectSprite: the frame's own offsets, mirrored if the frame is
        left = tx - (flip ? spritewidth[lump] - spriteoffset[lump] : spriteoffset[lump]);
        x1 = (centerxfrac + FixedMul(left, xscale)) >> FRACBITS;
        x2 = ((centerxfrac + FixedMul(left + spritewidth[lump], xscale)) >> FRACBITS) - 1;
        if (x1 > viewwidth || x2 < 0 || x1 >= x2)
        {
            continue;
        }
        gz = sec->floorheight;            // on the floor, like a corpse
        gzt = gz + spritetopoffset[lump];

        vis = R_NewVisSprite();
        memset(vis, 0, sizeof(*vis));
        vis->mobjflags = 0;
        vis->scale = xscale << detailshift;
        vis->gx = g->x;
        vis->gy = g->y;
        vis->gz = gz;
        vis->gzt = gzt;
        vis->texturemid = gzt - viewz;
        vis->x1 = x1 < 0 ? 0 : x1;
        vis->x2 = x2 >= viewwidth ? viewwidth - 1 : x2;
        if (flip)
        {
            vis->startfrac = spritewidth[lump] - 1;
            vis->xiscale = -FixedDiv(FRACUNIT, xscale);
        }
        else
        {
            vis->startfrac = 0;
            vis->xiscale = FixedDiv(FRACUNIT, xscale);
        }
        if (vis->x1 > x1)
        {
            vis->startfrac += vis->xiscale * (vis->x1 - x1);
        }
        vis->patch = lump;
        // the sector's light, dimming with distance (as any sprite)
        index = xscale >> (LIGHTSCALESHIFT - detailshift + crispy->hires);
        if (index >= MAXLIGHTSCALE)
        {
            index = MAXLIGHTSCALE - 1;
        }
        vis->colormap[0] = fixedcolormap ? fixedcolormap : spritelights[index];
        vis->colormap[1] = colormaps;
        vis->brightmap = R_BrightmapForSprite(SPR_PLAY);
        ghosts_drawn++;

        // where its name would go: above the body, in 320x200 screen units
        g->frame = framecount;
        g->dist = tz;
        g->center = abs((x1 + x2) / 2 - viewwidth / 2) < viewwidth / 10;
        g->sx = (((viewwindowx + (((x1 + x2) / 2) << detailshift)) >> crispy->hires)) - WIDESCREENDELTA;
        g->sy = (int) ((viewwindowy + ((centeryfrac - FixedMul(vis->texturemid, xscale)) >> FRACBITS)) >> crispy->hires);
    }
}

// Small font text, all or nothing: never past the screen's edges.
static int TextWidth(const char *s)
{
    int w = 0;

    for (; *s; s++)
    {
        const int c = toupper((unsigned char) *s) - HU_FONTSTART;

        w += (c < 0 || c >= HU_FONTSIZE) ? 4 : SHORT(hu_font[c]->width);
    }
    return w;
}

static void DrawText(int x, int y, const char *s)
{
    for (; *s; s++)
    {
        const int c = toupper((unsigned char) *s) - HU_FONTSTART;

        if (c < 0 || c >= HU_FONTSIZE)
        {
            x += 4;
            continue;
        }
        V_DrawPatch(x, y, hu_font[c]);
        x += SHORT(hu_font[c]->width);
    }
}

void SD_GhostNames(void)
{
    const int h = hu_font[0] ? SHORT(hu_font[0]->height) : 7;
    // the 3D view in 320x200 units (as V_DrawPatch takes them): never over the
    // border, the status bar, the full-screen HUD or the message line
    const int left = (viewwindowx >> crispy->hires) - WIDESCREENDELTA;
    const int right = ((viewwindowx + scaledviewwidth) >> crispy->hires) - WIDESCREENDELTA;
    int top = viewwindowy >> crispy->hires;
    int bottom = (viewwindowy + viewheight) >> crispy->hires;
    int i;

    if (top < HU_MSGY + h + 1)
    {
        top = HU_MSGY + h + 1;
    }
    if (viewheight == SCREENHEIGHT && bottom > ST_Y)
    {
        bottom = ST_Y;                    // full screen: the HUD and widgets live down here
    }

    for (i = 0; i < numghosts; i++)
    {
        const ghost_t *g = &ghosts[i];
        int w, x, y;

        if (g->frame != framecount || !g->label[0]
         || !(g->dist < NAME_NEAR || (g->center && g->dist < NAME_LOOK)))
        {
            continue;
        }
        w = TextWidth(g->label);
        x = g->sx - w / 2;
        y = g->sy - h - 2;
        if (x < left || x + w > right || y < top || y + h > bottom)
        {
            continue;
        }
        dp_translation = cr[CR_GRAY];
        dp_translucent = true;
        DrawText(x, y, g->label);
        dp_translucent = false;
        dp_translation = NULL;
        names_drawn++;
        if (y + h > names_bottom)
        {
            names_bottom = y + h;
        }
    }
}

// ---- for the shell ----------------------------------------------------------------------------------

// [0] on, [1] deaths, [2] x, [3] y, [4] angle (1/65536 turns), [5] episode, [6] map of the last
// death, [7] the run's play time then (tics), [8] levels started, [9] the run's play time now,
// [10] ghosts, [11] ghost sprites drawn (a counter), [12] names drawn (a counter),
// [13] the lowest name's bottom edge since the last clear, [14] the 3D view's bottom (320x200)
SD_EXPORT int *sharedoom_un_status(void)
{
    static int out[16];

    memset(out, 0, sizeof(out));
    out[0] = SD_UnOn();
    out[1] = un_deaths;
    out[2] = un_x;
    out[3] = un_y;
    out[4] = un_angle;
    out[5] = un_episode;
    out[6] = un_map;
    out[7] = un_tics;
    out[8] = un_levels;
    out[9] = gamestate == GS_LEVEL ? totalleveltimes + leveltime : totalleveltimes;
    out[10] = numghosts;
    out[11] = ghosts_drawn;
    out[12] = names_drawn;
    out[13] = names_bottom;
    out[14] = (viewwindowy + viewheight) >> crispy->hires;
    return out;
}

// Tests only: player 1 dies (as to a crusher). Single player, never in a demo.
SD_EXPORT int sharedoom_test_kill_player(void)
{
    mobj_t *pmo = players[consoleplayer].mo;

    if (gamestate != GS_LEVEL || netgame || demoplayback || !pmo || players[consoleplayer].health <= 0)
    {
        return 0;
    }
    P_DamageMobj(pmo, NULL, NULL, 10000);
    return 1;
}
