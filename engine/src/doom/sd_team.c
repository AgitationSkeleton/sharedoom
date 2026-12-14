//
// [sharedoom] Team deathmatch: teams, team colours, team scores and limits,
// the status bar, HUD and automap in team games. After Doom 64 Splitscreen's
// mp_main.c / m_multi.c by Vio. Capture the flag is in sd_ctf.c, mutators in
// sd_mutators.c; see sd_team.h.
//

#include <string.h>

#include "doomdef.h"
#include "doomstat.h"
#include "m_misc.h"
#include "p_local.h"
#include "v_trans.h"
#include "sd_bots.h"
#include "sd_mutators.h"
#include "sd_online.h"
#include "sd_rules.h"
#include "sd_team.h"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define SD_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define SD_EXPORT
#endif

int sd_teamhits[2];

static const char *const teamnames[SD_NUMTEAMS] = { "RED", "BLUE", "GREEN", "BROWN" };

boolean SD_Teams(void)
{
    return deathmatch && sd_rules.teamplay;
}

boolean SD_CTF(void)
{
    return SD_Teams() && sd_rules.ctf;
}

// CTF has red and blue only: green plays for red, brown for blue (as D64SS)
int SD_Team(int player)
{
    return sd_rules.team[player & 3] & (sd_rules.ctf ? 1 : 3);
}

boolean SD_Teammates(int a, int b)
{
    return a != b && SD_Teams() && SD_Team(a) == SD_Team(b);
}

boolean SD_TeamPlaying(int team)
{
    int p;

    for (p = 0; p < MAXPLAYERS; p++)
        if (playeringame[p] && SD_Team(p) == team)
            return true;
    return false;
}

// frags of the other teams, minus teamkills and suicides (Doom keeps every
// kill in the frags table; a teamkill counts against the killer, as D64SS)
int SD_PlayerScore(int player)
{
    int q, n = 0;

    for (q = 0; q < MAXPLAYERS; q++)
    {
        if (q == player || SD_Teammates(player, q))
            n -= players[player].frags[q];
        else
            n += players[player].frags[q];
    }
    return n;
}

int SD_TeamScore(int team)
{
    int p, n = 0;

    for (p = 0; p < MAXPLAYERS; p++)
    {
        if (!playeringame[p] || SD_Team(p) != team)
            continue;
        n += SD_CTF() ? sd_captures[p] : SD_PlayerScore(p);
    }
    return n;
}

//
// colours
//

// players wear their team's colour: red and brown are Doom's own player
// translations, green is untranslated, blue has its own table
void SD_TeamColor(mobj_t *mo, int player)
{
    if (!SD_Teams())
        return;
    mo->flags &= ~(MF_TRANSLATION | SD_MF_TEAMBLUE);
    switch (SD_Team(player))
    {
    case SD_TEAM_RED:   mo->flags |= 3 << MF_TRANSSHIFT; break;
    case SD_TEAM_BLUE:  mo->flags |= SD_MF_TEAMBLUE; break;
    case SD_TEAM_BROWN: mo->flags |= 2 << MF_TRANSSHIFT; break;
    default: break;
    }
}

// the green ramp (0x70-0x7f) onto PLAYPAL's blues (0xc1-0xcf, then 0xf1)
byte *SD_TeamBlueTable(void)
{
    static byte table[256];
    static boolean ready;
    int i;

    if (!ready)
    {
        for (i = 0; i < 256; i++)
            table[i] = i;
        for (i = 0; i < 16; i++)
            table[0x70 + i] = i < 15 ? 0xc1 + i : 0xf1;
        ready = true;
    }
    return table;
}

// the status bar face's background (STFB0-3: green, indigo, brown, red);
// blue has none of its own (STFB1 is indigo), so it is the red one through
// the red-to-blue translation (SD_TeamFaceTranslation)
int SD_TeamFace(int player)
{
    static const int face[SD_NUMTEAMS] = { 3, 3, 0, 2 };

    return SD_Teams() ? face[SD_Team(player)] : player;
}

