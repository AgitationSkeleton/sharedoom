//
// [sharedoom] Splitscreen views: every local player's view drawn into its own
// rectangle of the one framebuffer, with a compact HUD per view.
//
// Layouts (as in the Doom 64 splitscreen port, mp_main.c MP_ViewRect):
//   2 players: top / bottom, or side by side (sharedoom_split_side)
//   3 players: one wide view on top, two below
//   4 players: quadrants
//
// Rendering. The renderer's view geometry is global (viewwidth, centerx,
// projection, xtoviewangle, yslopes, distscale, scalelight...). A view's
// geometry depends only on its size, so each size ("shape") is computed once
// and kept in a small cache; switching views of the same size only moves the
// window (columnofs/ylookup), and a size change restores the cached tables
// with memcpy. 2 and 4 players use one shape, 3 players two. Per frame the
// cost is about N renders of a view of 1/N the screen, plus the HUDs.
//
// Projection. A view keeps Doom's scale and crops when it is narrower or
// flatter than the screen: scale = max(w/W, h/H). Top/bottom views keep the
// full horizontal field of view (cropped vertically), quadrants are the
// screen at half size, side-by-side views crop horizontally (as in D64SS).
// The weapon and the status bar are drawn at the view's own size, the
// smaller of its width and height scale (HudWidth), the weapon centred with
// its bottom at the bottom of the 3D part (sd_psprite_dy).
//
// Screen size (screenblocks, the - and + keys). Up to 10 every view ends in
// its player's own classic status bar (st_stuff.c draws it, face and all,
// with per-view face state; it is scaled into the view), and the 3D part is
// the rest of the view; smaller sizes do not shrink the views. 11 and up is
// full screen with the compact HUD. Anything that runs R_ExecuteSetViewSize
// (the screen size, a window resize, light or detail settings) loads the
// full screen's tables, so it bumps sd_viewgen and the shape cache starts
// over; without that, views kept drawing with the full screen's yslopes
// (smeared floors and ceilings) and xtoviewangle.
//
// Palette effects. The 8-bit renderer has one palette for the screen, so a
// red damage flash would hit every view. Splitscreen keeps the palette at 0
// and tints a hurt (or bonus, berserk, radiation suit) player's own view by
// remapping its pixels to the nearest colour of the tinted PLAYPAL palette.
// Invulnerability already is a per-view colormap.
//
// The automap is per view (its own zoom, always following its player) and
// is drawn into a scratch buffer, then copied into the view.
//

#include <stdlib.h>
#include <string.h>
#include <ctype.h>

#include "doomdef.h"
#include "doomstat.h"
#include "deh_str.h"
#include "i_swap.h"
#include "i_system.h"
#include "i_video.h"
#include "m_menu.h"
#include "r_local.h"
#include "r_sky.h"
#include "hu_stuff.h"
#include "st_stuff.h"
#include "v_video.h"
#include "v_trans.h"
#include "w_wad.h"
#include "z_zone.h"
#include "a11y.h"
#include "m_misc.h"
#include "crispy.h"
#include "sd_local.h"
#include "sd_fixes.h"
#ifdef __EMSCRIPTEN__
extern char sd_chatline[80];   // sd_online.c
extern boolean sd_chaton;
#endif

extern int sd_psprite_dy;                       // r_things.c
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
extern int sd_psprite_box[4];                   // r_things.c
#endif
extern pixel_t *ylookup[MAXHEIGHT];             // r_draw.c
extern int columnofs[MAXWIDTH];                 // r_draw.c
extern int screenblocks;                        // m_menu.c
extern void R_SetupFrame(player_t *player);     // r_main.c
extern void SD_AutomapDrawView(pixel_t *buf, int w, int h, player_t *p, fixed_t *scale); // am_map.c

#define FIELDOFVIEW 2048                        // r_main.c
#define DISTMAP 2                               // r_main.c

// [sharedoom] "Facing" (two players across a phone or tablet lying flat, as
// ePSXe's splitscreen for Android): player 2's view is drawn turned 180
// degrees, and in the top/bottom layout it is the top one, so player 2 sits
// across from player 1 and each sees their own view the right way up.
static int split_facing;

#ifdef __EMSCRIPTEN__
EMSCRIPTEN_KEEPALIVE
#endif
void sharedoom_split_facing(int on)
{
    split_facing = on != 0;
}

