//
// [sharedoom] The Randomizer, ported from PsyDoomX (game/PsyDoom/Randomizer.cpp)
// to Crispy Doom. The same rules, in the same order:
//
//  - Every thing a map placed (doomednum > 0, not a player) is rolled once at
//    level load, after all things have spawned and the specials are set up.
//  - The pool is every placeable type the running game can draw, weighted per
//    type: monster 24, weapon 16, ammo/health/armor 8, powerup 5, scenery 3.
//    Draws are without replacement until a candidate fits; drawing the thing's
//    own type leaves it as it was. Deathmatch-only things take part.
//  - Never replaced (machinery a map depends on): the six keys, the Icon of
//    Sin (brain, shooter, targets), teleport destinations; here also Crispy's
//    MUSINFO sources and MBF push/pull points.
//  - Fit: P_CheckPosition with the candidate's radius, height and flags at the
//    thing's spot; a solid candidate also needs the headroom. Nothing may
//    become a permanent blocker (solid and not shootable) unless it already
//    was one, and then no wider: a pillar never closes a corridor.
//  - A thing a boss special waits on (E1M8's Barons, MAP07's Mancubi and
//    Arachnotrons, the Episode 2-4 bosses, Keens) may only become a monster,
//    and keeps its original type for the special: A_BossDeath / A_KeenDie
//    count what things were placed as, and a rolled one calls the special on
//    death itself (P_KillMobj), as its new death frames may not.
//  - 1 in 12 rolled monsters gets a trait: nightmare (double health, drawn
//    with PSX Doom's subtractive blend), spectre (Doom's fuzz) or transparent
//    (Crispy's translucency).
//  - The sky and the level music are rolled too (from what the game has).
//  - Each level start hands the player one random weapon (chainsaw, shotgun,
//    super shotgun, chaingun, rocket launcher, plasma rifle, BFG; only what the
//    game can use) and five clips of its ammo.
//  - The intermission's kill and item totals are recounted.
//
// Where it differs from PsyDoomX: PsyDoomX seeds from the clock; here the
// seed is the shell's (-sdrando), mixed with the episode and map, so a seed
// rolls the same layout every time (and on a restart). The skill does not
// enter the seed (it only decides which things the map spawns). Its own
// xorshift RNG, never P_Random, so the game's randomness is untouched.
// PSX blend modes become Crispy draw styles (see the traits above).
// The shareware game cannot use the plasma rifle, BFG or cells, so they are
// not in its pool (PsyDoomX leaves out what a game cannot draw; same idea),
// unless the shell added stand-ins (-sdstandins): then a Doom 1 game also has
// Doom II's things (and shareware all of registered Doom's), with art and
// sounds from Doom II, Plutonia, TNT or Freedoom 2 (src/wad/randopool.js).
//

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "doomdef.h"
#include "doomstat.h"
#include "d_items.h"
#include "i_system.h"
#include "info.h"
#include "m_argv.h"
#include "m_misc.h"
#include "v_trans.h"
#include "crispy.h"
#include "p_local.h"
#include "p_spec.h"
#include "r_data.h"
#include "r_local.h"
#include "r_sky.h"
#include "s_sound.h"
#include "sounds.h"
#include "i_swap.h"
#include "w_wad.h"
#include "z_zone.h"
#include "sd_rando.h"
#include "sd_un.h"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define SD_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define SD_EXPORT
#endif

extern boolean P_GiveAmmo(player_t *player, ammotype_t ammo, int num, boolean dropped);
extern boolean P_GiveWeapon(player_t *player, weapontype_t weapon, boolean dropped);
extern void A_BossDeath(mobj_t *mo);
extern void A_Fall(mobj_t *actor);
extern boolean P_CheckMapTag666(void);

// ---- on or off --------------------------------------------------------------------------------

static int rando_arg = -1;       // -1 not read yet, 0 off, 1 on
static uint32_t rando_seed;

static boolean OnePlayer(void)
{
    int i, n = 0;

    for (i = 0; i < MAXPLAYERS; i++)
    {
        n += playeringame[i] != 0;
    }
    return n == 1;
}

