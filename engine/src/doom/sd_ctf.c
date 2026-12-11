//
// [sharedoom] Capture the flag, after Doom 64 Splitscreen's mp_ctf.c by Vio.
//
// Doom and Freedoom maps have no CTF things, so (as D64SS) the bases come
// from the map's deathmatch starts: the two starts farthest apart (by
// |dx|+|dy|) are the red and the blue base, and every other start belongs
// to the nearer base, as that team's spawn spot. CTF keeps every start of
// the map, up to 32 as D64SS (the game itself keeps Doom's first 10, which
// on a symmetric map with more can leave the pair lopsided). A map with
// fewer than two gets its player starts added. A per-map table (below)
// swaps the bases where the map's colours say so. Pickups lying on a base
// are moved aside.
//
// The flags are their own things (MT_SDREDFLAG, MT_SDBLUEFLAG, after every
// other type) that look like the red and blue skull keys - demon skulls, as
// D64SS used its demon keys - but drawn as artifacts: full bright, blinking
// between the keys' two frames, twice the size, floating 16 units above the
// floor with a gentle bob. The IWAD's own sprites, untranslated (they are
// red and blue already); an IWAD without skull keys (shareware Doom) gets
// the keycards. (The floating skull rock, FSKU, was the other choice: in
// Freedoom it is a brain under a dome, not a skull.) The float, the bob and
// the size are drawn only (SD_CTFFlagFloat, r_things.c): the game, its RNG
// and the state hash never see them, and the bob follows leveltime, the
// same on every node. A taken flag leaves a ghost (the skull drawn as a
// shadow) at its base, and floats above its carrier's head. The carrier's
// status bar shows the flag in the key boxes.
//
// Rules (as D64SS):
// * Touch the other team's flag (at its base or dropped): you carry it.
// * Touch your own dropped flag: it goes home at once.
// * Touch your own flag at its base while carrying theirs: a capture. Your
//   flag must be at home to capture.
// * A carrier who dies drops the flag where they fell; after 10 seconds it
//   goes home by itself. A carrier who leaves the game: the flag goes home.
// * The score is captures only; the capture limit ends the map.
//
// All state is plain numbers (sd_flags, sd_captures) plus the flag mobjs,
// which the savegame keeps (their role is in their health: they are never
// shot), so a drop-in joiner's snapshot carries everything.
//

#include <stdlib.h>
#include <string.h>

#include "doomdef.h"
#include "doomstat.h"
#include "d_englsh.h"
#include "g_game.h"
#include "m_misc.h"
#include "m_random.h"
#include "p_local.h"
#include "r_state.h"
#include "s_sound.h"
#include "sounds.h"
#include "sd_bots.h"
#include "sd_obit.h"
#include "sd_rules.h"
#include "sd_team.h"
#include "w_wad.h"

#define MAX_STARTS     32                 // as D64SS's MAXDMSTARTS
#define RETURNTICS     (10 * TICRATE)     // a dropped flag goes home (D64SS: 10 s)

// what a flag mobj is (kept in its health)
#define ROLE_FLAG      1                  // the flag itself: touchable
#define ROLE_GHOST     2                  // at its base while away
#define ROLE_MARK      3                  // above its carrier

#define FLAGTYPE(t)    ((t) ? MT_SDBLUEFLAG : MT_SDREDFLAG)

#define FLOATZ         (16 * FRACUNIT)   // drawn: above the floor ...
#define BOBZ           (3 * FRACUNIT)    // ... up and down by this ...
#define BOBSHIFT       7                 // ... every 2^(13 - BOBSHIFT) = 64 tics

static mapthing_t starts[MAX_STARTS];     // the map's deathmatch starts (SD_CTFAddStart)
static int nstarts;
boolean G_CheckSpot(int playernum, mapthing_t *mthing);
void P_SpawnPlayer(mapthing_t *mthing);

sd_flag_t sd_flags[2];
int       sd_captures[MAXPLAYERS];

static signed char starteam[MAX_STARTS];   // each deathmatch start's team, -1 none
static mobj_t *flagmo[2], *ghostmo[2], *markmo[2];
static boolean relink;                      // find the mobjs again (after a snapshot)