static boolean Facing(int n)
{
    return split_facing && n == 2;
}

// Turn a rectangle of the framebuffer 180 degrees in place.
static void TurnRect(int x, int y, int w, int h)
{
    int i, j;

    for (j = 0; j < (h + 1) / 2; j++)
    {
        pixel_t *const a = I_VideoBuffer + (y + j) * SCREENWIDTH + x;
        pixel_t *const b = I_VideoBuffer + (y + h - 1 - j) * SCREENWIDTH + x;
        const int n = a == b ? w / 2 : w;
        for (i = 0; i < n; i++)
        {
            const pixel_t t = a[i];
            a[i] = b[w - 1 - i];
            b[w - 1 - i] = t;
        }
    }
}

int SD_SplitViews(void)
{
    return SD_LocalGame() ? sd_local.count : 1;
}

// A view's rectangle in framebuffer pixels.
static void ViewRect(int view, int n, int *x, int *y, int *w, int *h)
{
    const int W = SCREENWIDTH, H = SCREENHEIGHT;
    const int w1 = W / 2, h1 = H / 2;

    *x = 0; *y = 0; *w = W; *h = H;
    switch (n)
    {
        case 2:
            if (sd_split_side)
            {
                *x = view ? w1 : 0;
                *w = view ? W - w1 : w1;
            }
            else
            {
                const int lower = split_facing ? !view : view;   // Facing: player 2 on top
                *y = lower ? h1 : 0;
                *h = lower ? H - h1 : h1;
            }
            break;
        case 3:
            *h = view ? H - h1 : h1;
            if (view)
            {
                *y = h1;
                *x = view == 2 ? w1 : 0;
                *w = view == 2 ? W - w1 : w1;
            }
            break;
        case 4:
            *x = (view & 1) ? w1 : 0;
            *y = (view & 2) ? h1 : 0;
            *w = (view & 1) ? W - w1 : w1;
            *h = (view & 2) ? H - h1 : h1;
            break;
    }
}

// ---- view geometry ---------------------------------------------------------

typedef struct
{
    int stamp;                      // last use (0 = empty)
    // key
    int w, h, nonwide, detail, sb, screenw, screenh, lightlevels, maxlightscale;
    lighttable_t *cmaps;
    lighttable_t ***scalelight;
    // tables
    angle_t clipangle;
    int *viewangletox;              // FINEANGLES/2
    angle_t *xtoviewangle;          // viewwidth+1
    fixed_t *distscale;             // viewwidth
    fixed_t *yslopes;               // LOOKDIRS * h
    lighttable_t **light;           // LIGHTLEVELS * MAXLIGHTSCALE
} shape_t;

static shape_t shapes[2];
static int stampclock;
static shape_t *current;            // shape whose tables are in the renderer now
static int viewgen_seen = -1;       // sd_viewgen the cache was built under

// Scalars of the current view (set for every view).
static struct
{
    int w, h, nonwide, sb;
} geo;

// R_InitTextureMapping (r_main.c) for this view's centre and projection.
static void TextureMapping(void)
{
    const fixed_t focallength = FixedDiv(projection, finetangent[FINEANGLES/4 + FIELDOFVIEW/2]);
    int i, x, t;

    for (i = 0; i < FINEANGLES/2; i++)
    {
        if (finetangent[i] > FRACUNIT*2)
            t = -1;
        else if (finetangent[i] < -FRACUNIT*2)
            t = viewwidth + 1;
        else
        {
            t = FixedMul(finetangent[i], focallength);
            t = (centerxfrac - t + FRACUNIT - 1) >> FRACBITS;
            if (t < -1)
                t = -1;
            else if (t > viewwidth + 1)
                t = viewwidth + 1;
        }
        viewangletox[i] = t;
    }
    // xtoviewangle[x]: the first i with viewangletox[i] <= x. viewangletox
    // falls as i grows, so that i falls as x grows: one pass from the right
    // edge finds every x (a pass from x = 0 would stop at the left edge's i
    // and give every column the same angle, smearing wall textures)
    for (x = viewwidth, i = 0; x >= 0; x--)
    {
        while (viewangletox[i] > x)
            i++;
        xtoviewangle[x] = (i << ANGLETOFINESHIFT) - ANG90;
    }
    for (i = 0; i < FINEANGLES/2; i++)
    {
        if (viewangletox[i] == -1)
            viewangletox[i] = 0;
        else if (viewangletox[i] == viewwidth + 1)
            viewangletox[i] = viewwidth;
    }
    clipangle = xtoviewangle[0];
}