boolean SD_RandoOn(void)
{
    if (rando_arg < 0)
    {
        const int i = M_CheckParmWithArgs("-sdrando", 1);

        rando_arg = i > 0;
        if (i > 0)
        {
            rando_seed = (uint32_t) strtoul(myargv[i + 1], NULL, 0);
        }
    }
    return rando_arg && !netgame && !deathmatch && !demoplayback && !demorecording && OnePlayer();
}

boolean SD_Standins(void)
{
    static int on = -1;

    if (on < 0)
    {
        on = M_ParmExists("-sdstandins");
    }
    return on;
}

boolean SD_CellWeapons(void)
{
    return gamemode != shareware || SD_Standins();
}

boolean SD_RandoDmThings(void)
{
    return SD_RandoOn();
}

boolean SD_NoSaves(void)
{
    return SD_RandoOn() || SD_UnOn();
}

// ---- its own random numbers ---------------------------------------------------------------------

static uint32_t rng = 1;

static uint32_t Mix(uint32_t h)
{
    h ^= h >> 16; h *= 0x85ebca6bu;
    h ^= h >> 13; h *= 0xc2b2ae35u;
    h ^= h >> 16;
    return h;
}

// One stream per purpose, so the sky never shifts the things' roll.
static void SeedLevel(uint32_t stream)
{
    rng = Mix(rando_seed ^ Mix((uint32_t) gameepisode * 0x9e3779b1u + (uint32_t) gamemap * 0x7f4a7c15u + stream));
    if (!rng)
    {
        rng = 1;
    }
}

static uint32_t NextRandom(void)
{
    rng ^= rng << 13;
    rng ^= rng >> 17;
    rng ^= rng << 5;
    return rng;
}

static int RandomBelow(int limit)
{
    return limit > 0 ? (int) (NextRandom() % (uint32_t) limit) : 0;
}

// ---- what a thing was -------------------------------------------------------------------------

mobjtype_t SD_OrigType(const mobj_t *mo)
{
    return mo->sd_origtype ? (mobjtype_t) (mo->sd_origtype - 1) : mo->type;
}

// The types whose own death frames call A_BossDeath in Doom.
static boolean IsBossType(mobjtype_t t)
{
    return t == MT_BRUISER || t == MT_CYBORG || t == MT_SPIDER || t == MT_FATSO || t == MT_BABY;
}

boolean SD_BossDeathAllowed(const mobj_t *mo)
{
    return !SD_RandoOn() || IsBossType(SD_OrigType(mo));
}

boolean SD_KeenDieAllowed(const mobj_t *mo)
{
    return !SD_RandoOn() || SD_OrigType(mo) == MT_KEEN;
}

// Does the way on through this map wait for things placed as this type to die?
static boolean IsTriggerType(mobjtype_t t)
{
    if (t == MT_KEEN)
    {
        return true;             // A_KeenDie opens tag 666 on any map
    }
    if (gamemode == commercial)
    {
        return P_CheckMapTag666() && (t == MT_FATSO || t == MT_BABY);
    }
    return IsBossType(t) && SD_CheckBossEnd(t);
}

// A rolled thing whose new death frames would not call its special: call it here. Keyed on
// what it was placed as (inside A_BossDeath too), harmless for anything else.
void SD_RandoKilled(mobj_t *target)
{
    thinker_t *th;
    line_t junk;

    if (!SD_RandoOn() || !target->sd_origtype || SD_OrigType(target) == target->type)
    {
        return;
    }
    if (SD_OrigType(target) == MT_KEEN)
    {
        // A_KeenDie: once every thing placed as a Keen is dead, open tag 666
        for (th = thinkercap.next; th != &thinkercap; th = th->next)
        {
            mobj_t *mo2 = (mobj_t *) th;

            if (th->function.acp1 == (actionf_p1) P_MobjThinker && mo2 != target
             && SD_OrigType(mo2) == MT_KEEN && mo2->health > 0)
            {
                return;
            }
        }
        junk.tag = 666;
        EV_DoDoor(&junk, vld_open);
        return;
    }
    if (IsBossType(SD_OrigType(target)))
    {
        A_BossDeath(target);
    }
}