byte *SD_TeamFaceTranslation(int player)
{
    return SD_Teams() && SD_Team(player) == SD_TEAM_BLUE ? cr[CR_RED2BLUE] : NULL;
}

void SD_TeamFragsBox(player_t *pl, int *frags)
{
    if (SD_Teams())
        *frags = SD_TeamScore(SD_Team(pl - players));
}

// CTF: the cards (deathmatch gives every card and skull; the boxes show the
// cards only), and the flag the player carries as that colour's skull alone,
// so it stands out. The flags are never keys: the boxes only.
void SD_TeamKeyBoxes(player_t *pl, int *boxes)
{
    int c, i;

    if (!SD_CTF())
        return;
    for (i = 0; i < 3; i++)
        boxes[i] = pl->cards[i] || pl->cards[i + 3] ? i : -1;
    c = SD_CTFCarrying(pl - players);
    if (c == 1 + SD_TEAM_RED)
        boxes[2] = 5;   // red skull
    else if (c == 1 + SD_TEAM_BLUE)
        boxes[0] = 3;   // blue skull
}

// The automap in a team game shows teammates (in the team's colour) and
// never the other team. -1: not a team game (vanilla); -2: don't show;
// else the team.
int SD_TeamOnMap(player_t *viewer, int other)
{
    if (!SD_Teams())
        return -1;
    if (viewer != &players[other] && !SD_Teammates(viewer - players, other))
        return -2;
    return SD_Team(other);
}

// "RED 3  BLUE 1" in the teams' colours; CTF marks a flag away from its base
// with a star
const char *SD_TeamHudText(void)
{
    static char buf[96];
    static const int colour[SD_NUMTEAMS] = { CR_RED, CR_BLUE, CR_GREEN, CR_GOLD };
    int t;

    if (!SD_Teams())
        return NULL;
    buf[0] = '\0';
    for (t = 0; t < SD_NUMTEAMS; t++)
    {
        char piece[32];

        if (!SD_TeamPlaying(t))
            continue;
        M_snprintf(piece, sizeof(piece), "%s%s%s %d%s", buf[0] ? "  " : "", crstr[colour[t]], teamnames[t],
                   SD_TeamScore(t), (SD_CTF() && t < 2 && sd_flags[t].state != SD_FLAG_HOME) ? "*" : "");
        M_StringConcat(buf, piece, sizeof(buf));
    }
    return buf;
}

// a team reaches the frag limit (team deathmatch) or the capture limit (CTF)
boolean SD_TeamLimit(void)
{
    int t, limit;

    if (!SD_Teams())
        return false;
    limit = SD_CTF() ? sd_rules.capturelimit : sd_rules.fraglimit;
    if (limit <= 0)
        return false;
    for (t = 0; t < SD_NUMTEAMS; t++)
        if (SD_TeamPlaying(t) && SD_TeamScore(t) >= limit)
            return true;
    return false;
}

//
// the level
//

void SD_TeamsPreThings(void)
{
    sd_teamhits[0] = sd_teamhits[1] = 0;
    memset(sd_captures, 0, sizeof(sd_captures));
    SD_MutatorsLevelStart();
}

void SD_TeamsLevelSetup(void)
{
    if (SD_CTF())
        SD_CTFLevelSetup();
}

void SD_TeamsTicker(void)
{
    if (SD_CTF())
        SD_CTFTicker();
    SD_MutatorsTicker();
}

// online snapshot: [ctf bytes][mutator bytes], each after its length
int SD_TeamsSave(byte *buf, int max)
{
    int n, a, b;

    if (max < 8)
        return 0;
    a = SD_CTFSave(buf + 4, max - 4);
    memcpy(buf, &a, 4);
    n = 4 + a;
    if (max - n < 4)
        return 0;
    b = SD_MutatorsSave(buf + n + 4, max - n - 4);
    memcpy(buf + n, &b, 4);
    return n + 4 + b;
}

int SD_TeamsLoad(const byte *buf, int len)
{
    int a, b;

    if (len < 8)
        return 0;
    memcpy(&a, buf, 4);
    if (a < 0 || 4 + a + 4 > len)
        return 0;
    SD_CTFLoad(buf + 4, a);
    memcpy(&b, buf + 4 + a, 4);
    if (b < 0 || 8 + a + b > len)
        return 0;
    SD_MutatorsLoad(buf + 8 + a, b);
    return 8 + a + b;
}