// The tables R_ExecuteSetViewSize computes, for the current scalars.
static void ComputeTables(void)
{
    const fixed_t num = (geo.nonwide << detailshift) / 2 * FRACUNIT;
    int i, j;

    TextureMapping();
    for (i = 0; i < viewheight; i++)
    {
        for (j = 0; j < LOOKDIRS; j++)
        {
            fixed_t dy = ((i - (viewheight/2 + ((j - LOOKDIRMIN) * (1 << crispy->hires)) * geo.sb / 10)) << FRACBITS) + FRACUNIT/2;
            yslopes[j][i] = FixedDiv(num, abs(dy));
        }
    }
    for (i = 0; i < viewwidth; i++)
    {
        distscale[i] = FixedDiv(FRACUNIT, abs(finecosine[xtoviewangle[i] >> ANGLETOFINESHIFT]));
    }
    for (i = 0; i < LIGHTLEVELS; i++)
    {
        const int startmap = ((LIGHTLEVELS - LIGHTBRIGHT - i) * 2) * NUMCOLORMAPS / LIGHTLEVELS;
        for (j = 0; j < MAXLIGHTSCALE; j++)
        {
            int level = startmap - j * NONWIDEWIDTH / (geo.nonwide << detailshift) / DISTMAP;
            level = level < 0 ? 0 : level >= NUMCOLORMAPS ? NUMCOLORMAPS - 1 : level;
            scalelight[i][j] = colormaps + level * 256;
        }
    }
}

static boolean ShapeMatches(const shape_t *s)
{
    return s->stamp && s->w == geo.w && s->h == geo.h && s->nonwide == geo.nonwide
        && s->detail == detailshift && s->sb == geo.sb
        && s->screenw == SCREENWIDTH && s->screenh == SCREENHEIGHT
        && s->lightlevels == LIGHTLEVELS && s->maxlightscale == MAXLIGHTSCALE
        && s->cmaps == colormaps && s->scalelight == scalelight;
}

static void *Grow(void *p, size_t n)
{
    void *q = realloc(p, n ? n : 1);
    if (!q)
    {
        I_Error("Splitscreen: out of memory");
    }
    return q;
}

static void SaveShape(shape_t *s)
{
    int j;

    s->w = geo.w; s->h = geo.h; s->nonwide = geo.nonwide; s->sb = geo.sb;
    s->detail = detailshift;
    s->screenw = SCREENWIDTH; s->screenh = SCREENHEIGHT;
    s->lightlevels = LIGHTLEVELS; s->maxlightscale = MAXLIGHTSCALE;
    s->cmaps = colormaps; s->scalelight = scalelight;
    s->clipangle = clipangle;
    s->viewangletox = Grow(s->viewangletox, sizeof(int) * (FINEANGLES/2));
    s->xtoviewangle = Grow(s->xtoviewangle, sizeof(angle_t) * (viewwidth + 1));
    s->distscale = Grow(s->distscale, sizeof(fixed_t) * viewwidth);
    s->yslopes = Grow(s->yslopes, sizeof(fixed_t) * LOOKDIRS * viewheight);
    s->light = Grow(s->light, sizeof(lighttable_t *) * LIGHTLEVELS * MAXLIGHTSCALE);
    memcpy(s->viewangletox, viewangletox, sizeof(int) * (FINEANGLES/2));
    memcpy(s->xtoviewangle, xtoviewangle, sizeof(angle_t) * (viewwidth + 1));
    memcpy(s->distscale, distscale, sizeof(fixed_t) * viewwidth);
    for (j = 0; j < LOOKDIRS; j++)
        memcpy(s->yslopes + j * viewheight, yslopes[j], sizeof(fixed_t) * viewheight);
    for (j = 0; j < LIGHTLEVELS; j++)
        memcpy(s->light + j * MAXLIGHTSCALE, scalelight[j], sizeof(lighttable_t *) * MAXLIGHTSCALE);
}

