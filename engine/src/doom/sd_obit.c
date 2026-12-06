//
// [sharedoom] Obituaries in multiplayer, after Doom 64 Splitscreen's killfeed
// (mp_main.c MP_Obituary) by Vio.
//
// A player's death goes to every player's message line, in ZDoom's obituary
// words as D64SS has them (%o the one who died, %k the killer). The list is
// D64SS's, adapted to Doom: no Unmaker; Doom's own monsters added (the
// chaingunner, revenant, arch-vile, spider demon and Wolfenstein SS, in
// ZDoom's words), and a monster's telefrag (the boss shooter's spawns).
// Only in a game of more than one player (bots count); never in single
// player.
//
// Message priority, as D64SS (CTF_MessageLocked, MP_MessageLocked): CTF
// announcements > obituaries > item pickups and every other message. While
// a message shows, a lower one doesn't replace it (it is dropped); an equal
// or higher one does. The views apply it (HU_Ticker, SD_LocalTicker) through
// SD_MessageGate, which also brings back a ranked message that something
// lower overwrote later in the same tic (a pickup after a death).
//
// Presentation only, so lockstep holds: no P_Random, and nothing touched but
// the players' message pointers, which no state hash or savegame keeps. The
// names come from the shell (sharedoom_player_name), the same on every node,
// and the teamkill line's variety follows leveltime.
//

#include <string.h>

#include "doomdef.h"
#include "doomstat.h"
#include "m_misc.h"
#include "p_local.h"
#include "sd_bots.h"
#include "sd_local.h"
#include "sd_obit.h"
#include "sd_online.h"
#include "sd_team.h"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define SD_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define SD_EXPORT
#endif

#define NAMELEN 17

static char names[MAXPLAYERS][NAMELEN];   // from the shell; empty: the default

// the ranked message each player got this tic (SD_Message, SD_MessageGate)
static const char *held[MAXPLAYERS];
static int heldprio[MAXPLAYERS];
static int heldtic[MAXPLAYERS];

// the latest obituaries, each with its short form for narrow views
typedef struct
{
    char text[80];
    char brief[48];
} obit_t;

static obit_t ring[4];
static int next;

//
// names
//

SD_EXPORT void sharedoom_player_name(int slot, const char *name)
{
    char *s;

    if (slot < 0 || slot >= MAXPLAYERS)
        return;
    M_StringCopy(names[slot], name ? name : "", NAMELEN);
    for (s = names[slot]; *s; s++)
        if (*s == '~' || *s == '\n' || (unsigned char) *s < ' ')
            *s = ' ';               // (no colour codes or line breaks)
}

// as the scoreboard names them
static const char *Name(int p)
{
    static char buf[MAXPLAYERS][NAMELEN];
    int li;

    if (names[p][0])
        return names[p];
    li = SD_LocalIndex(p);
    if (li >= 0 && sd_views[li].name[0])
        return sd_views[li].name;
    M_snprintf(buf[p], NAMELEN, "%s %d", sd_isbot[p] ? "Bot" : "Player", p + 1);
    return buf[p];
}

//
// priority
//

void SD_Message(int p, const char *msg, int prio)
{
    if (p < 0 || p >= MAXPLAYERS)
        return;
    if (held[p] && heldtic[p] == gametic && heldprio[p] > prio)
        return;                     // a higher one came first this tic
    held[p] = msg;
    heldprio[p] = prio;
    heldtic[p] = gametic;
    players[p].message = msg;
}

// The player's pending message and its priority. One that a lower message
// overwrote this tic comes back; one outranked by what shows (shown) is
// dropped.
int SD_MessageGate(player_t *pl, int shown)
{
    int p = pl - players, prio = SD_MSG_NORMAL;

    if (p < 0 || p >= MAXPLAYERS)
        return prio;
    if (held[p] && heldtic[p] == gametic)
    {
        pl->message = held[p];
        prio = heldprio[p];
    }
    held[p] = NULL;
    if (pl->message && prio < shown)
        pl->message = NULL;
    return prio;
}

const char *SD_MessageBrief(const char *msg)
{
    int i;

    for (i = 0; i < 4; i++)
        if (msg == ring[i].text)
            return ring[i].brief;
    return NULL;
}

//
// obituaries
//

