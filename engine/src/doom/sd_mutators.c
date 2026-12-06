//
// [sharedoom] Mutators, after Doom 64 Splitscreen's mp_mutator.c by Vio:
// Item Randomizer, Full Randomizer, Rocket Arena, Super Shotguns and
// Slappers Only. D64SS's Instagib is left out: it is the Unmaker's (a beam
// with endless cells), a Doom 64 weapon, and Doom has nothing like it.
//
// * Item Randomizer: every pickup is a random pickup (weights: weapons 16,
//   ammo, health and armor 8, powerups 5), re-rolled when it respawns.
// * Full Randomizer: items as above, and monsters (24) and scenery (3) join
//   in: any item, monster or decoration may become any of them. A thing
//   that never blocked the way never becomes a solid decoration, a solid one
//   only a smaller one, and a monster only fits where something as big
//   stood. No monsters where the game has none; keys, teleport spots and the
//   monsters a boss map waits on never change. Players spawn with one random
//   weapon and some of its ammo.
// * Rocket Arena: fist and rocket launcher, endless rockets. Placed weapons
//   become health bonuses, ammo armor bonuses.
// * Super Shotguns: fist and super shotgun with 20 shells (the shotgun in
//   Doom 1, unless the shell added Doom II's stand-ins: -sdstandins).
//   Weapons become shells, big ammo boxes of shells.
// * Slappers Only: fists. Weapons become berserk packs, ammo health bonuses.
//
// The loadouts replace the player's weapons on every spawn. The randomizers
// use their own random numbers (never P_Random), seeded from sd_rules.seed
// and the map, so every node rolls the same level.
//

#include <string.h>

#include "doomdef.h"
#include "doomstat.h"
#include "crispy.h"
#include "info.h"
#include "p_local.h"
#include "r_state.h"
#include "sd_mutators.h"
#include "sd_rando.h"
#include "sd_rules.h"

extern int clipammo[NUMAMMO];

static uint32_t mrng = 1;

static int MRandom(int n)       // 0 .. n-1
{
    mrng ^= mrng << 13;
    mrng ^= mrng >> 17;
    mrng ^= mrng << 5;
    return n > 0 ? (int) (mrng % (uint32_t) n) : 0;
}

int SD_Mutators(void)
{
    int m = sd_rules.mutators;

    if (!netgame || SD_RandoOn())
        return 0;   // never single player (D64SS), so never with the Randomizer
    if (m & SD_MUT_FULLRANDOM)
        m &= ~SD_MUT_ITEMRANDOM;
    if (m & SD_MUT_ROCKETS)
        m &= ~(SD_MUT_SSG | SD_MUT_SLAPPERS);
    else if (m & SD_MUT_SSG)
        m &= ~SD_MUT_SLAPPERS;
    return m & 31;
}

#define LOADOUTS (SD_MUT_ROCKETS | SD_MUT_SSG | SD_MUT_SLAPPERS)

void SD_MutatorsLevelStart(void)
{
    mrng = (uint32_t) sd_rules.seed * 2654435761u ^ (uint32_t) (gameepisode * 100 + gamemap) * 7919u ^ 0x9e3779b9u;
    if (!mrng)
        mrng = 1;
}

//
// kinds of things
//

enum { K_NONE, K_WEAPON, K_AMMO, K_SUPPLY, K_POWERUP, K_MONSTER, K_SCENERY };

static boolean Have(int type)   // its sprite is in the game's WADs (no SSG in Doom 1, ...)
{
    int st = mobjinfo[type].spawnstate;
    return st > 0 && sprites[states[st].sprite].numframes > 0;
}

static boolean BigAmmo(int type)
{
    return type == MT_MISC17 || type == MT_MISC23 || type == MT_MISC19 || type == MT_MISC21 || type == MT_MISC24;
}