// ---- the pool ----------------------------------------------------------------------------------

#define WEIGHT_MONSTER   24
#define WEIGHT_WEAPON    16
#define WEIGHT_SUPPLY    8
#define WEIGHT_POWERUP   5
#define WEIGHT_FURNITURE 3
#define TRAIT_CHANCE_ONE_IN 12

enum { TRAIT_NONE, TRAIT_NIGHTMARE, TRAIT_SPECTRE, TRAIT_TRANSPARENT };

static boolean IsProtectedType(mobjtype_t t)
{
    switch (t)
    {
        case MT_MISC4: case MT_MISC5: case MT_MISC6:      // keycards
        case MT_MISC7: case MT_MISC8: case MT_MISC9:      // skull keys
        case MT_BOSSBRAIN: case MT_BOSSSPIT: case MT_BOSSTARGET:
        case MT_TELEPORTMAN:
        case MT_MUSICSOURCE: case MT_PUSH: case MT_PULL:  // Crispy / MBF machinery
            return true;
        default:
            return false;
    }
}

// Types the pool never offers: things Doom itself never had (Crispy's extras).
static boolean IsVanillaType(mobjtype_t t)
{
    return t < MT_EXTRA00 && t != MT_DOGS && t != MT_PLASMA1 && t != MT_SCEPTRE && t != MT_BIBLE
        && t != MT_PUSH && t != MT_PULL && t != MT_MUSICSOURCE;
}

// The shareware game cannot select the plasma rifle or BFG; their cells would be no use.
static boolean IsUnusable(const mobjinfo_t *info)
{
    if (SD_CellWeapons())
    {
        return false;
    }
    switch (info->doomednum)
    {
        case 2004: case 2006: case 2047: case 17:
            return true;
        default:
            return false;
    }
}

static int WeightOfType(mobjtype_t t)
{
    const mobjinfo_t *info = &mobjinfo[t];

    if (info->flags & MF_COUNTKILL)
    {
        return WEIGHT_MONSTER;
    }
    switch (info->doomednum)
    {
        case 2001: case 2002: case 2003: case 2004: case 2005: case 2006: case 82:
            return WEIGHT_WEAPON;
        case 2007: case 2008: case 2010: case 2046: case 2047: case 2048: case 2049: case 17: case 8:
        case 2011: case 2012: case 2014: case 2015: case 2018: case 2019:
            return WEIGHT_SUPPLY;
        case 2013: case 2022: case 2023: case 2024: case 2025: case 2026: case 2045: case 83:
            return WEIGHT_POWERUP;
        default:
            return WEIGHT_FURNITURE;
    }
}

// Can every frame this type may show be drawn? Its spawn sequence and every sequence it can
// enter (walking, attacking, pain, death, gibbing, being raised), followed through nextstate.
static boolean StateDrawable(statenum_t s)
{
    int steps;

    for (steps = 0; s > S_NULL && s < NUMSTATES && steps < 64; steps++)
    {
        const state_t *st = &states[s];
        const int spr = st->sprite;

        if (spr < 0 || spr >= numsprites)
        {
            return false;
        }
        // (TNT1 is never drawn)
        if (spr != SPR_TNT1 && sprites[spr].numframes <= (st->frame & FF_FRAMEMASK))
        {
            return false;
        }
        if (st->nextstate == s)
        {
            break;
        }
        s = st->nextstate;
    }
    return true;
}