static const char *const flagname[2] = { "RED", "BLUE" };

// Maps whose farthest starts put red where the map's own colours say blue:
// the WAD the map comes from and its lump; the bases change sides.
static const struct
{
    const char *wad, *map;
} swapped[] = {
    { "limewar.wad", "MAP03" },     // Dwayne Go!: blue panels and carpet at the first base, lava at the other
};

//
// mobjs
//

static mobj_t *SpawnFlagMobj(int t, fixed_t x, fixed_t y, int role)
{
    mobj_t *mo = P_SpawnMobj(x, y, ONFLOORZ, FLAGTYPE(t));

    mo->flags |= MF_DROPPED;    // never in the item respawn queue
    mo->flags &= ~MF_COUNTITEM;
    mo->health = role;
    if (role != ROLE_FLAG)
    {
        P_UnsetThingPosition(mo);
        mo->flags &= ~MF_SPECIAL;
        mo->flags |= MF_NOBLOCKMAP | MF_NOGRAVITY | MF_NOCLIP;
        P_SetThingPosition(mo);
    }
    if (role == ROLE_GHOST)
        mo->flags |= MF_SHADOW;
    return mo;
}

static void Remove(mobj_t **mo)
{
    if (*mo)
        P_RemoveMobj(*mo);
    *mo = NULL;
}

static int FlagTeam(mobj_t *mo)
{
    if (mo->type == MT_SDREDFLAG)
        return 0;
    if (mo->type == MT_SDBLUEFLAG)
        return 1;
    // (an older version's save: the skull keys were the flags, and no key
    // lies in a deathmatch map otherwise)
    if (mo->type == MT_MISC8 && (mo->flags & MF_DROPPED) && mo->health <= ROLE_MARK)
        return 0;
    if (mo->type == MT_MISC9 && (mo->flags & MF_DROPPED) && mo->health <= ROLE_MARK)
        return 1;
    return -1;
}

// The flags' sprite: the skull keys, else (shareware Doom) the keycards. All
// nodes play the same IWAD, so all draw the same.
static void FlagSprites(void)
{
    static const struct { int state, skull, card; } spr[] = {
        { S_SDREDFLAG,  SPR_RSKU, SPR_RKEY }, { S_SDREDFLAG2,  SPR_RSKU, SPR_RKEY },
        { S_SDBLUEFLAG, SPR_BSKU, SPR_BKEY }, { S_SDBLUEFLAG2, SPR_BSKU, SPR_BKEY },
    };
    int i;

    for (i = 0; i < arrlen(spr); i++)
        states[spr[i].state].sprite = sprites[spr[i].skull].numframes >= 2 ? spr[i].skull : spr[i].card;
}

// r_things.c: how far above its z a flag is drawn: floating over the floor
// (one over its carrier is there already) and bobbing. Drawn only, from
// leveltime (frac: the renderer's fraction of the next tic), never stored.
fixed_t SD_CTFFlagFloat(const mobj_t *mo, fixed_t frac)
{
    const fixed_t t = ((leveltime - 1) << FRACBITS) + frac;
    const fixed_t bob = FixedMul(BOBZ, finesine[(t >> (FRACBITS - BOBSHIFT)) & FINEMASK]);

    return (mo->health == ROLE_MARK ? 0 : FLOATZ) + bob;
}

// r_things.c: is this the flag over the viewer's own head? Not drawn for the
// carrier: it follows the game's position of the carrier, and a member's own
// moves are drawn ahead of that (sd_online.c), so it could hang in front of
// its eyes. Everyone else sees it.
boolean SD_CTFOwnMark(const mobj_t *mo, const player_t *viewer)
{
    int t;

    if (!SD_CTF())
        return false;
    t = FlagTeam((mobj_t *) mo);
    return t >= 0 && mo->health == ROLE_MARK && viewer && sd_flags[t].carrier == viewer - players;
}