static void RestoreShape(const shape_t *s)
{
    int j;

    clipangle = s->clipangle;
    memcpy(viewangletox, s->viewangletox, sizeof(int) * (FINEANGLES/2));
    memcpy(xtoviewangle, s->xtoviewangle, sizeof(angle_t) * (viewwidth + 1));
    memcpy(distscale, s->distscale, sizeof(fixed_t) * viewwidth);
    for (j = 0; j < LOOKDIRS; j++)
        memcpy(yslopes[j], s->yslopes + j * viewheight, sizeof(fixed_t) * viewheight);
    for (j = 0; j < LIGHTLEVELS; j++)
        memcpy(scalelight[j], s->light + j * MAXLIGHTSCALE, sizeof(lighttable_t *) * MAXLIGHTSCALE);
}

// The width of the 4:3 part of a w x h view at the scale of the weapon and
// the status bar: the smaller of its width and height scale, so a view shows
// them as single-player would on a screen of that size.
static int HudWidth(int w, int h)
{
    const int byh = NONWIDEWIDTH * h / SCREENHEIGHT;
    return w < byh ? w : byh;
}

// The status bar's height in a w x h view (0 = no bar).
static int BarHeight(int w, int h, boolean bar)
{
    return bar ? (ST_HEIGHT << crispy->hires) * HudWidth(w, h) / NONWIDEWIDTH : 0;
}

// Make the renderer draw the view in the w x h rectangle at (x, y) of the
// framebuffer, its 3D part the top h3d rows (the status bar below).
static void SetView(int x, int y, int w, int h, int h3d)
{
    const int W = SCREENWIDTH, H = SCREENHEIGHT;
    const int hw = HudWidth(w, h);
    int nw, i;
    shape_t *s;

    // anything that ran R_ExecuteSetViewSize (screen size keys, window
    // resize, light or detail changes) loaded the full screen's tables and
    // may have moved the keys: every cached shape is stale
    if (viewgen_seen != sd_viewgen)
    {
        viewgen_seen = sd_viewgen;
        current = NULL;
        shapes[0].stamp = shapes[1].stamp = 0;
    }

    // scale = max(w/W, h/H), as the width of the 4:3 part of the screen; the
    // whole rectangle sets it, so the status bar crops the view as it does
    // a single-player screen
    nw = NONWIDEWIDTH * w / W;
    if (NONWIDEWIDTH * h / H > nw)
    {
        nw = NONWIDEWIDTH * h / H;
    }
    geo.w = w;
    geo.h = h3d;
    geo.nonwide = nw >> detailshift;
    // free look moves the horizon by the view's scale (r_main.c reads screenblocks)
    geo.sb = (nw * 10 + NONWIDEWIDTH / 2) / NONWIDEWIDTH;
    geo.sb = geo.sb < 1 ? 1 : geo.sb > 10 ? 10 : geo.sb;

    scaledviewwidth = w;
    viewheight = h3d;
    viewwidth = w >> detailshift;
    centerx = viewwidth / 2;
    centery = viewheight / 2;
    centerxfrac = centerx << FRACBITS;
    centeryfrac = centery << FRACBITS;
    projection = (geo.nonwide / 2) << FRACBITS;
    // the weapon at the view's own size (not the projection's, which keeps
    // a top/bottom view's field of view and would draw it screen-sized)
    pspritescale = FRACUNIT * (hw >> detailshift) / ORIGWIDTH;
    pspriteiscale = FRACUNIT * ORIGWIDTH / (hw >> detailshift);
    for (i = 0; i < viewwidth; i++)
    {
        screenheightarray[i] = viewheight;
    }
    flipviewwidth = flipscreenwidth + (crispy->fliplevels ? (SCREENWIDTH - scaledviewwidth) : 0);

    // the size-dependent tables: keep, restore or compute
    if (!current || !ShapeMatches(current))
    {
        current = NULL;
        for (i = 0; i < 2; i++)
        {
            if (ShapeMatches(&shapes[i]))
            {
                current = &shapes[i];
                RestoreShape(current);
                break;
            }
        }
        if (!current)
        {
            current = shapes[0].stamp <= shapes[1].stamp ? &shapes[0] : &shapes[1];
            ComputeTables();
            SaveShape(current);
        }
    }
    current->stamp = ++stampclock;
    yslope = yslopes[LOOKDIRMIN];

    // the window (R_InitBuffer)
    viewwindowx = x;
    viewwindowy = y;
    for (i = 0; i < w; i++)
    {
        columnofs[i] = x + i;
    }
    for (i = 0; i < h3d; i++)
    {
        ylookup[i] = I_VideoBuffer + (y + i) * SCREENWIDTH;
    }

    // Doom places the weapon from the view's centre, its bottom at the
    // bottom of a full-screen view (H * hw / NONWIDEWIDTH rows at its
    // scale): shift it so its bottom is the 3D part's bottom (r_things.c;
    // positive moves it up), centred across as ever
    sd_psprite_dy = (H * hw / NONWIDEWIDTH - h3d) / 2;
}