static int Kind(int type)
{
    switch (type)
    {
    case MT_SHOTGUN: case MT_SUPERSHOTGUN: case MT_CHAINGUN: case MT_MISC25: case MT_MISC26:
    case MT_MISC27: case MT_MISC28:
        return K_WEAPON;
    case MT_CLIP: case MT_MISC17: case MT_MISC18: case MT_MISC19: case MT_MISC20: case MT_MISC21:
    case MT_MISC22: case MT_MISC23: case MT_MISC24:
        return K_AMMO;
    case MT_MISC0: case MT_MISC1: case MT_MISC2: case MT_MISC3: case MT_MISC10: case MT_MISC11:
        return K_SUPPLY;
    case MT_MISC12: case MT_MEGA: case MT_INV: case MT_MISC13: case MT_INS: case MT_MISC14:
    case MT_MISC15: case MT_MISC16:
        return K_POWERUP;
    case MT_POSSESSED: case MT_SHOTGUY: case MT_CHAINGUY: case MT_TROOP: case MT_SERGEANT:
    case MT_SHADOWS: case MT_HEAD: case MT_SKULL: case MT_BRUISER: case MT_KNIGHT: case MT_UNDEAD:
    case MT_FATSO: case MT_BABY: case MT_PAIN: case MT_VILE:
        return K_MONSTER;
    case MT_PLAYER: case MT_TELEPORTMAN: case MT_BOSSBRAIN: case MT_BOSSSPIT: case MT_BOSSTARGET:
    case MT_KEEN: case MT_BARREL: case MT_CYBORG: case MT_SPIDER: case MT_WOLFSS:
    case MT_MISC4: case MT_MISC5: case MT_MISC6: case MT_MISC7: case MT_MISC8: case MT_MISC9:
        return K_NONE;
    default:
        break;
    }
    // decorations: placed things that are neither items nor monsters nor
    // anything that can be shot
    if (type < NUMMOBJTYPES && mobjinfo[type].doomednum > 11 && mobjinfo[type].doomednum < 4000 &&
        !(mobjinfo[type].flags & (MF_SPECIAL | MF_COUNTKILL | MF_SHOOTABLE | MF_MISSILE)))
        return K_SCENERY;
    return K_NONE;
}

static const int weight[] = { 0, 16, 8, 8, 5, 24, 3 };

// the monsters a boss map waits on (A_BossDeath, Keen, the brain) never change
static boolean BossKeep(int type)
{
    if (type == MT_KEEN || type == MT_BOSSBRAIN)
        return true;
    if (gamemode == commercial)
        return gamemap == 7 && (type == MT_FATSO || type == MT_BABY);
    switch (gameepisode * 10 + gamemap)
    {
    case 18: return type == MT_BRUISER;
    case 28: case 46: return type == MT_CYBORG;
    case 38: case 48: return type == MT_SPIDER;
    default: return false;
    }
}

//
// rolls
//

// Draw a thing of the allowed kinds by weight, without replacement, until
// one fits where the old one stood; the old type if none does.
static int Roll(int old, int kinds)
{
    static int pool[NUMMOBJTYPES], wts[NUMMOBJTYPES];
    int i, n = 0, total = 0, tries;
    const mobjinfo_t *o = &mobjinfo[old];

    for (i = 0; i < NUMMOBJTYPES; i++)
    {
        int k = Kind(i);
        if (k == K_NONE || !(kinds & (1 << k)) || !Have(i))
            continue;
        if (k == K_WEAPON && !SD_CellWeapons() && (i == MT_MISC28 || i == MT_MISC25))
            continue;   // plasma and BFG: not in the shareware game (unless stand-ins)
        pool[n] = i;
        wts[n] = weight[k];
        total += wts[n];
        n++;
    }
    for (tries = 0; tries < 64 && total > 0; tries++)
    {
        int r = MRandom(total), j;
        const mobjinfo_t *c;

        for (j = 0; j < n - 1 && r >= wts[j]; j++)
            r -= wts[j];
        c = &mobjinfo[pool[j]];
        if (Kind(pool[j]) == K_SCENERY && (c->flags & MF_SOLID) &&
            (!(o->flags & MF_SOLID) || c->radius > o->radius))
            ;   // a solid decoration only where something as big blocked the way
        else if (Kind(pool[j]) == K_MONSTER && c->radius > MAX(o->radius, 32 * FRACUNIT))
            ;   // a monster only where it fits
        else
            return pool[j];
        total -= wts[j];
        wts[j] = 0;
    }
    return old;
}

#define KB(k) (1 << (k))
#define ITEMKINDS (KB(K_WEAPON) | KB(K_AMMO) | KB(K_SUPPLY) | KB(K_POWERUP))

// a loadout mutator's stand-in for a placed weapon or ammo
static int Swap(int type, int m)
{
    int k = Kind(type);

    if (k != K_WEAPON && k != K_AMMO)
        return type;
    if (m & SD_MUT_ROCKETS)
        return k == K_WEAPON ? MT_MISC2 : MT_MISC3;
    if (m & SD_MUT_SSG)
        return (k == K_WEAPON || !BigAmmo(type)) ? MT_MISC22 : MT_MISC23;
    if (m & SD_MUT_SLAPPERS)
        return k == K_WEAPON ? MT_MISC13 : MT_MISC2;
    return type;
}