//
// State for the shell and tests (read only)
//
// [0] team game [1] CTF [2] mutators in effect [3] capture limit [4] frag limit
// [5..7] the rules as set: teamplay, ctf, mutators (0 in a Chocolate game)
// [8..11] each player's team (-1 not in game) [12..15] team scores
// [16..19] captures [20..23] players' scores (team frags)
// [24 + 8*f] flag f (0 red, 1 blue): state, carrier, x, y, home x, home y,
//            tics until a dropped flag returns, 1 if its flag thing (its own
//            type) stands at its base
// [40 + 4*p] player p: ready weapon, owned weapons (bits), rockets, shells
// [60] hits on teammates let through without friendly fire (barrels,
//      telefrags)  [61] hits on teammates stopped
// [56 + p] player p's colour: its translation (0 green, 1 gray, 2 brown,
//          3 red), 4 the blue team; -1 no body
// [62 + f] how many things of flag f's type the level has (flag, ghost, mark)
//
static int tstatus[64];

SD_EXPORT int *sharedoom_team_status(void)
{
    int p, f, w;

    memset(tstatus, 0, sizeof(tstatus));
    tstatus[0] = SD_Teams();
    tstatus[1] = SD_CTF();
    tstatus[2] = SD_Mutators();
    tstatus[3] = sd_rules.capturelimit;
    tstatus[4] = sd_rules.fraglimit;
    tstatus[5] = sd_rules.teamplay;
    tstatus[6] = sd_rules.ctf;
    tstatus[7] = sd_rules.mutators;
    for (p = 0; p < MAXPLAYERS && p < 4; p++)
    {
        tstatus[8 + p] = playeringame[p] ? SD_Team(p) : -1;
        tstatus[12 + p] = SD_TeamScore(p);
        tstatus[16 + p] = sd_captures[p];
        tstatus[20 + p] = SD_PlayerScore(p);
        tstatus[40 + 4 * p] = players[p].readyweapon;
        for (w = 0; w < NUMWEAPONS; w++)
            if (players[p].weaponowned[w])
                tstatus[41 + 4 * p] |= 1 << w;
        tstatus[42 + 4 * p] = players[p].ammo[am_misl];
        tstatus[43 + 4 * p] = players[p].ammo[am_shell];
        tstatus[56 + p] = !players[p].mo ? -1 : (players[p].mo->flags & SD_MF_TEAMBLUE) ? 4
                        : (players[p].mo->flags & MF_TRANSLATION) >> MF_TRANSSHIFT;
    }
    tstatus[60] = sd_teamhits[0];
    tstatus[61] = sd_teamhits[1];
    for (f = 0; f < 2; f++)
    {
        int *s = &tstatus[24 + 8 * f];
        s[0] = sd_flags[f].state;
        s[1] = sd_flags[f].carrier;
        s[2] = sd_flags[f].x >> FRACBITS;
        s[3] = sd_flags[f].y >> FRACBITS;
        s[4] = sd_flags[f].homex >> FRACBITS;
        s[5] = sd_flags[f].homey >> FRACBITS;
        s[6] = sd_flags[f].state == SD_FLAG_DROPPED ? sd_flags[f].returntic - leveltime : 0;
        tstatus[62 + f] = SD_CTFFlagThings(f, &s[7]);
    }
    return tstatus;
}

#ifdef __EMSCRIPTEN__
extern boolean net_client_connected;

// Tests only, and only in a game run entirely on this machine (it would
// desync a netgame): damage player dst as if player src hit it (returns the
// health lost), and move a player to a spot (as a teleport, no fog).
SD_EXPORT int sharedoom_test_damage(int src, int dst, int damage)
{
    int before;

    if (net_client_connected || sd_online || src < 0 || dst < 0 || src >= MAXPLAYERS || dst >= MAXPLAYERS ||
        !players[src].mo || !players[dst].mo || gamestate != GS_LEVEL)
        return -1;
    before = players[dst].mo->health;
    P_DamageMobj(players[dst].mo, players[src].mo, players[src].mo, damage);
    return before - players[dst].mo->health;
}

