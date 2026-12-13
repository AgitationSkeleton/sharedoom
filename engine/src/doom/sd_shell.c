//
// [sharedoom] Settings and view changes from the web shell, applied while
// the game runs (no restart): any config variable by name, then the side
// effects Crispy's own menus would trigger (re-init video, volumes, view
// size). Video changes run after the current frame, through Crispy's
// post-rendering hook, exactly like its widescreen and hi-res toggles.
//

#include "doomdef.h"
#include "doomstat.h"
#include "m_config.h"
#include "m_menu.h"
#include "r_local.h"
#include "s_sound.h"
#include "i_video.h"
#include "crispy.h"
#include "g_game.h"
#include "p_saveg.h"
#include "m_misc.h"
#include "p_local.h"
#include <string.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#include "sd_rando.h"
#define SD_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define SD_EXPORT
#endif

extern void AM_LevelInit(boolean reinit);
extern void EnableLoadingDisk(void);
extern void I_ReInitGraphics(int reinit);
extern void I_SD_Resize(int w, int h);
extern void ST_Start(void);

int sd_fix_ouchface = 1;
int sd_fix_medikit = 1;
int sd_damage_flash = 10;   // tenths of the damage red (Options > Video > Damage flash)

extern void R_InitLightTables(void);
extern void P_SegLengths(boolean contrast_only);

enum
{
    SD_APPLY_VIDEO = 1,     // hi-res, aspect ratio, view size in pixels
    SD_APPLY_SOUND = 2,     // effect and music volume
    SD_APPLY_VIEW  = 4,     // screenblocks (status bar on/off)
    SD_APPLY_LIGHT = 8,     // smooth lighting: light tables and fake contrast
    SD_APPLY_MUSIC = 16,    // music synth: the music module is rebuilt, the song starts again
};

extern void S_SD_RestartMusic(void);

static int pending;

static void SD_ApplyHook(void)
{
    int f = pending;
    pending = 0;

    if (f & SD_APPLY_VIDEO)
    {
        I_ReInitGraphics(REINIT_FRAMEBUFFERS | REINIT_TEXTURES | REINIT_ASPECTRATIO);
        R_ExecuteSetViewSize();
        R_FillBackScreen();
        EnableLoadingDisk();
        AM_LevelInit(true);
        // the status bar lives in the old framebuffer: draw it afresh
        if (gamestate == GS_LEVEL)
        {
            ST_Start();
        }
    }
    if (f & SD_APPLY_SOUND)
    {
        S_SetSfxVolume(sfxVolume * 8);
        S_SetMusicVolume(musicVolume * 8);
    }
    if (f & SD_APPLY_LIGHT)
    {
        R_InitLightTables();
        R_ExecuteSetViewSize();
        P_SegLengths(true);
    }
    if (f & SD_APPLY_VIEW)
    {
        R_SetViewSize(screenblocks, detailLevel);
    }
    if (f & SD_APPLY_MUSIC)
    {
        S_SD_RestartMusic();
    }
}

static void SD_Schedule(int flags)
{
    pending |= flags;
    if (pending)
    {
        crispy->post_rendering_hook = SD_ApplyHook;
    }
}

// Set one config variable (as written in the .cfg files). Returns 1 if known.
SD_EXPORT int sharedoom_set_var(const char *name, const char *value)
{
    if (!M_SetVariable(name, value))
    {
        return 0;
    }
    // Coloured blood: Lost Souls bleed puffs only with "all", as Crispy's menu sets them
    if (!strcmp(name, "crispy_coloredblood") && gamestate == GS_LEVEL)
    {
        thinker_t *th;

        for (th = thinkercap.next; th && th != &thinkercap; th = th->next)
        {
            mobj_t *mo = (mobj_t *) th;

            if (th->function.acp1 == (actionf_p1) P_MobjThinker && mo->type == MT_SKULL)
            {
                if (crispy->coloredblood == COLOREDBLOOD_ALL)
                    mo->flags |= MF_NOBLOOD;
                else
                    mo->flags &= ~MF_NOBLOOD;
            }
        }
    }
    return 1;
}

// Read an integer config variable back (tests, diagnostics).
SD_EXPORT int sharedoom_get_var(const char *name)
{
    return M_GetIntVariable(name);
}

extern int sharedoom_redraw;     // sd_web.c: a held paused frame is drawn again

SD_EXPORT void sharedoom_apply(int flags)
{
    SD_Schedule(flags);
    sharedoom_redraw = 35;       // (applied from the rendering hook: frames must be drawn; a second's worth)
}

SD_EXPORT void sharedoom_resize(int w, int h)
{
    I_SD_Resize(w, h);
    SD_Schedule(SD_APPLY_VIDEO);
    sharedoom_redraw = 35;      // (the canvas takes its new size over the next frames)
}