int SD_MutatorThing(int type)
{
    int m = SD_Mutators(), k, kinds;

    if (!m)
        return type;
    k = Kind(type);
    if (m & LOADOUTS)
    {
        if (k == K_WEAPON || k == K_AMMO)
            return Swap(type, m);
    }
    if (!(m & (SD_MUT_ITEMRANDOM | SD_MUT_FULLRANDOM)) || k == K_NONE)
        return type;

    kinds = ITEMKINDS;
    if (m & SD_MUT_FULLRANDOM)
    {
        if (k == K_MONSTER && BossKeep(type))
            return type;
        kinds |= KB(K_SCENERY);
        if (!nomonsters)
            kinds |= KB(K_MONSTER);
    }
    else if (k == K_MONSTER || k == K_SCENERY)
        return type;    // the item randomizer: pickups only
    if (m & LOADOUTS)
        kinds &= ~(KB(K_WEAPON) | KB(K_AMMO));
    return Roll(type, kinds);
}

int SD_MutatorRespawn(int type)
{
    int m = SD_Mutators(), k = Kind(type), kinds = ITEMKINDS;

    if (!(m & (SD_MUT_ITEMRANDOM | SD_MUT_FULLRANDOM)) || k < K_WEAPON || k > K_POWERUP)
        return type;
    if (m & LOADOUTS)
        kinds &= ~(KB(K_WEAPON) | KB(K_AMMO));
    return Roll(type, kinds);
}

int SD_MutatorDrop(int type)
{
    int m = SD_Mutators();

    return (m & LOADOUTS) ? Swap(type, m) : type;
}

//
// loadouts
//

void SD_MutatorLoadout(player_t *pl)
{
    int m = SD_Mutators(), w;

    if (!m)
        return;
    if (m & LOADOUTS)
    {
        memset(pl->weaponowned, 0, sizeof(pl->weaponowned));
        memset(pl->ammo, 0, sizeof(pl->ammo));
        pl->weaponowned[wp_fist] = true;
        pl->readyweapon = wp_fist;
        if (m & SD_MUT_ROCKETS)
        {
            pl->weaponowned[wp_missile] = true;
            pl->ammo[am_misl] = pl->maxammo[am_misl];
            pl->readyweapon = wp_missile;
        }
        else if (m & SD_MUT_SSG)
        {
            w = Have(MT_SUPERSHOTGUN) && crispy->havessg ? wp_supershotgun : wp_shotgun;
            pl->weaponowned[w] = true;
            pl->ammo[am_shell] = 20;
            pl->readyweapon = w;
        }
        pl->pendingweapon = wp_nochange;
    }
    else if (m & SD_MUT_FULLRANDOM)
    {
        static const int pick[] = { wp_chainsaw, wp_shotgun, wp_supershotgun, wp_chaingun, wp_missile, wp_plasma, wp_bfg };
        static const int thing[] = { MT_MISC26, MT_SHOTGUN, MT_SUPERSHOTGUN, MT_CHAINGUN, MT_MISC27, MT_MISC28, MT_MISC25 };
        int ok[7], n = 0, i;

        for (i = 0; i < 7; i++)
        {
            if (!Have(thing[i]) || (pick[i] == wp_supershotgun && !crispy->havessg) ||
                (!SD_CellWeapons() && (pick[i] == wp_plasma || pick[i] == wp_bfg)))
                continue;
            ok[n++] = pick[i];
        }
        if (!n)
            return;
        w = ok[MRandom(n)];
        pl->weaponowned[w] = true;
        if (weaponinfo[w].ammo != am_noammo)
        {
            ammotype_t a = weaponinfo[w].ammo;
            pl->ammo[a] = MIN(pl->maxammo[a], pl->ammo[a] + 7 * clipammo[a]);
        }
        pl->readyweapon = w;
        pl->pendingweapon = wp_nochange;
    }
}

void SD_MutatorsTicker(void)
{
    int p;

    if (!(SD_Mutators() & SD_MUT_ROCKETS))
        return;
    for (p = 0; p < MAXPLAYERS; p++)
        if (playeringame[p])
            players[p].ammo[am_misl] = players[p].maxammo[am_misl];
}

int SD_MutatorsSave(byte *buf, int max)
{
    if (max < 4)
        return 0;
    memcpy(buf, &mrng, 4);
    return 4;
}

int SD_MutatorsLoad(const byte *buf, int len)
{
    if (len < 4)
        return 0;
    memcpy(&mrng, buf, 4);
    return 4;
}