// after a snapshot: the flag mobjs by type and role
static void Relink(void)
{
    thinker_t *th;
    int t;

    for (t = 0; t < 2; t++)
        flagmo[t] = ghostmo[t] = markmo[t] = NULL;
    for (th = thinkercap.next; th != &thinkercap; th = th->next)
    {
        mobj_t *mo;

        if (th->function.acp1 != (actionf_p1) P_MobjThinker)
            continue;
        mo = (mobj_t *) th;
        t = FlagTeam(mo);
        if (t < 0 || !(mo->flags & MF_DROPPED))
            continue;
        if (mo->health == ROLE_FLAG && (mo->flags & MF_SPECIAL))
            flagmo[t] = mo;
        else if (mo->health == ROLE_GHOST)
            ghostmo[t] = mo;
        else if (mo->health == ROLE_MARK)
            markmo[t] = mo;
    }
    relink = false;
}

static void Announce(const char *text)
{
    static char ring[4][48];
    static int next;
    char *msg = ring[next];
    int p;

    next = (next + 1) & 3;
    M_StringCopy(msg, text, sizeof(ring[0]));
    for (p = 0; p < MAXPLAYERS; p++)
        if (playeringame[p])
            SD_Message(p, msg, SD_MSG_CTF);   // over obituaries and pickups (sd_obit.c)
}

static void SendHome(int t)
{
    sd_flag_t *f = &sd_flags[t];

    Remove(&flagmo[t]);
    Remove(&ghostmo[t]);
    Remove(&markmo[t]);
    flagmo[t] = SpawnFlagMobj(t, f->homex, f->homey, ROLE_FLAG);
    f->state = SD_FLAG_HOME;
    f->carrier = -1;
    f->returntic = 0;
    f->x = f->homex;
    f->y = f->homey;
}

//
// the level: bases, team starts, flags
//

static const char *MapLump(void)
{
    static char name[9];

    if (gamemode == commercial)
        M_snprintf(name, sizeof(name), "MAP%02d", gamemap);
    else
        M_snprintf(name, sizeof(name), "E%dM%d", gameepisode, gamemap);
    return name;
}

// does this map swap its bases?
static boolean Swapped(void)
{
    const char *map = MapLump();
    int lump = W_CheckNumForName(map), i;

    if (lump < 0)
        return false;
    for (i = 0; i < arrlen(swapped); i++)
    {
        if (!strcmp(swapped[i].map, map) && !strcasecmp(W_WadNameForLump(lumpinfo[lump]), swapped[i].wad))
            return true;
    }
    return false;
}

// P_SpawnMapThing: a deathmatch start (every one, past the game's 10)
void SD_CTFAddStart(const mapthing_t *mt)
{
    if (nstarts < MAX_STARTS)
        starts[nstarts++] = *mt;
}

// P_SetupLevel: a new map
void SD_CTFClearStarts(void)
{
    nstarts = 0;
}

// Move pickups off a base: 64 units aside, on the same floor with room to
// stand, trying 8 directions (as D64SS's CTF_ClearBase).
static void ClearBase(fixed_t bx, fixed_t by)
{
    static const int dirs[8][2] = { { 1, 0 }, { -1, 0 }, { 0, 1 }, { 0, -1 },
                                    { 1, 1 }, { -1, 1 }, { 1, -1 }, { -1, -1 } };
    thinker_t *th;

    for (th = thinkercap.next; th != &thinkercap; th = th->next)
    {
        mobj_t *mo;
        int d;

        if (th->function.acp1 != (actionf_p1) P_MobjThinker)
            continue;
        mo = (mobj_t *) th;
        if (!(mo->flags & MF_SPECIAL) || FlagTeam(mo) >= 0 ||
            P_AproxDistance(mo->x - bx, mo->y - by) >= 40 * FRACUNIT)
            continue;
        for (d = 0; d < 8; d++)
        {
            fixed_t x = bx + dirs[d][0] * 64 * FRACUNIT, y = by + dirs[d][1] * 64 * FRACUNIT;
            sector_t *s = R_PointInSubsector(x, y)->sector;
            if (s->floorheight != mo->floorz || s->ceilingheight - s->floorheight < 56 * FRACUNIT)
                continue;
            P_UnsetThingPosition(mo);
            mo->x = x;
            mo->y = y;
            P_SetThingPosition(mo);
            mo->spawnpoint.x = x >> FRACBITS;    // it respawns there too
            mo->spawnpoint.y = y >> FRACBITS;
            break;
        }
    }
}