// ---- palette effects per view ---------------------------------------------

#define STARTREDPALS    1
#define STARTBONUSPALS  9
#define NUMREDPALS      8
#define NUMBONUSPALS    4
#define RADIATIONPAL    13

// ST_doPaletteStuff (st_stuff.c) for any player.
static int PaletteFor(const player_t *plyr)
{
    int cnt = plyr->damagecount * BETWEEN(0, 10, sd_damage_flash) / 10, palette = 0;

    if (plyr->powers[pw_strength])
    {
        const int bzc = 12 - (plyr->powers[pw_strength] >> 6);
        if (bzc > cnt)
            cnt = bzc;
    }
    if (!a11y_palette_changes)
        palette = 0;
    else if (cnt)
    {
        palette = (cnt + 7) >> 3;
        if (palette >= NUMREDPALS)
            palette = NUMREDPALS - 1;
        palette += STARTREDPALS;
    }
    else if (plyr->bonuscount && plyr->health > 0)
    {
        palette = (plyr->bonuscount + 7) >> 3;
        if (palette >= NUMBONUSPALS)
            palette = NUMBONUSPALS - 1;
        palette += STARTBONUSPALS;
    }
    else if (plyr->powers[pw_ironfeet] > 4*32 || plyr->powers[pw_ironfeet] & 8)
        palette = RADIATIONPAL;
    if (gameversion == exe_chex && palette >= STARTREDPALS && palette < STARTREDPALS + NUMREDPALS)
        palette = RADIATIONPAL;
    return palette;
}

static byte tint[14][256];
static boolean tint_ready[14];

// palette k's colours, each as the nearest colour of palette 0
static const byte *Tint(int k)
{
    if (!tint_ready[k])
    {
        const byte *pal = W_CacheLumpName(DEH_String("PLAYPAL"), PU_CACHE);
        const byte *src = pal + k * 768;
        int c, i;

        for (c = 0; c < 256; c++)
        {
            int best = 0, bestd = 0x7fffffff;
            for (i = 0; i < 256; i++)
            {
                const int dr = src[c*3] - pal[i*3], dg = src[c*3+1] - pal[i*3+1], db = src[c*3+2] - pal[i*3+2];
                const int d = dr*dr + dg*dg + db*db;
                if (d < bestd)
                {
                    bestd = d;
                    best = i;
                }
            }
            tint[k][c] = best;
        }
        tint_ready[k] = true;
    }
    return tint[k];
}

static void TintView(int x, int y, int w, int h, int palette)
{
    const byte *map;
    int i, j;

    if (palette <= 0 || palette > 13)
    {
        return;
    }
    map = Tint(palette);
    for (j = 0; j < h; j++)
    {
        pixel_t *row = I_VideoBuffer + (y + j) * SCREENWIDTH + x;
        for (i = 0; i < w; i++)
        {
            row[i] = map[row[i]];
        }
    }
}

// ---- compact HUD -------------------------------------------------------------

static patch_t *tallnum[10], *tallpercent, *keypics[NUMCARDS];
static boolean hud_loaded;

static void LoadHud(void)
{
    char name[9];
    int i;

    if (hud_loaded)
        return;
    for (i = 0; i < 10; i++)
    {
        DEH_snprintf(name, 9, "STTNUM%d", i);
        tallnum[i] = W_CacheLumpName(name, PU_STATIC);
    }
    tallpercent = W_CacheLumpName(DEH_String("STTPRCNT"), PU_STATIC);
    for (i = 0; i < NUMCARDS; i++)
    {
        DEH_snprintf(name, 9, "STKEYS%d", i);
        keypics[i] = W_CacheLumpName(name, PU_STATIC);
    }
    hud_loaded = true;
}