static const char *WeaponObit(weapontype_t w)
{
    switch (w)
    {
    case wp_fist:         return "%o chewed on %k's fist.";
    case wp_chainsaw:     return "%o was mowed over by %k's chainsaw.";
    case wp_pistol:       return "%o was tickled by %k's pea shooter.";
    case wp_shotgun:      return "%o chewed on %k's boomstick.";
    case wp_supershotgun: return "%o was splattered by %k's super shotgun.";
    case wp_chaingun:     return "%o was mowed down by %k's chaingun.";
    case wp_missile:      return "%o rode %k's rocket.";
    case wp_plasma:       return "%o was melted by %k's plasma gun.";
    case wp_bfg:          return "%o couldn't hide from %k's BFG.";
    default:              return "%o was killed by %k.";
    }
}

static const char *MonsterObit(mobj_t *source, boolean melee, int damage)
{
    if (damage >= 10000)
        return "%o was telefragged.";
    switch (source->type)
    {
    case MT_POSSESSED: return "%o was killed by a zombieman.";
    case MT_SHOTGUY:   return "%o was shot by a sergeant.";
    case MT_CHAINGUY:  return "%o was perforated by a chaingunner.";
    case MT_TROOP:     return melee ? "%o was slashed by an imp." : "%o was burned by an imp.";
    case MT_SERGEANT:  return "%o was bit by a demon.";
    case MT_SHADOWS:   return "%o was eaten by a spectre.";
    case MT_HEAD:      return melee ? "%o got too close to a cacodemon." : "%o was smitten by a cacodemon.";
    case MT_BRUISER:   return melee ? "%o was ripped open by a Baron of Hell." : "%o was bruised by a Baron of Hell.";
    case MT_KNIGHT:    return melee ? "%o was gutted by a Hell Knight." : "%o was splayed by a Hell Knight.";
    case MT_SKULL:     return "%o was spooked by a lost soul.";
    case MT_UNDEAD:    return melee ? "%o was punched by a revenant." : "%o couldn't evade a revenant's fireball.";
    case MT_FATSO:     return "%o was squashed by a mancubus.";
    case MT_BABY:      return "%o let an arachnotron get them.";
    case MT_VILE:      return "%o was incinerated by an arch-vile.";
    case MT_SPIDER:    return "%o stood in awe of the spider demon.";
    case MT_CYBORG:    return "%o was splattered by a cyberdemon.";
    case MT_WOLFSS:    return "%o met a Nazi.";
    default:           return "%o died.";
    }
}

static void Format(char *out, int size, const char *fmt, int victim, int killer)
{
    int n = 0;

    while (*fmt && n < size - 1)
    {
        if (fmt[0] == '%' && (fmt[1] == 'o' || fmt[1] == 'k'))
        {
            const char *s = Name(fmt[1] == 'o' ? victim : killer);
            while (*s && n < size - 1)
                out[n++] = *s++;
            fmt += 2;
            continue;
        }
        out[n++] = *fmt++;
    }
    out[n] = '\0';
}

static boolean Multiplayer(void)
{
    int p, n = 0;

    for (p = 0; p < MAXPLAYERS; p++)
        n += playeringame[p];
    return n > 1;
}

// a floor that hurts (Doom's damaging sector specials)
static boolean HurtFloor(mobj_t *mo)
{
    const sector_t *sec = mo->subsector ? mo->subsector->sector : NULL;

    if (!sec || mo->z > sec->floorheight)
        return false;
    switch (sec->special)
    {
    case 4: case 5: case 7: case 11: case 16:
        return true;
    default:
        return false;
    }
}