SD_EXPORT int sharedoom_test_warp(int p, int x, int y)
{
    if (net_client_connected || sd_online || p < 0 || p >= MAXPLAYERS || !players[p].mo || gamestate != GS_LEVEL)
        return 0;
    if (!P_TeleportMove(players[p].mo, x << FRACBITS, y << FRACBITS))
        return 0;
    players[p].mo->z = players[p].mo->floorz;   // (a teleport puts the body on the floor)
    P_TryMove(players[p].mo, players[p].mo->x, players[p].mo->y);  // touch whatever lies there
    return 1;
}

// (and turn a player to look at a spot: screenshots of the flags)
SD_EXPORT int sharedoom_test_face(int p, int x, int y)
{
    mobj_t *mo;

    if (net_client_connected || sd_online || p < 0 || p >= MAXPLAYERS || !(mo = players[p].mo) || gamestate != GS_LEVEL)
        return 0;
    mo->angle = mo->oldangle = R_PointToAngle2(mo->x, mo->y, x << FRACBITS, y << FRACBITS);
    players[p].lookdir = 0;
    return 1;
}

// (would barrel's blast reach victim: PIT_RadiusAttack's sight test, from the victim to the
// barrel as it is when it explodes, a corpse a quarter of its height (P_KillMobj). A barrel on a
// lower floor beside a ledge can be in sight standing and out of sight once it blows.)
static boolean BlastReaches(mobj_t *barrel, mobj_t *victim)
{
    const fixed_t height = barrel->height;
    boolean seen;

    barrel->height = height >> 2;
    seen = P_CheckSight(victim, barrel);
    barrel->height = height;
    return seen;
}

// (player src sets off a barrel next to player dst; chain: a second, farther barrel, whose blast
// sets off the first. Both players are held still for two seconds, so dst is there when it
// blows. 1 placed, 0 no room around dst)
SD_EXPORT int sharedoom_test_barrel(int src, int dst, int chain)
{
    static const int dirs[4][2] = { { 1, 0 }, { 0, 1 }, { -1, 0 }, { 0, -1 } };
    mobj_t *s, *d, *a = NULL, *b = NULL;
    int i;

    if (net_client_connected || sd_online || src < 0 || dst < 0 || src >= MAXPLAYERS || dst >= MAXPLAYERS ||
        !(s = players[src].mo) || !(d = players[dst].mo) || gamestate != GS_LEVEL)
        return -1;
    for (i = 0; i < 4 && !b; i++)
    {
        // (the near one 40 units off: its blast reaches dst; the far one 155 off: out of reach of
        // dst, near enough to set off the near one)
        fixed_t bx = d->x + dirs[i][0] * 40 * FRACUNIT, by = d->y + dirs[i][1] * 40 * FRACUNIT;
        fixed_t ax = d->x + dirs[i][0] * 155 * FRACUNIT, ay = d->y + dirs[i][1] * 155 * FRACUNIT;

        b = P_SpawnMobj(bx, by, ONFLOORZ, MT_BARREL);
        if (!P_CheckPosition(b, bx, by) || !BlastReaches(b, d))
        {
            P_RemoveMobj(b);
            b = NULL;
            continue;
        }
        if (chain)
        {
            a = P_SpawnMobj(ax, ay, ONFLOORZ, MT_BARREL);
            if (!P_CheckPosition(a, ax, ay) || !BlastReaches(a, b))
            {
                P_RemoveMobj(a);
                P_RemoveMobj(b);
                a = b = NULL;
            }
        }
    }
    if (!b)
        return 0;
    d->reactiontime = s->reactiontime = 2 * TICRATE;
    d->momx = d->momy = 0;
    P_DamageMobj(chain ? a : b, NULL, s, 1000);     // (no inflictor: no push)
    return 1;
}