// HUD coordinates are Doom's 320x200 units (V_DrawPatch); views are pixels.
#define UX(px) (((px) >> crispy->hires) - WIDESCREENDELTA)
#define UY(py) ((py) >> crispy->hires)

static patch_t *Glyph(int c)
{
    c = toupper(c);
    return c >= HU_FONTSTART && c <= HU_FONTEND ? hu_font[c - HU_FONTSTART] : NULL;
}

static int TextWidth(const char *s)
{
    int w = 0;
    for (; *s; s++)
    {
        patch_t *p = Glyph(*s);
        w += p ? SHORT(p->width) : 4;
    }
    return w;
}

// Draw up to `right`; returns where the next character would go.
static int DrawText(int x, int y, const char *s, int right, int color)
{
    dp_translation = color == CR_NONE ? NULL : cr[color];
    for (; *s; s++)
    {
        patch_t *p = Glyph(*s);
        const int w = p ? SHORT(p->width) : 4;
        if (x + w > right)
            break;
        if (p)
            V_DrawPatch(x, y, p);
        x += w;
    }
    dp_translation = NULL;
    return x;
}

// A number in the status bar's tall digits, right-aligned at x.
static void DrawTallNum(int x, int y, int n, boolean percent, int color)
{
    dp_translation = color == CR_NONE ? NULL : cr[color];
    if (percent)
    {
        V_DrawPatch(x, y, tallpercent);
    }
    if (n < 0)
        n = 0;
    do
    {
        x -= SHORT(tallnum[0]->width);
        V_DrawPatch(x, y, tallnum[n % 10]);
        n /= 10;
    } while (n);
    dp_translation = NULL;
}

static int AmmoOf(const player_t *p)
{
    weapontype_t w = p->pendingweapon == wp_nochange ? p->readyweapon : p->pendingweapon;
    return weaponinfo[w].ammo == am_noammo ? -1 : p->ammo[weaponinfo[w].ammo];
}

// The message, wrapped onto two lines at most.
static void DrawMessage(int x, int y, int right, const char *msg)
{
    char line[SD_MSGLEN];
    int lines;

    for (lines = 0; *msg && lines < 2; lines++)
    {
        int n = 0, cut = 0, w = 0;
        while (msg[n])
        {
            patch_t *p = Glyph(msg[n]);
            w += p ? SHORT(p->width) : 4;
            if (w > right - x)
                break;
            if (msg[n] == ' ')
                cut = n;
            n++;
        }
        if (msg[n] && cut > 0)
            n = cut;
        memcpy(line, msg, n);
        line[n] = '\0';
        DrawText(x, y, line, right, CR_NONE);
        msg += n;
        while (*msg == ' ')
            msg++;
        y += 9;
    }
}