// Called before P_KillMobj (so CTF's flag drop, the same tic, comes after
// and outranks it); damage is as dealt (telefrags are 10000).
void SD_Obituary(mobj_t *target, mobj_t *inflictor, mobj_t *source, int damage)
{
    obit_t *o;
    const char *fmt, *sfmt;
    int victim, killer = -1, p;

    if (!target->player || !Multiplayer())
        return;
    victim = target->player - players;

    if (source && source->player)
    {
        killer = source->player - players;
        if (killer == victim)
        {
            if (inflictor && inflictor->type == MT_BARREL)
                fmt = "%o went boom.";
            else if (inflictor && inflictor != source)
                fmt = "%o should have stood back.";   // own rocket, plasma or BFG
            else
                fmt = "%o suicides.";
        }
        else if (!deathmatch || SD_Teammates(killer, victim))
        {
            static const char *const friendly[4] = {
                "%k mows down a teammate.", "%k seems to need glasses.",
                "%k gets a frag for the other team.", "%k loses another friend." };
            fmt = deathmatch ? friendly[leveltime & 3] : "%k loses another friend.";
        }
        else if (inflictor && inflictor == source && damage >= 10000)
            fmt = "%o was telefragged by %k.";
        else if (inflictor && inflictor->type == MT_BARREL)
            fmt = "%o was killed by %k.";
        else if (inflictor && inflictor->type == MT_ROCKET)
            fmt = "%o rode %k's rocket.";
        else if (inflictor && inflictor->type == MT_PLASMA)
            fmt = "%o was melted by %k's plasma gun.";
        else if (inflictor && inflictor->type == MT_BFG)
            fmt = "%o was splintered by %k's BFG.";
        else
            fmt = WeaponObit(source->player->readyweapon);
    }
    else if (inflictor && inflictor->type == MT_BARREL)
        fmt = "%o went boom.";
    else if (source)
        fmt = MonsterObit(source, inflictor == source, damage);
    else if (HurtFloor(target))
        fmt = "%o mutated.";
    else
        fmt = "%o was squished.";

    if (killer < 0)
        killer = victim;
    if (killer != victim)
        sfmt = "%k killed %o.";
    else if (source && source->player)
        sfmt = fmt;                 // "%o suicides." and the like are short already
    else
        sfmt = "%o died.";

    o = &ring[next];
    next = (next + 1) & 3;
    Format(o->text, sizeof(o->text), fmt, victim, killer);
    Format(o->brief, sizeof(o->brief), sfmt, victim, killer);
    for (p = 0; p < MAXPLAYERS; p++)
        if (playeringame[p])
            SD_Message(p, o->text, SD_MSG_OBIT);
}

// Tests: the message a view shows (-1 the full screen one, else a local
// player's splitscreen view), "" if none.
SD_EXPORT const char *sharedoom_test_message(int view)
{
    extern const char *HU_SD_Message(void);

    if (view < 0)
        return HU_SD_Message();
    if (view < 4 && sd_views[view].msgtics > 0)
        return sd_views[view].message;
    return "";
}

// Tests, only in a game run entirely on this machine: player p picks up the
// nearest bonus or ammo it can take (moved onto it, as sharedoom_test_warp).
// Returns 1 if it took one.
SD_EXPORT int sharedoom_test_pickup(int p)
{
    extern boolean net_client_connected;
    mobj_t *mo, *tried[16];
    int ntried = 0;

    if (net_client_connected || sd_online || p < 0 || p >= MAXPLAYERS || !(mo = players[p].mo) ||
        mo->health <= 0 || gamestate != GS_LEVEL)
        return 0;
    while (ntried < 16)
    {
        mobj_t *best = NULL;
        fixed_t bestd = 0;
        thinker_t *th;
        int bonus, i;

        for (th = thinkercap.next; th != &thinkercap; th = th->next)
        {
            mobj_t *it;
            fixed_t d;

            if (th->function.acp1 != (actionf_p1) P_MobjThinker)
                continue;
            it = (mobj_t *) th;
            if (!(it->flags & MF_SPECIAL))
                continue;
            switch (it->sprite)
            {
            case SPR_BON1: case SPR_BON2: case SPR_CLIP: case SPR_AMMO: case SPR_SHEL:
            case SPR_SBOX: case SPR_ROCK: case SPR_BROK: case SPR_CELL: case SPR_CELP:
                break;
            default:
                continue;
            }
            for (i = 0; i < ntried && tried[i] != it; i++)
                ;
            if (i < ntried)
                continue;
            d = P_AproxDistance(it->x - mo->x, it->y - mo->y);
            if (!best || d < bestd)
            {
                best = it;
                bestd = d;
            }
        }
        if (!best)
            return 0;
        tried[ntried++] = best;
        bonus = players[p].bonuscount;
        if (!P_TeleportMove(mo, best->x, best->y))
            continue;
        mo->z = mo->floorz;
        P_TryMove(mo, mo->x, mo->y);   // touch what lies there
        if (players[p].bonuscount > bonus)
            return 1;
    }
    return 0;
}