// Crispy's save pages (m_menu.c): P_SaveGameFile(slot) is doomsav<10 * savepage + slot>.dsg,
// and a save's slot travels in the ticcmd in 3 bits (0-7), the page beside it.
extern int savepage;

// The path of save file number n (doomsav<n>.dsg), whatever page is set.
static char *SD_SaveFile(int n)
{
    int page = savepage;
    char *path;

    savepage = 0;
    path = P_SaveGameFile(n);
    savepage = page;
    return path;
}

// Save the running game: the shell's Save Game menu, and the asset swap
// (save, restart the engine with other WADs, -loadgame). n is Crispy's file
// number, page * 10 + slot (slot 0-7). The save happens on the next tic
// through G_SaveGame, so "game saved." shows as in vanilla; the shell reads
// the file back and keeps it. Returns 0 where saving is not possible.
SD_EXPORT int sharedoom_save(int n, const char *description)
{
    char desc[SAVESTRINGSIZE];

    if (gamestate != GS_LEVEL || netgame || demoplayback || !usergame
     || n < 0 || n % 10 > 7 || SD_NoSaves()) // (Randomizer, Ultra Nightmare: no saves)
    {
        return 0;
    }
    M_StringCopy(desc, description && *description ? description : "SHAREDOOM", sizeof(desc));
    savepage = n / 10;
    G_SaveGame(n % 10, desc);
    return 1;
}

// [sharedoom] Load save file number n into the running game (the shell wrote
// it to sharedoom_save_path(n) first). Single player only: never in a
// netgame or during a demo. The load happens on the next tic (G_LoadGame).
SD_EXPORT int sharedoom_load(int n)
{
    if (netgame || demoplayback || SD_NoSaves()) // (Randomizer, Ultra Nightmare: no loads)
    {
        return 0;
    }
    G_LoadGame(SD_SaveFile(n));
    return 1;
}

SD_EXPORT const char *sharedoom_save_path(int n)
{
    return SD_SaveFile(n);
}

// [sharedoom] Tests only (tools/verify/blood.py): n x 3 blood drops hanging
// still in front of player 1, dist units away. Single player, never in a demo.
SD_EXPORT int sharedoom_test_blood(int n, int dist)
{
    mobj_t *pmo = players[consoleplayer].mo;
    int i, row;

    if (gamestate != GS_LEVEL || netgame || demoplayback || !pmo)
    {
        return 0;
    }
    for (row = 0; row < 3; row++)
    {
        for (i = 0; i < n; i++)
        {
            const angle_t a = pmo->angle >> ANGLETOFINESHIFT;
            const angle_t s = (pmo->angle + ANG90) >> ANGLETOFINESHIFT;
            const fixed_t side = (i - n / 2) * 6 * FRACUNIT;
            mobj_t *mo = P_SpawnMobj(pmo->x + dist * finecosine[a] + FixedMul(side, finecosine[s]),
                                     pmo->y + dist * finesine[a] + FixedMul(side, finesine[s]),
                                     pmo->z + (30 + row * 6) * FRACUNIT, MT_BLOOD);
            P_SetMobjState(mo, S_BLOOD1);
            mo->tics = -1;
            mo->momz = 0;
            mo->flags |= MF_NOGRAVITY;
            mo->target = pmo;
        }
    }
    return n * 3;
}

// [sharedoom] Tests only: a row of corpses and gibs in front of player 1.
SD_EXPORT int sharedoom_test_corpses(int dist)
{
    static const statenum_t row[] = { S_POSS_DIE5, S_POSS_XDIE9, S_TROO_DIE5, S_TROO_XDIE8,
                                      S_PLAY_DIE7, S_PLAY_XDIE9, S_SARG_DIE6, S_GIBS };
    const int n = arrlen(row);
    mobj_t *pmo = players[consoleplayer].mo;
    int i;

    if (gamestate != GS_LEVEL || netgame || demoplayback || !pmo)
    {
        return 0;
    }
    for (i = 0; i < n; i++)
    {
        const angle_t a = pmo->angle >> ANGLETOFINESHIFT;
        const angle_t s = (pmo->angle - ANG90) >> ANGLETOFINESHIFT;
        const fixed_t side = (i * 2 - (n - 1)) * 20 * FRACUNIT;
        mobj_t *mo = P_SpawnMobj(pmo->x + dist * finecosine[a] + FixedMul(side, finecosine[s]),
                                 pmo->y + dist * finesine[a] + FixedMul(side, finesine[s]),
                                 ONFLOORZ, MT_BLOOD);
        P_SetMobjState(mo, row[i]);
        mo->tics = -1;
        mo->target = pmo;
    }
    return n;
}