// The view's HUD over its 3D part (pw x ph at px, py). With the status bar
// only the messages, the chat line and the respawn hint: the bar has the rest.
static void DrawHud(int view, const player_t *p, int px, int py, int pw, int ph, boolean bar)
{
    const int x = UX(px) + 3, right = UX(px + pw) - 3;
    const int top = UY(py) + 2, bottom = UY(py + ph) - 2;
    const boolean big = (pw >> crispy->hires) >= 240;
    const int ammo = AmmoOf(p);
    char buf[32];
    int i, kx, ky;

    LoadHud();

    // messages across the top, as in Doom
    if (sd_views[view].msgtics > 0 && sd_views[view].message[0])
        DrawMessage(x, top, right, !big && sd_views[view].brief[0] ?   // narrow: an obituary's short form
                    sd_views[view].brief : sd_views[view].message);
#ifdef __EMSCRIPTEN__
    // the online chat's input line, in the first view
    if (view == 0 && sd_chaton)
    {
        char line[96];
        M_snprintf(line, sizeof(line), "> %s_", sd_chatline);
        M_ForceUppercase(line);
        DrawText(x, top + 18, line, right, CR_NONE);
    }
#endif

    // frags in deathmatch, bottom right above the ammo (no player name: the user's call)
    buf[0] = '\0';
    if (deathmatch && !bar)
        M_snprintf(buf, sizeof(buf), "FRAGS: %d", SD_Frags(p - players));
    if (buf[0])
        DrawText(right - TextWidth(buf), bottom - (big ? 28 : 18), buf, right + 1, deathmatch ? CR_GOLD : CR_GRAY);

    if (p->playerstate == PST_DEAD)
    {
        const char *t = "PRESS USE TO RESPAWN";
        DrawText((x + right - TextWidth(t)) / 2, (top + bottom) / 2 + 8, t, right, CR_GRAY);
    }

    if (!p->mo || bar)
        return;

    if (big)
    {
        const int y = bottom - SHORT(tallnum[0]->height);
        DrawTallNum(x + 3 * SHORT(tallnum[0]->width), y, p->health, true, CR_NONE);
        DrawTallNum(x + 3 * SHORT(tallnum[0]->width) + 70, y, p->armorpoints, true, CR_GREEN);
        if (ammo >= 0)
            DrawTallNum(right, y, ammo, false, CR_GOLD);
        kx = right - 3 * SHORT(tallnum[0]->width) - 10;
        ky = y;
    }
    else
    {
        const int y = bottom - 8;
        M_snprintf(buf, sizeof(buf), "%d%%", p->health);
        i = DrawText(x, y, buf, right, CR_NONE);
        M_snprintf(buf, sizeof(buf), "%d%%", p->armorpoints);
        DrawText(i + 8, y, buf, right, CR_GREEN);
        if (ammo >= 0)
        {
            M_snprintf(buf, sizeof(buf), "%d", ammo);
            DrawText(right - TextWidth(buf), y, buf, right + 1, CR_GOLD);
        }
        kx = right - 28;
        ky = y;
    }

    // keys: a column of cards left of the ammo (deathmatch gives them all)
    for (i = 0; i < 3 && !deathmatch; i++)
    {
        const int k = p->cards[i + 3] ? i + 3 : p->cards[i] ? i : -1;   // skull or card
        if (k >= 0)
            V_DrawPatch(kx, ky + i * 6 - 4, keypics[k]);
    }
}

// ---- drawing -----------------------------------------------------------------

static pixel_t *scratch;
static int scratch_size;
static boolean palette_set;
#ifdef __EMSCRIPTEN__
// What each view drew last frame (tools/verify/splitscreen.py):
// x, y, w, h, 3D height, bar height, HudWidth, centerx, centery, weapon
// x1, x2, top, bottom (view pixels), SCREENWIDTH, SCREENHEIGHT, projection
#define GEOMLEN 16
static int geometry[MAXPLAYERS][GEOMLEN];

static void Record(int *g, int x, int y, int w, int h, int bh, int hw)
{
    g[0] = x; g[1] = y; g[2] = w; g[3] = h; g[4] = viewheight; g[5] = bh; g[6] = hw;
    g[7] = centerx; g[8] = centery;
    memcpy(g + 9, sd_psprite_box, sizeof(int) * 4);
    g[13] = SCREENWIDTH; g[14] = SCREENHEIGHT; g[15] = projection >> FRACBITS;
}

// The geometry of view v; without splitscreen, the single view's now.
EMSCRIPTEN_KEEPALIVE int *sharedoom_view_geometry(int v)
{
    static int single[GEOMLEN];

    if (SD_SplitViews() > 1)
        return geometry[v & (MAXPLAYERS - 1)];
    Record(single, viewwindowx, viewwindowy, scaledviewwidth, SCREENHEIGHT, SCREENHEIGHT - viewheight, NONWIDEWIDTH);
    return single;
}
#endif

static pixel_t *bars;               // every view's status bar, SCREENWIDTH x ST_HEIGHT rows each
static int bars_size;

// View v's status bar, drawn full size by st_stuff.c into the bottom rows of
// the framebuffer, scaled into the bottom bh rows of its w x h rectangle.
// The 320-unit bar is HudWidth wide and centred; the rest of the row is the
// bar's own surround (the bezel flat of a widescreen bar), carried on with
// the same flat where the source runs out.
static void DrawBar(int view, int x, int y, int w, int h, int bh)
{
    const int sth = ST_HEIGHT << crispy->hires;
    const int hw = HudWidth(w, h);
    const int left = x + (w - hw) / 2;                  // the bar's left edge
    const int sleft = WIDESCREENDELTA << crispy->hires; // ...and in the source
    const pixel_t *const src = bars + view * SCREENWIDTH * sth;
    const byte *const flat = W_CacheLumpName(DEH_String(gamemode == commercial ? "GRNROCK" : "FLOOR7_2"), PU_CACHE);
    int i, j;

    for (j = 0; j < bh; j++)
    {
        const int sy = j * sth / bh;
        const int fy = ((SCREENHEIGHT - sth + sy) & 63) * 64;
        pixel_t *const dst = I_VideoBuffer + (y + h - bh + j) * SCREENWIDTH + x;
        for (i = 0; i < w; i++)
        {
            int num = (x + i - left) * NONWIDEWIDTH, sx = num / hw;
            if (num < 0 && num % hw)
                sx--;                                   // floor
            sx += sleft;
            dst[i] = sx >= 0 && sx < SCREENWIDTH ? src[sy * SCREENWIDTH + sx] : flat[fy + (sx & 63)];
        }
    }
}