void SD_CTFLevelSetup(void)
{
    int n, i, j, a = 0, b = 1, best = -1, t;

    memset(sd_flags, 0, sizeof(sd_flags));
    for (t = 0; t < 2; t++)
        flagmo[t] = ghostmo[t] = markmo[t] = NULL;
    relink = false;
    FlagSprites();

    // too few deathmatch starts: the player starts join them
    if (nstarts < 2)
    {
        for (i = 0; i < MAXPLAYERS && nstarts < MAX_STARTS; i++)
            if (playerstartsingame[i])
                starts[nstarts++] = playerstarts[i];
    }
    n = nstarts;
    if (n < 2)
    {
        sd_flags[0].carrier = sd_flags[1].carrier = -1;
        memset(starteam, -1, sizeof(starteam));
        return;     // nowhere to put two bases
    }

    // the bases: the two starts farthest apart (an override may swap them)
    for (i = 0; i < n; i++)
        for (j = i + 1; j < n; j++)
        {
            int d = abs(starts[i].x - starts[j].x) +
                    abs(starts[i].y - starts[j].y);
            if (d > best)
            {
                best = d;
                a = i;
                b = j;
            }
        }
    if (Swapped())
    {
        i = a;
        a = b;
        b = i;
    }

    // every start joins the nearer base (ties: red)
    for (i = 0; i < MAX_STARTS; i++)
        starteam[i] = -1;
    for (i = 0; i < n; i++)
    {
        fixed_t x = starts[i].x << FRACBITS, y = starts[i].y << FRACBITS;
        fixed_t da = P_AproxDistance(x - (starts[a].x << FRACBITS), y - (starts[a].y << FRACBITS));
        fixed_t db = P_AproxDistance(x - (starts[b].x << FRACBITS), y - (starts[b].y << FRACBITS));
        starteam[i] = (i == b || (i != a && db < da)) ? 1 : 0;
    }

    for (t = 0; t < 2; t++)
    {
        mapthing_t *base = &starts[t ? b : a];
        sd_flags[t].homex = base->x << FRACBITS;
        sd_flags[t].homey = base->y << FRACBITS;
        ClearBase(sd_flags[t].homex, sd_flags[t].homey);
        SendHome(t);
    }
}

// a free start of the player's own team
boolean SD_CTFSpawn(int player)
{
    int i, j, n = nstarts, count = 0, mine[MAX_STARTS];
    int team = SD_Team(player);

    if (!SD_CTF())
        return false;
    for (i = 0; i < n && i < MAX_STARTS; i++)
        if (starteam[i] == team)
            mine[count++] = i;
    if (!count)
        return false;
    for (j = 0; j < 20; j++)
    {
        i = mine[P_Random() % count];
        if (G_CheckSpot(player, &starts[i]))
        {
            starts[i].type = player + 1;
            P_SpawnPlayer(&starts[i]);
            return true;
        }
    }
    return false;
}

//
// touching, dropping, the ticker
//

boolean SD_CTFIsFlag(mobj_t *mo)
{
    return SD_CTF() && FlagTeam(mo) >= 0 && mo->health == ROLE_FLAG && (mo->flags & MF_SPECIAL) &&
           (mo->flags & MF_DROPPED);
}

int SD_CTFCarrying(int player)
{
    int t;

    if (!SD_CTF())
        return 0;
    for (t = 0; t < 2; t++)
        if (sd_flags[t].state == SD_FLAG_CARRIED && sd_flags[t].carrier == player)
            return t + 1;
    return 0;
}