// A sprite only ShareDoom's Xbox levels bring (sdxbox.wad: Sewers' Cacodemons and Lost Souls on
// the shareware, src/wad/xbox.js). Outside E1M10 the pool never counts it, so a seed rolls the
// same layout whether this device has downloaded Sewers or not (every node of a room the same);
// on E1M10 itself, which every player there has, Sewers' own monsters (the Cacodemon and the Lost
// Soul) are in it. (sdxbox.wad carries every sprite set Freedoom: Phase 1 has and the shareware
// lacks: the rest, the Cyberdemon's and the Spider Mastermind's among them, stay out everywhere.)
static boolean XboxOnlySprite(int spr)
{
    const int lump = firstspritelump + sprites[spr].spriteframes[0].lump[0];

    if (gamemode != commercial && gameepisode == 1 && gamemap == 10 && (spr == SPR_HEAD || spr == SPR_SKUL))
    {
        return false;
    }
    return lump >= 0 && lump < numlumps && !strcasecmp(W_WadNameForLump(lumpinfo[lump]), "sdxbox.wad");
}

static boolean IsTypeDrawable(mobjtype_t t)
{
    const mobjinfo_t *info = &mobjinfo[t];
    const int spr = info->spawnstate > S_NULL && info->spawnstate < NUMSTATES ? states[info->spawnstate].sprite : -1;

    if (spr < 0 || spr >= numsprites || sprites[spr].numframes <= 0 || XboxOnlySprite(spr))
    {
        return false;
    }
    return StateDrawable(info->spawnstate) && StateDrawable(info->seestate) && StateDrawable(info->painstate)
        && StateDrawable(info->meleestate) && StateDrawable(info->missilestate) && StateDrawable(info->deathstate)
        && StateDrawable(info->xdeathstate) && StateDrawable(info->raisestate);
}

static mobjtype_t pool[NUMMOBJTYPES];
static int pool_weight[NUMMOBJTYPES];
static int pool_n;

static void BuildPool(void)
{
    int i;

    pool_n = 0;
    for (i = 0; i < NUMMOBJTYPES; i++)
    {
        const mobjtype_t t = (mobjtype_t) i;

        if (mobjinfo[i].doomednum <= 0 || !IsVanillaType(t) || IsProtectedType(t)
         || IsUnusable(&mobjinfo[i]) || !IsTypeDrawable(t))
        {
            continue;
        }
        pool[pool_n] = t;
        pool_weight[pool_n] = WeightOfType(t);
        pool_n++;
    }
}

static mobjtype_t remaining[NUMMOBJTYPES];
static int remaining_weight[NUMMOBJTYPES];
static int remaining_n;

static boolean DrawCandidate(mobjtype_t *out)
{
    int total = 0, roll, idx, i;

    if (remaining_n <= 0)
    {
        return false;
    }
    for (i = 0; i < remaining_n; i++)
    {
        total += remaining_weight[i];
    }
    roll = RandomBelow(total);
    idx = remaining_n - 1;
    for (i = 0; i < remaining_n; i++)
    {
        roll -= remaining_weight[i];
        if (roll < 0)
        {
            idx = i;
            break;
        }
    }
    *out = remaining[idx];
    remaining_n--;
    remaining[idx] = remaining[remaining_n];
    remaining_weight[idx] = remaining_weight[remaining_n];
    return true;
}

// ---- fitting -----------------------------------------------------------------------------------

static boolean IsPermanentBlocker(const mobjinfo_t *info)
{
    return (info->flags & MF_SOLID) && !(info->flags & MF_SHOOTABLE);
}

static boolean CandidateFits(mobj_t *mo, mobjtype_t candidate)
{
    const mobjinfo_t *info = &mobjinfo[candidate];
    const fixed_t r = mo->radius, h = mo->height;
    const int fl = mo->flags;
    boolean ok, headroom;

    if (IsPermanentBlocker(info))
    {
        const mobjinfo_t *orig = &mobjinfo[SD_OrigType(mo)];

        if (!IsPermanentBlocker(orig) || info->radius > orig->radius)
        {
            return false;
        }
    }
    mo->radius = info->radius;
    mo->height = info->height;
    mo->flags = info->flags;
    ok = P_CheckPosition(mo, mo->x, mo->y);
    headroom = tmceilingz - tmfloorz >= info->height;
    mo->radius = r;
    mo->height = h;
    mo->flags = fl;
    if (!ok)
    {
        return false;
    }
    // only a solid thing needs the headroom: something you walk through can share the space
    return !(info->flags & MF_SOLID) || headroom;
}