void SD_SplitDrawer(void)
{
    const int n = SD_SplitViews();
    const int blocks = screenblocks;
    // the screen size setting as in single-player: up to 10 every view has
    // the status bar (smaller sizes do not shrink the views), 11 and up is
    // full screen with the compact HUD
    const boolean bar = blocks <= 10;
    const int sth = ST_HEIGHT << crispy->hires;
    int v, x, y, w, h, r, bh;

    // the screen palette stays at 0; effects tint each view instead
    if (!palette_set)
    {
        I_SetPalette(W_CacheLumpName(DEH_String("PLAYPAL"), PU_CACHE));
        palette_set = true;
    }

    // every view's status bar first: st_stuff.c draws them in the bottom
    // rows of the framebuffer, which the views then cover
    if (bar)
    {
        if (bars_size < n * SCREENWIDTH * sth)
        {
            bars_size = n * SCREENWIDTH * sth;
            bars = Grow(bars, sizeof(pixel_t) * bars_size);
        }
        for (v = 0; v < n; v++)
        {
            SD_ST_DrawView(v);
            memcpy(bars + v * SCREENWIDTH * sth, I_VideoBuffer + (SCREENHEIGHT - sth) * SCREENWIDTH,
                   sizeof(pixel_t) * SCREENWIDTH * sth);
        }
    }

    for (v = 0; v < n; v++)
    {
        player_t *const p = &players[SD_PLAYER(v)];

        ViewRect(v, n, &x, &y, &w, &h);
        bh = BarHeight(w, h, bar);
        SetView(x, y, w, h, h - bh);
        if (bh)
        {
            DrawBar(v, x, y, w, h, bh);
        }
        if (!p->mo)
        {
            continue;
        }
        pspr_interp = false;      // weapon bob interpolation is single-view
        screenblocks = geo.sb;    // R_SetupFrame: free look at this view's scale
        if (sd_views[v].automap)
        {
            if (scratch_size < w * h)
            {
                scratch = Grow(scratch, sizeof(pixel_t) * w * h);
                scratch_size = w * h;
            }
            R_SetupFrame(p);      // viewx/viewy for the map centre
            SD_AutomapDrawView(scratch, w, h - bh, p, &sd_views[v].amscale);
            for (r = 0; r < h - bh; r++)
            {
                memcpy(I_VideoBuffer + (y + r) * SCREENWIDTH + x, scratch + r * w, sizeof(pixel_t) * w);
            }
        }
        else
        {
            R_RenderPlayerView(p);
            TintView(x, y, w, h, PaletteFor(p));
#ifdef __EMSCRIPTEN__
            Record(geometry[v], x, y, w, h, bh, HudWidth(w, h));
#endif
        }
        screenblocks = blocks;
        DrawHud(v, p, x, y, w, h - bh, bar);
    }
    // Facing: player 2's whole view (3D, HUD, status bar) the other way up
    if (Facing(n))
    {
        ViewRect(1, n, &x, &y, &w, &h);
        TurnRect(x, y, w, h);
    }
    screenblocks = blocks;

    // thin dividers between the views (Facing: view 0 may be the lower one)
    for (v = 0; v < n; v++)
    {
        ViewRect(v, n, &x, &y, &w, &h);
        if (x > 0)
            V_DrawFilledBox(x, y, 1 << crispy->hires, h, 0);
        if (y > 0)
            V_DrawFilledBox(x, y, w, 1 << crispy->hires, 0);
    }
    V_MarkRect(0, 0, SCREENWIDTH, SCREENHEIGHT);
}