boolean SD_CTFTouch(mobj_t *special, mobj_t *toucher)
{
    int t, p, mine;
    sd_flag_t *f;
    char msg[48];

    if (special->type == MT_SDREDFLAG || special->type == MT_SDBLUEFLAG)
    {
        if (!SD_CTFIsFlag(special) || !toucher->player)
            return true;    // (never picked up: no key, no "unknown gettable thing")
    }
    else if (!SD_CTFIsFlag(special) || !toucher->player)
        return false;
    if (relink)
        Relink();
    t = FlagTeam(special);
    f = &sd_flags[t];
    if (flagmo[t] && flagmo[t] != special)
        P_RemoveMobj(flagmo[t]);    // (never two: keep the one touched)
    flagmo[t] = special;
    p = toucher->player - players;
    mine = SD_Team(p);

    if (t != mine)
    {
        // take it
        boolean home = f->state == SD_FLAG_HOME;
        Remove(&flagmo[t]);
        f->state = SD_FLAG_CARRIED;
        f->carrier = p;
        f->returntic = 0;
        if (home && !ghostmo[t])
            ghostmo[t] = SpawnFlagMobj(t, f->homex, f->homey, ROLE_GHOST);
        markmo[t] = SpawnFlagMobj(t, toucher->x, toucher->y, ROLE_MARK);
        M_snprintf(msg, sizeof(msg), "%s HAS THE %s FLAG!", flagname[mine], flagname[t]);
        Announce(msg);
        S_StartSound(NULL, sfx_getpow);
    }
    else if (f->state == SD_FLAG_DROPPED)
    {
        // own flag, dropped: back home
        SendHome(t);
        M_snprintf(msg, sizeof(msg), "%s FLAG RETURNED", flagname[t]);
        Announce(msg);
        S_StartSound(NULL, sfx_itemup);
    }
    else if (f->state == SD_FLAG_HOME && SD_CTFCarrying(p) == 2 - t)
    {
        // own flag at home, carrying theirs: a capture
        int e = 1 - t;
        sd_captures[p]++;
        SendHome(e);
        M_snprintf(msg, sizeof(msg), "%s SCORES!", flagname[mine]);
        Announce(msg);
        S_StartSound(NULL, sfx_telept);
    }
    return true;    // a flag is never picked up as a key
}

void SD_CTFPlayerDied(player_t *pl)
{
    int t, p = pl - players;
    char msg[48];

    if (!SD_CTF())
        return;
    if (relink)
        Relink();
    for (t = 0; t < 2; t++)
    {
        sd_flag_t *f = &sd_flags[t];
        mobj_t *mo = pl->mo;

        if (f->state != SD_FLAG_CARRIED || f->carrier != p)
            continue;
        Remove(&markmo[t]);
        Remove(&flagmo[t]);
        flagmo[t] = SpawnFlagMobj(t, mo ? mo->x : f->homex, mo ? mo->y : f->homey, ROLE_FLAG);
        f->state = SD_FLAG_DROPPED;
        f->carrier = -1;
        f->returntic = leveltime + RETURNTICS;
        f->x = flagmo[t]->x;
        f->y = flagmo[t]->y;
        M_snprintf(msg, sizeof(msg), "%s FLAG DROPPED", flagname[t]);
        Announce(msg);
    }
}

void SD_CTFTicker(void)
{
    int t;
    char msg[48];

    if (relink)
        Relink();
    for (t = 0; t < 2; t++)
    {
        sd_flag_t *f = &sd_flags[t];

        if (f->state == SD_FLAG_CARRIED)
        {
            int c = f->carrier;
            mobj_t *mo = (c >= 0 && c < MAXPLAYERS && playeringame[c]) ? players[c].mo : NULL;

            if (!mo || players[c].playerstate != PST_LIVE)
            {
                // the carrier left the game (a death drops it in SD_CTFPlayerDied)
                SendHome(t);
                M_snprintf(msg, sizeof(msg), "%s FLAG RETURNED", flagname[t]);
                Announce(msg);
                continue;
            }
            f->x = mo->x;
            f->y = mo->y;
            if (markmo[t])
            {
                mobj_t *m = markmo[t];
                fixed_t z = mo->z + mo->height + 8 * FRACUNIT;
                P_UnsetThingPosition(m);
                m->x = mo->x;
                m->y = mo->y;
                P_SetThingPosition(m);
                m->floorz = mo->floorz;
                m->ceilingz = mo->ceilingz;
                if (z + m->height > mo->ceilingz)
                    z = mo->ceilingz - m->height;
                m->z = z;
                m->momx = m->momy = m->momz = 0;
            }
        }
        else if (f->state == SD_FLAG_DROPPED && leveltime >= f->returntic)
        {
            SendHome(t);
            M_snprintf(msg, sizeof(msg), "%s FLAG RETURNED", flagname[t]);
            Announce(msg);
        }
        else if (flagmo[t])
        {
            f->x = flagmo[t]->x;
            f->y = flagmo[t]->y;
        }
    }
}