// ---- turning a thing into another ---------------------------------------------------------------

static int stats[16];            // see sharedoom_rando_status

static void MaybeGiveTrait(mobj_t *mo)
{
    if (!(mo->flags & MF_COUNTKILL) || RandomBelow(TRAIT_CHANCE_ONE_IN) != 0)
    {
        return;
    }
    mo->flags &= ~(MF_SHADOW | MF_TRANSLUCENT);
    switch (RandomBelow(3))
    {
        case 0:
            mo->sd_trait = TRAIT_NIGHTMARE;
            mo->health *= 2;
            stats[10]++;
            break;
        case 1:
            mo->sd_trait = TRAIT_SPECTRE;
            mo->flags |= MF_SHADOW;
            stats[11]++;
            break;
        default:
            mo->sd_trait = TRAIT_TRANSPARENT;
            mo->flags |= MF_TRANSLUCENT;
            stats[12]++;
            break;
    }
}

static void MorphThing(mobj_t *mo, mobjtype_t t)
{
    mobjinfo_t *info = &mobjinfo[t];
    const int kept = mo->flags & MF_AMBUSH;    // deafness belongs to the spot
    state_t *st;

    if (!mo->sd_origtype)
    {
        mo->sd_origtype = mo->type + 1;
    }
    P_UnsetThingPosition(mo);
    mo->type = t;
    mo->info = info;
    mo->radius = info->radius;
    mo->height = info->height;
    mo->health = info->spawnhealth;
    mo->flags = info->flags | kept;
    if (gameskill != sk_nightmare)
    {
        mo->reactiontime = info->reactiontime;
    }
    P_SetThingPosition(mo);
    mo->floorz = mo->subsector->sector->floorheight;
    mo->ceilingz = mo->subsector->sector->ceilingheight;
    mo->z = (info->flags & MF_SPAWNCEILING) ? mo->ceilingz - info->height : mo->floorz;

    // by hand, as P_SpawnMobj: the spawn state's action (A_Look) must not run yet
    st = &states[info->spawnstate];
    mo->state = st;
    mo->tics = st->tics;
    mo->sprite = st->sprite;
    mo->frame = st->frame;

    // [crispy] height of the spawn state's first sprite (P_SpawnMobj)
    if (!info->actualheight)
    {
        const spritedef_t *sprdef = &sprites[mo->sprite];

        if (!sprdef->numframes || !(mo->flags & (MF_SOLID | MF_SHOOTABLE)))
        {
            info->actualheight = info->height;
        }
        else
        {
            const spriteframe_t *f = &sprdef->spriteframes[mo->frame & FF_FRAMEMASK];
            const patch_t *patch = W_CacheLumpNum(f->lump[0] + firstspritelump, PU_CACHE);

            info->actualheight = ((SHORT(patch->height) + 7) >> 3) << (FRACBITS + 3);
        }
    }
    mo->interp = false;
    mo->oldx = mo->x;
    mo->oldy = mo->y;
    mo->oldz = mo->z;
    mo->oldangle = mo->angle;

    MaybeGiveTrait(mo);

    // stagger the animation as spawning does
    if (mo->tics > 0)
    {
        mo->tics = 1 + RandomBelow(mo->tics);
    }
}

// ---- the starting weapon ----------------------------------------------------------------------

static const struct { weapontype_t weapon; ammotype_t ammo; } starting[] = {
    { wp_chainsaw, am_noammo }, { wp_shotgun, am_shell }, { wp_supershotgun, am_shell },
    { wp_chaingun, am_clip }, { wp_missile, am_misl }, { wp_plasma, am_cell }, { wp_bfg, am_cell },
};