// (player p touches a key of card card where it stands: which players have that card after, a
// bit each)
SD_EXPORT int sharedoom_test_key(int p, int card)
{
    static const mobjtype_t types[NUMCARDS] = { MT_MISC4, MT_MISC6, MT_MISC5, MT_MISC9, MT_MISC7, MT_MISC8 };
    mobj_t *pmo, *mo;
    int i, mask = 0;

    if (net_client_connected || sd_online || p < 0 || p >= MAXPLAYERS || card < 0 || card >= NUMCARDS ||
        !(pmo = players[p].mo) || gamestate != GS_LEVEL)
        return -1;
    mo = P_SpawnMobj(pmo->x, pmo->y, pmo->z, types[card]);
    P_TouchSpecialThing(mo, pmo);
    if (mo->thinker.function.acp1 == (actionf_p1) P_MobjThinker)
        P_RemoveMobj(mo);           // (a netgame leaves keys where they lie)
    for (i = 0; i < MAXPLAYERS; i++)
        if (playeringame[i] && players[i].cards[card])
            mask |= 1 << i;
    return mask;
}

// Things in the level by kind: [0] weapons [1] ammo [2] health and armor
// [3] powerups [4] monsters [5] scenery [6] rocket launchers [7] berserks
// [8] health bonuses [9] armor bonuses [10] shells (both sizes) [11] all
static int tcount[16];

SD_EXPORT int *sharedoom_test_things(void)
{
    thinker_t *th;

    memset(tcount, 0, sizeof(tcount));
    for (th = thinkercap.next; th != &thinkercap; th = th->next)
    {
        mobj_t *mo;
        int t;

        if (th->function.acp1 != (actionf_p1) P_MobjThinker)
            continue;
        mo = (mobj_t *) th;
        t = mo->type;
        if (mo->player || mo->info->doomednum <= 0)
            continue;
        tcount[11]++;
        switch (t)
        {
        case MT_SHOTGUN: case MT_SUPERSHOTGUN: case MT_CHAINGUN: case MT_MISC25: case MT_MISC26:
        case MT_MISC27: case MT_MISC28:
            tcount[0]++;
            if (t == MT_MISC27)
                tcount[6]++;
            break;
        case MT_CLIP: case MT_MISC17: case MT_MISC18: case MT_MISC19: case MT_MISC20: case MT_MISC21:
        case MT_MISC22: case MT_MISC23: case MT_MISC24:
            tcount[1]++;
            if (t == MT_MISC22 || t == MT_MISC23)
                tcount[10]++;
            break;
        case MT_MISC0: case MT_MISC1: case MT_MISC2: case MT_MISC3: case MT_MISC10: case MT_MISC11:
            tcount[2]++;
            if (t == MT_MISC2)
                tcount[8]++;
            if (t == MT_MISC3)
                tcount[9]++;
            break;
        case MT_MISC12: case MT_MEGA: case MT_INV: case MT_MISC13: case MT_INS: case MT_MISC14:
        case MT_MISC15: case MT_MISC16:
            tcount[3]++;
            if (t == MT_MISC13)
                tcount[7]++;
            break;
        default:
            if (mo->flags & MF_COUNTKILL || t == MT_SKULL)
                tcount[4]++;
            else if (!(mo->flags & MF_SPECIAL))
                tcount[5]++;
            break;
        }
    }
    return tcount;
}
#endif

#ifdef __EMSCRIPTEN__
// Tests: what the status bar shows for consoleplayer: its three key boxes
// (st_stuff.c's numbering: card i, skull i+3, both i+6; -1 none), the face
// background (STFB number) and whether it is translated (blue).
SD_EXPORT int *sharedoom_test_teamhud(void)
{
    static int out[5];
    player_t *pl = &players[consoleplayer];
    int i;

    for (i = 0; i < 3; i++)
    {
        out[i] = pl->cards[i] ? i : -1;
        if (pl->cards[i + 3])
            out[i] = out[i] == -1 ? i + 3 : i + 6;
    }
    SD_TeamKeyBoxes(pl, out);
    out[3] = SD_TeamFace(consoleplayer);
    out[4] = SD_TeamFaceTranslation(consoleplayer) != NULL;
    return out;
}
#endif