//
// bots (sd_bots.c): what a flag is worth to a bot, as D64SS's CTF_FlagValue,
// plus a defender: a team's last bot, when the team has two or more bots,
// stays near its own flag while that flag is at home.
//

static boolean Defender(int player)
{
    int q, bots = 0, last = -1;

    for (q = 0; q < MAXPLAYERS; q++)
        if (playeringame[q] && sd_isbot[q] && SD_Team(q) == SD_Team(player))
        {
            bots++;
            last = q;
        }
    return bots >= 2 && last == player;
}

int SD_CTFFlagValue(int player, mobj_t *mo)
{
    int t, mine;
    mobj_t *self = players[player].mo;
    fixed_t dist = self ? P_AproxDistance(mo->x - self->x, mo->y - self->y) >> FRACBITS : 0;

    if (!SD_CTFIsFlag(mo))
        return 0;
    t = FlagTeam(mo);
    mine = SD_Team(player);
    if (t != mine)
        return 600;                         // theirs, at its base or dropped: take it
    if (sd_flags[t].state == SD_FLAG_DROPPED)
        return 400;                         // ours, dropped: return it
    if (SD_CTFCarrying(player))
        return 2000;                        // ours at home and we carry theirs: capture
    if (Defender(player) && dist > 384)
        return 300;                         // stay near home
    return 0;
}

// tests (sharedoom_team_status): how many things of flag t's type the level
// has, and whether the touchable one stands at its base
int SD_CTFFlagThings(int t, int *athome)
{
    thinker_t *th;
    int n = 0;

    *athome = 0;
    if (gamestate != GS_LEVEL || !thinkercap.next)
        return 0;   // (no level yet: a Chocolate client still waiting for its server)
    for (th = thinkercap.next; th != &thinkercap; th = th->next)
    {
        mobj_t *mo;

        if (th->function.acp1 != (actionf_p1) P_MobjThinker)
            continue;
        mo = (mobj_t *) th;
        if (mo->type != FLAGTYPE(t))
            continue;
        n++;
        if (mo->health == ROLE_FLAG && (mo->flags & MF_SPECIAL) &&
            mo->x == sd_flags[t].homex && mo->y == sd_flags[t].homey)
            *athome = 1;
    }
    return n;
}

//
// online snapshot
//

int SD_CTFSave(byte *buf, int max)
{
    const int n = sizeof(sd_flags) + sizeof(sd_captures) + sizeof(starteam);

    if (max < n)
        return 0;
    memcpy(buf, sd_flags, sizeof(sd_flags));
    memcpy(buf + sizeof(sd_flags), sd_captures, sizeof(sd_captures));
    memcpy(buf + sizeof(sd_flags) + sizeof(sd_captures), starteam, sizeof(starteam));
    return n;
}

int SD_CTFLoad(const byte *buf, int len)
{
    const int n = sizeof(sd_flags) + sizeof(sd_captures) + sizeof(starteam);

    if (len < n)
        return 0;
    memcpy(sd_flags, buf, sizeof(sd_flags));
    memcpy(sd_captures, buf + sizeof(sd_flags), sizeof(sd_captures));
    memcpy(starteam, buf + sizeof(sd_flags) + sizeof(sd_captures), sizeof(starteam));
    relink = true;
    return n;
}