static boolean WeaponUsable(weapontype_t w)
{
    if (w == wp_supershotgun && !crispy->havessg)
    {
        return false;
    }
    if ((w == wp_plasma || w == wp_bfg) && !SD_CellWeapons())
    {
        return false;
    }
    return StateDrawable(weaponinfo[w].readystate) && StateDrawable(weaponinfo[w].atkstate);
}

static void GrantStartingWeapon(void)
{
    int ok[arrlen(starting)], n = 0, i;
    player_t *p = &players[consoleplayer];

    if (!p->mo)
    {
        return;
    }
    for (i = 0; i < (int) arrlen(starting); i++)
    {
        if (WeaponUsable(starting[i].weapon))
        {
            ok[n++] = i;
        }
    }
    if (!n)
    {
        return;
    }
    SeedLevel(0x165667b1u);
    i = ok[RandomBelow(n)];
    P_GiveWeapon(p, starting[i].weapon, false);
    if (starting[i].ammo != am_noammo)
    {
        P_GiveAmmo(p, starting[i].ammo, 5, false);
    }
    stats[8] = starting[i].weapon;
}

// ---- the level ------------------------------------------------------------------------------------

void SD_RandoLevel(void)
{
    thinker_t *th;

    if (!SD_RandoOn())
    {
        return;
    }
    memset(stats, 0, sizeof(stats));
    stats[0] = 1;
    stats[1] = (int) rando_seed;
    BuildPool();
    stats[2] = pool_n;
    SeedLevel(0);
    for (th = thinkercap.next; th != &thinkercap && pool_n; th = th->next)
    {
        mobj_t *mo = (mobj_t *) th;
        mobjtype_t candidate;
        boolean mustkill, settled = false;

        if (th->function.acp1 != (actionf_p1) P_MobjThinker || mo->player)
        {
            continue;
        }
        if (IsProtectedType(mo->type))
        {
            stats[5]++;
            continue;
        }
        if (mobjinfo[mo->type].doomednum <= 0)
        {
            continue;
        }
        mustkill = IsTriggerType(mo->type);
        memcpy(remaining, pool, sizeof(pool[0]) * pool_n);
        memcpy(remaining_weight, pool_weight, sizeof(pool_weight[0]) * pool_n);
        remaining_n = pool_n;
        stats[3]++;
        while (DrawCandidate(&candidate))
        {
            if (candidate == mo->type)
            {
                stats[5]++;            // rolled itself
                settled = true;
                break;
            }
            if (mustkill && !(mobjinfo[candidate].flags & MF_COUNTKILL))
            {
                continue;
            }
            if (!CandidateFits(mo, candidate))
            {
                continue;
            }
            MorphThing(mo, candidate);
            stats[4]++;
            settled = true;
            break;
        }
        if (!settled)
        {
            stats[6]++;                // nothing in the pool fits here
        }
    }

    // the intermission's totals describe what is in the level now
    totalkills = totalitems = 0;
    for (th = thinkercap.next; th != &thinkercap; th = th->next)
    {
        const mobj_t *mo = (const mobj_t *) th;

        if (th->function.acp1 != (actionf_p1) P_MobjThinker)
        {
            continue;
        }
        totalkills += (mo->flags & MF_COUNTKILL) != 0;
        totalitems += (mo->flags & MF_COUNTITEM) != 0;
    }
    GrantStartingWeapon();
}

// ---- sky and music ----------------------------------------------------------------------------------

void SD_RandoSky(void)
{
    static const char *const names[] = { "SKY1", "SKY2", "SKY3", "SKY4" };
    int tex[arrlen(names)], n = 0, i;

    if (!SD_RandoOn() || skytexture < 0)
    {
        return;
    }
    for (i = 0; i < (int) arrlen(names); i++)
    {
        const int t = R_CheckTextureNumForName(names[i]);

        if (t >= 0)
        {
            tex[n++] = t;
        }
    }
    if (n)
    {
        SeedLevel(0x5bd1e995u);
        skytexture = tex[RandomBelow(n)];
        stats[9] = skytexture;
    }
}

int SD_RandoMusic(int mnum)
{
    int list[NUMMUSIC], n = 0, i;
    const int first = gamemode == commercial ? mus_runnin : mus_e1m1;
    const int last = gamemode == commercial ? mus_ultima : mus_e4m9;

    if (!SD_RandoOn() || mnum <= mus_None)
    {
        return mnum;
    }
    for (i = first; i <= last; i++)
    {
        char name[9];

        M_snprintf(name, sizeof(name), "d_%s", S_music[i].name);
        if (W_CheckNumForName(name) >= 0)
        {
            list[n++] = i;
        }
    }
    if (!n)
    {
        return mnum;
    }
    SeedLevel(0x27d4eb2du);
    mnum = list[RandomBelow(n)];
    stats[13] = mnum;
    return mnum;
}

// ---- the nightmare look --------------------------------------------------------------------------

// PSX Doom draws a nightmare thing (MF_BLEND_SUBTRACT) with the GPU's subtractive blend at full
// opacity: per 5-bit channel, background minus the sector-lit sprite texel, floored at 0. As
// ported from PsyDoom by BodbDearg (Darragh Coy), itself built on the reverse engineering of
// PSXDOOM-RE by Erick194 (Erick Vasquez Garcia): simple_gpu/Gpu.cpp colorBlend(Subtract) and
// game/Doom/Renderer/r_things.cpp (GPL-3.0). Here, for Doom's 256 colors, a 64K table like
// Crispy's tranmap ([background << 8 | lit texel] -> nearest palette color), drawn with
// tlcolfunc. Rendering only: nothing the game simulates depends on it.

int sd_nightmare_drawn;

byte *SD_NightmareMap(void)
{
    static byte *map;

    if (!map)
    {
        byte *pal = W_CacheLumpName("PLAYPAL", PU_STATIC);
        byte *out;
        int bg, fg, c;

        map = Z_Malloc(256 * 256, PU_STATIC, 0);
        out = map;
        for (bg = 0; bg < 256; bg++)
        {
            for (fg = 0; fg < 256; fg++)
            {
                int rgb[3];

                for (c = 0; c < 3; c++)
                {
                    const int v = (pal[bg * 3 + c] >> 3) - (pal[fg * 3 + c] >> 3);

                    rgb[c] = v > 0 ? v << 3 : 0;
                }
                *out++ = V_GetPaletteIndex(pal, rgb[0], rgb[1], rgb[2]);
            }
        }
        W_ReleaseLumpName("PLAYPAL");
    }
    return map;
}

// Tests only: the trait of the thing sharedoom_test_spawn made last.
static mobj_t *test_spawned;

SD_EXPORT int sharedoom_test_trait(int trait)
{
    if (!test_spawned || gamestate != GS_LEVEL || netgame || demoplayback)
    {
        return 0;
    }
    test_spawned->sd_trait = trait;
    return 1;
}

// Tests only: one pickup of a type touched by player 1 at once. Its health afterwards.
SD_EXPORT int sharedoom_test_touch(int type)
{
    mobj_t *pmo = players[consoleplayer].mo;
    mobj_t *mo;

    if (gamestate != GS_LEVEL || netgame || demoplayback || !pmo || type < 0 || type >= NUMMOBJTYPES)
    {
        return -1;
    }
    mo = P_SpawnMobj(pmo->x, pmo->y, pmo->z, type);
    if (mo->flags & MF_SPECIAL)
    {
        P_TouchSpecialThing(mo, pmo);
    }
    if (mo->thinker.function.acp1 == (actionf_p1) P_MobjThinker && (mo->flags & MF_SPECIAL))
    {
        P_RemoveMobj(mo);        // not taken: gone anyway
        return -2;
    }
    return players[consoleplayer].health;
}

// ---- for the shell and the tests --------------------------------------------------------------------

// [0] on, [1] seed, [2] pool size, [3] things rolled, [4] changed, [5] left as they were,
// [6] nothing fit, [7] pooled types with a frame missing (always 0), [8] starting weapon,
// [9] sky texture, [10..12] nightmare / spectre / transparent, [13] music,
// [14] stand-ins loaded, [15] sprites drawn with the nightmare blend so far
SD_EXPORT int *sharedoom_rando_status(void)
{
    static int out[16];
    int i, bad = 0;

    if (SD_RandoOn())
    {
        BuildPool();
        for (i = 0; i < pool_n; i++)
        {
            bad += !IsTypeDrawable(pool[i]);
        }
        stats[2] = pool_n;
    }
    stats[7] = bad;
    stats[0] = SD_RandoOn();
    stats[14] = SD_Standins();
    stats[15] = sd_nightmare_drawn;
    memcpy(out, stats, sizeof(out));
    return out;
}

// The pool's types (mobjtype_t numbers): sharedoom_rando_pool(i) for i < status[2].
SD_EXPORT int sharedoom_rando_pool(int i)
{
    return i >= 0 && i < pool_n ? (int) pool[i] : -1;
}

// Every thing in the level, for the tests: [n, then n x (placed as, type, x, y, flags, trait)].
SD_EXPORT int *sharedoom_rando_dump(void)
{
    static int out[1 + 6 * 2048];
    thinker_t *th;
    int n = 0;

    if (gamestate == GS_LEVEL)
    {
        for (th = thinkercap.next; th != &thinkercap && n < 2048; th = th->next)
        {
            const mobj_t *mo = (const mobj_t *) th;
            int *o = &out[1 + 6 * n];

            if (th->function.acp1 != (actionf_p1) P_MobjThinker || mo->player || mobjinfo[SD_OrigType(mo)].doomednum <= 0)
            {
                continue;
            }
            o[0] = SD_OrigType(mo);
            o[1] = mo->type;
            o[2] = mo->x >> FRACBITS;
            o[3] = mo->y >> FRACBITS;
            o[4] = mo->flags;
            o[5] = mo->sd_trait;
            n++;
        }
    }
    out[0] = n;
    return out;
}

// Tests only: kill every thing placed as this type (as player 1's kill). Single player.
SD_EXPORT int sharedoom_test_kill_placed(int type)
{
    thinker_t *th, *next;
    int n = 0;

    if (gamestate != GS_LEVEL || netgame || demoplayback || !players[consoleplayer].mo)
    {
        return 0;
    }
    for (th = thinkercap.next; th != &thinkercap; th = next)
    {
        mobj_t *mo = (mobj_t *) th;

        next = th->next;
        if (th->function.acp1 == (actionf_p1) P_MobjThinker && !mo->player && SD_OrigType(mo) == type
         && mo->health > 0 && (mo->flags & MF_SHOOTABLE))
        {
            P_DamageMobj(mo, NULL, players[consoleplayer].mo, mo->health + 10000);
            n++;
        }
    }
    return n;
}

// Tests only: the floor height of the sectors tagged 666 (the boss special's), or -32768.
SD_EXPORT int sharedoom_test_tag666_floor(void)
{
    int i;

    for (i = 0; i < numsectors; i++)
    {
        if (sectors[i].tag == 666)
        {
            return sectors[i].floorheight >> FRACBITS;
        }
    }
    return -32768;
}

// Tests only: one thing of a type, dist units in front of player 1, standing still.
SD_EXPORT int sharedoom_test_spawn(int type, int dist)
{
    mobj_t *pmo = players[consoleplayer].mo;
    mobj_t *mo;
    angle_t a;

    if (gamestate != GS_LEVEL || netgame || demoplayback || !pmo || type < 0 || type >= NUMMOBJTYPES)
    {
        return 0;
    }
    a = pmo->angle >> ANGLETOFINESHIFT;
    mo = P_SpawnMobj(pmo->x + dist * finecosine[a], pmo->y + dist * finesine[a], ONFLOORZ, type);
    mo->angle = pmo->angle + ANG180;
    mo->flags &= ~(MF_COUNTKILL | MF_SHOOTABLE | MF_SOLID);
    mo->tics = -1;               // stays in its first frame, does nothing
    test_spawned = mo;
    return 1;
}
