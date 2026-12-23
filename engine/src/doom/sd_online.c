//
// [sharedoom] Online games through the web shell's room.
//
// Chocolate Doom's net client/server cannot add a player to a running game,
// and the room's WebSocket relay is reliable and ordered, so none of its
// acks, resends and clock sync is needed. An online game runs this lockstep
// instead (net_web.c is only the pipe to the shell; Chocolate's net code is
// not used online):
//
// * The host's engine is the clock. Every 1/35 s it makes the next tic: the
//   ticcmd of every human slot (its own local players' and, from a queue,
//   each member's), plus any slot changes, and sends the tic to everyone
//   (room peer 255). Every node runs exactly the host's tics, so the
//   simulation is the same everywhere. A member whose ticcmds are late does
//   not stall the others: its slot gets its last movement without turning
//   or new presses, and a queue that has grown is merged (turns add up).
// * Members build ticcmds for their local players on their own clock and
//   send them to the host (peer 0). Bots run on every node (sd_bots.c).
// * Slot changes (a joiner takes a slot, a leaver's slot gets a bot or
//   empties, the bot quota changes) are tic-stamped events in the tic
//   message, applied before that tic on every node, only during a level.
//   The host's shell says which slots it wants (sharedoom_online_want, from
//   the room's state); the engine turns the difference into events once the
//   joiner's engine is up.
// * A drop-in joiner starts its engine (-sdjoin), says hello, and waits.
//   The host gives it its slots at the next tic boundary in a level and,
//   after that tic, sends it a snapshot: Crispy's savegame (P_Archive*)
//   written into memory, plus what a savegame leaves out but the lockstep
//   needs (game tic, random index, bot state, thinker order, blockmap and
//   sector link order, starts, body queue...). The joiner loads it and runs
//   the tics that follow; nobody else waits for more than the moment the
//   host takes to write it.
// * Every second the host puts a hash of the game state into a tic; nodes
//   compare it with their own (sharedoom_net_status()[7] counts desyncs).
// * The host may hand over: when it leaves, the room makes the member who came
//   next the host (server/src/room.js). That member's engine runs every tic
//   it has and goes on making them from there (sharedoom_online_promote);
//   the others say hello to it again (sharedoom_online_newhost), and anyone
//   who ends up out of step asks it for a snapshot as usual.
// * A member plays the host's tics on its own steady clock, as far behind
//   what has arrived as the connection's worst lateness of the last half
//   minute needs (ArrivalNote), so its jitter and hiccups do not show as
//   stutter or holds; the camera's
//   smoothing follows that clock (I_FracTicHook). It
//   draws its own moves at once: for each frame, the ticcmds it has sent that
//   the host has not used yet (the count in each tic says which) are run on
//   its own player, for movement only (no pickups, lines or sounds), the
//   frame is drawn, and everything is put back exactly as it was, links and
//   all (SD_PredictBegin/End), so the game itself never sees it.
// * Unlagged hits (as Zandronum's sv_unlagged): each ticcmd a member sends
//   says which moment of the game it had on screen (ticcmd_t.inventory), and
//   a player's hitscan or melee attack runs with the other players put back
//   where that moment had them, on every node alike (SD_UnlagBegin).
// * Between frames the shell calls sharedoom_online_tick: the host makes each
//   tic when it is due and a member sends its ticcmds when they are built,
//   not at the next animation frame.
//
// Packets (all integers little endian):
//   'H' hello  node -> host  [nlocal][joining][wad sha1 x20][deh sha1 x20][nonce u32]
//   'C' cmds   node -> host  [count][nlocal] then count*nlocal ticcmd_t
//   'T' tic    host -> all   [tic u32][mask][flags][hash u32 if flags&1]
//                            [nev] nev*[kind, slot, flags] then a ticcmd_t
//                            for every slot in mask (human slots), then for
//                            each of them a byte: how many of that player's
//                            ticcmds the host has used (low 8 bits; counted
//                            from the node's hello)
//   'S' snap   host -> node  [tic u32][total u32][offset u32][bytes]
//   'X' reject host -> node  [text] (other WADs)
// Engine arguments: -sdnet host|join, -sdslots 4 chars of h/b/e (the slots
// at the start), -sdme 2,3 (this node's local slots), -sdjoin (drop-in),
// -sdunlagged 0 (the room's Lag compensation off).
//

#ifdef __EMSCRIPTEN__

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <emscripten.h>

#include "crispy.h"
#include "doomdef.h"
#include "doomstat.h"
#include "d_loop.h"
#include "d_main.h"
#include "deh_main.h"
#include "g_game.h"
#include "hu_stuff.h"
#include "i_system.h"
#include "i_timer.h"
#include "i_video.h"
#include "m_argv.h"
#include "m_misc.h"
#include "net_web.h"
#include "p_local.h"
#include "p_saveg.h"
#include "p_extsaveg.h"
#include "p_spec.h"
#include "p_tick.h"
#include "r_state.h"
#include "r_main.h"
#include "s_sound.h"
#include "sounds.h"
#include "w_checksum.h"
#include "z_zone.h"
#include "sd_bots.h"
#include "sd_game.h"
#include "sd_local.h"
#include "sd_online.h"
#include "sd_rules.h"

#define SD_EXPORT EMSCRIPTEN_KEEPALIVE

boolean sd_online = false;

enum { SLOT_EMPTY, SLOT_HUMAN, SLOT_BOT };
enum { EV_HUMAN = 1, EV_BOT = 2, EV_EMPTY = 3, EV_TDUEL = 4, EV_TPOSX = 5, EV_TPOSY = 6 };   // (EV_T*: tests)
enum { PK_HELLO = 'H', PK_CMDS = 'C', PK_TIC = 'T', PK_SNAP = 'S', PK_REJECT = 'X' };

#define CMDSIZE      ((int) sizeof(ticcmd_t))
#define UNLAG_FLAG   0x40000000  // ticcmd.inventory: a moment of the game seen is in it (unlagged)
#define QLEN         64          // ticcmds queued per member's local player
#define TICQ         2048        // tics a member keeps waiting to run (grows ...)
#define TICQ_MAX     65536       // (... to about half an hour)
#define RESYNC_GAP   (10 * TICRATE)  // at most one resync this often
#define CHUNK        16000       // snapshot bytes per packet
#define HELLO_EVERY  (TICRATE)   // hello resent until the game starts
#define HOST_WAIT    (20 * TICRATE)
#define MAXEV        MAXPLAYERS
#define HASH_EVERY   TICRATE
#define SNAPFILE     "/sd_snapshot.dsg"
#define BODYQUESIZE  32          // g_game.c

static boolean is_host, joining, started;
static boolean resyncing;                  // a snapshot to get back in step (not a drop-in)
static int slotkind[MAXPLAYERS];           // -sdslots
static int maketic;                        // local ticcmds built
static int buildclock = -1;                // I_GetTime of the last build
static int hellotime = -1000;
static int desyncs, lastdesync = -1;
static int ticsrun;
static int snapbytes;                      // last snapshot's size (tests)
static byte wadsha[20], dehsha[20];
static boolean shadone;

// ---- host ------------------------------------------------------------------

typedef struct
{
    ticcmd_t q[QLEN];
    int head, len;
    ticcmd_t last;
    unsigned taken;     // ticcmds used (or dropped) since the node's hello
    int minlen, pops;   // the fewest waiting over the last second (QPop)
    int late;           // tics in a row with no ticcmd waiting (QPop)
} cmdq_t;

typedef struct
{
    boolean hello;      // its engine is up (WADs checked)
    boolean rejected;
    boolean joining;    // a drop-in: needs a snapshot
    unsigned nonce;     // its engine's hello id: a new one (a reload, a resync) gets a new snapshot
    boolean wantsnap;   // owed a snapshot once its slots are in
    int nlocal;
    cmdq_t q[MAXPLAYERS];
} netnode_t;

static netnode_t netnodes[256];
static struct { int kind, peer, local; } want[MAXPLAYERS];
static boolean want_set;
static int simpeer[MAXPLAYERS], simlocal[MAXPLAYERS];
static int clock0, produced, waitstart = -1;
static unsigned lasthash;
static boolean havehash;

// ---- members -------------------------------------------------------------

typedef struct
{
    int tic;
    byte mask, nev, hashed;
    byte ev[MAXEV][3];
    unsigned hash;
    ticcmd_t cmds[MAXPLAYERS];
    byte taken[MAXPLAYERS];     // the host's count of each slot's ticcmds used
    boolean hastaken;           // (an older host sends none)
} ticmsg_t;

static ticmsg_t *ticq;
static int ticq_cap;
static unsigned nonce;           // this engine's hellos (a new one asks for a new snapshot)
static int lastresync = -100000;
static boolean pumping;          // run from the shell's background pump
static int ticq_head, ticq_len;
static byte *snap;
static int snaptotal, snapgot, snaptic = -1;
static boolean snapready;
static char rejected[200];

// the playback clock (ClientPlay)
static double playpos = 1.0;     // how far through the tic on screen (1: the next is due)
static double playtarget = 1.0;  // tics kept in hand against the connection's jitter
static double playlevel = -100;  // tics in hand, smoothed
static double playms = -1;         // (ms, emscripten_get_now: whole ms made the others' drawn speed shake)
static int stalls;
#define PLAY_CATCHUP  (3 * TICRATE)  // more than this in hand: run them at once
#define PLAY_MAXHAND  18.0     // (about half a second)

// own moves ahead of the host (SD_PredictBegin): the keyboard player's last
// 256 ticcmds sent, and the host's count of them used
static ticcmd_t sentcmd[256];
static unsigned sentcount;
static int usedcount = -1;       // from the last tic run; -1 unknown
boolean sd_predicting;           // running predicted moves: no pickups, lines, sounds
static boolean predicted;        // this frame's player is predicted
static int predframes;
int sd_predcorrections;          // corrections the view faded out (tests: net status)
// A correction, faded out (SD_PredictBegin): where each ticcmd took the
// player in the last frame that predicted it, and how far the drawn view is
// from the predicted player (only the view: the game never sees it)
static struct { unsigned seq1; fixed_t x, y; } predring[256];   // seq1: the ticcmd's number + 1
static double predoffx, predoffy;
static int predofftime;
#define PRED_FADE_MS   30.0     // the offset halves in this time
#define PRED_SNAP      (64 * FRACUNIT)   // a jump this big (a teleport): drawn at once
static mobj_t pred_mo;
static player_t pred_pl;
static localview_t pred_lv;
static int pred_prnd;
static struct { unsigned seq; int sfx; } shotsnd[16];   // sounds played ahead (SD_OnlineShotHeard)
static int nshotsnd;
static short ownkeyturn;         // the last ticcmd built: its key and pad turning (BuildLocal)
int SD_KeyboardLocal(void);      // sd_local.c
extern int prndindex;

// chat input line for split views (sd_split.c)
char sd_chatline[80];
boolean sd_chaton;

static void Put32(byte *p, unsigned v)
{
    p[0] = v & 0xff; p[1] = (v >> 8) & 0xff; p[2] = (v >> 16) & 0xff; p[3] = (v >> 24) & 0xff;
}

static unsigned Get32(const byte *p)
{
    return p[0] | (p[1] << 8) | (p[2] << 16) | ((unsigned) p[3] << 24);
}

static void Sha(void)
{
    if (!shadone)
    {
        W_Checksum(wadsha);
        DEH_Checksum(dehsha);
        shadone = true;
    }
}

// ---- startup ---------------------------------------------------------------

static void OnlineRunTics(void);
static void OnlineRecv(int peer, const byte *data, int len);
static fixed_t ClientFracTic(void);
static void UnlagRecord(void);
static void ArrivalReset(void);
static void UnlagClear(void);
static int UnlagViewMoment(void);
extern int sd_unlagged;
void P_SetPsprite(player_t *player, int position, statenum_t stnum);

void SD_OnlineFromArgs(void)
{
    int i, n = 0;
    const char *s;

    i = M_CheckParmWithArgs("-sdnet", 1);
    if (i <= 0)
    {
        return;
    }
    sd_online = true;
    is_host = !strcmp(myargv[i + 1], "host");
    joining = !is_host && M_CheckParm("-sdjoin") > 0;

    for (i = 0; i < MAXPLAYERS; i++)
    {
        slotkind[i] = SLOT_EMPTY;
    }
    i = M_CheckParmWithArgs("-sdslots", 1);
    if (i > 0)
    {
        for (s = myargv[i + 1], n = 0; *s && n < MAXPLAYERS; s++, n++)
        {
            slotkind[n] = *s == 'h' ? SLOT_HUMAN : *s == 'b' ? SLOT_BOT : SLOT_EMPTY;
        }
    }

    // this node's local players: the slots it has in the room
    n = 0;
    i = M_CheckParmWithArgs("-sdme", 1);
    if (i > 0)
    {
        for (s = myargv[i + 1]; *s && n < MAXPLAYERS; )
        {
            int slot = atoi(s);
            if (slot >= 0 && slot < MAXPLAYERS)
            {
                sd_local.player[n++] = slot;
                slotkind[slot] = SLOT_HUMAN;
            }
            while (*s && *s != ',')
                s++;
            if (*s == ',')
                s++;
        }
    }
    if (n == 0)
    {
        sd_local.player[n++] = is_host ? 0 : 1;
        slotkind[sd_local.player[0]] = SLOT_HUMAN;
    }
    sd_local.count = n;
    if (!sd_local.build)
    {
        sd_local.build = SD_BuildLocalTiccmd;
    }

    // the room's Lag compensation rule (unlagged hits; only the host's counts: it puts the
    // moments in its tics or not)
    i = M_CheckParmWithArgs("-sdunlagged", 1);
    if (i > 0)
        sd_unlagged = atoi(myargv[i + 1]) != 0;

    ticq_cap = TICQ;
    ticq = calloc(ticq_cap, sizeof(ticmsg_t));
    nonce = (unsigned) (emscripten_get_now() * 1000.0) ^ ((unsigned) rand() << 8);
    sd_online_runtics = OnlineRunTics;
    net_web_online_recv = OnlineRecv;
    if (!is_host)
        I_FracTicHook = ClientFracTic;
}

void SD_OnlineSettings(void)
{
    int i;

    if (!sd_online)
    {
        return;
    }
    netgame = true;
    consoleplayer = displayplayer = sd_local.player[0];
    for (i = 0; i < MAXPLAYERS; i++)
    {
        playeringame[i] = slotkind[i] != SLOT_EMPTY;
        sd_isbot[i] = slotkind[i] == SLOT_BOT;
    }
    sd_numbots = 0;
    for (i = 0; i < MAXPLAYERS; i++)
    {
        sd_numbots += sd_isbot[i];
    }
}

// ---- slot changes ------------------------------------------------------------

// A body that leaves the game: out of the world (no sector, no blockmap, not
// solid or shootable), so nothing can touch it or stay pointed at it as a
// target, but it stays a valid thing: no dangling pointers, and the body
// queue may remove it later as it would a corpse.
static void Ghost(mobj_t *mo)
{
    P_UnsetThingPosition(mo);
    mo->flags = MF_NOSECTOR | MF_NOBLOCKMAP | MF_NOGRAVITY;
    mo->momx = mo->momy = mo->momz = 0;
    mo->health = 0;
    mo->state = &states[S_PLAY_DIE7];
    mo->tics = -1;
    mo->sprite = mo->state->sprite;
    mo->frame = mo->state->frame;
    P_SetThingPosition(mo);
}

// A fresh player (human or bot) in slot s: the old body (if any) becomes a
// ghost, and G_Ticker's reborn spawns the player at a start this same tic.
static void FreshSpawn(int s, boolean bot, boolean resetfrags)
{
    player_t *p = &players[s];

    if (p->mo == NULL)
    {
        // G_DoReborn checks spots with the player's body: give it one
        mobj_t *mo = P_SpawnMobj(playerstarts[s].x << FRACBITS, playerstarts[s].y << FRACBITS, ONFLOORZ, MT_PLAYER);
        mo->player = p;
        p->mo = mo;
    }
    Ghost(p->mo);
    playeringame[s] = true;
    p->playerstate = PST_REBORN;
    if (resetfrags)
    {
        memset(p->frags, 0, sizeof(p->frags));
        p->killcount = p->itemcount = p->secretcount = 0;
    }
    SD_BotSetSlot(s, bot);
}

// Tests (sharedoom_online_test_duel): a set piece in the game itself, the same on every node.
// EV_TPOSX/Y carry a spot (16 bits in the slot and flags bytes); EV_TDUEL puts player s there
// facing east with a super shotgun and shells, and player (flags & 3) (flags >> 2) * 32 units
// east of it, facing it, with 10000 health so it lives through every hit.
static int testx, testy;

static void TestPlace(player_t *p, fixed_t x, fixed_t y, angle_t an)
{
    mobj_t *mo = p->mo;

    if (!mo)
        return;
    // (put there without P_TeleportMove: the other player may still stand on the spot, and
    // a telefrag would end the test)
    P_UnsetThingPosition(mo);
    mo->x = x;
    mo->y = y;
    P_SetThingPosition(mo);
    mo->floorz = mo->subsector->sector->floorheight;
    mo->ceilingz = mo->subsector->sector->ceilingheight;
    mo->z = mo->floorz;
    mo->momx = mo->momy = mo->momz = 0;
    mo->angle = an;
    mo->reactiontime = 0;
    mo->oldx = mo->x;
    mo->oldy = mo->y;
    mo->oldz = mo->z;
    mo->oldangle = mo->angle;
}

static void TestDuel(int s, int flags)
{
    player_t *sh = &players[s], *tg = &players[flags & 3];
    fixed_t x = testx << FRACBITS, y = testy << FRACBITS;

    if (!playeringame[s] || !playeringame[flags & 3] || !sh->mo || !tg->mo || sh == tg || gamestate != GS_LEVEL)
        return;
    TestPlace(sh, x, y, 0);
    TestPlace(tg, x + ((flags >> 2) * 32 << FRACBITS), y, ANG180);
    sh->health = sh->mo->health = 100;
    sh->weaponowned[wp_supershotgun] = true;
    sh->ammo[am_shell] = sh->maxammo[am_shell];
    sh->readyweapon = wp_supershotgun;
    sh->pendingweapon = wp_nochange;
    P_SetPsprite(sh, ps_weapon, weaponinfo[wp_supershotgun].readystate);
    P_SetPsprite(sh, ps_flash, S_NULL);
    tg->health = tg->mo->health = 10000;
}

static void ApplyEvent(int kind, int s, int flags)
{
    player_t *p;

    if (kind == EV_TPOSX || kind == EV_TPOSY)
    {
        int v = (short) ((s & 255) | ((flags & 255) << 8));
        if (kind == EV_TPOSX)
            testx = v;
        else
            testy = v;
        return;
    }
    if (s < 0 || s >= MAXPLAYERS)
    {
        return;
    }
    p = &players[s];
    switch (kind)
    {
        case EV_HUMAN:
        case EV_BOT:
            FreshSpawn(s, kind == EV_BOT, flags & 1);
            break;
        case EV_TDUEL:
            TestDuel(s, flags);
            break;
        case EV_EMPTY:
            if (p->mo)
            {
                Ghost(p->mo);
                p->mo->player = NULL;
                p->mo = NULL;
            }
            playeringame[s] = false;
            SD_BotSetSlot(s, false);
            break;
    }
}

// ---- the state hash ------------------------------------------------------

static unsigned Mix(unsigned h, unsigned v)
{
    h ^= v + 0x9e3779b9u + (h << 6) + (h >> 2);
    return h;
}

static unsigned StateHash(void)
{
    extern int prndindex;
    unsigned h = 0x811c9dc5u;
    thinker_t *th;
    int i;

    h = Mix(h, gametic);
    h = Mix(h, prndindex);
    h = Mix(h, gamestate);
    for (i = 0; i < MAXPLAYERS; i++)
    {
        h = Mix(h, playeringame[i] | (sd_isbot[i] << 1));
        if (!playeringame[i])
            continue;
        h = Mix(h, players[i].health);
        h = Mix(h, players[i].armorpoints);
        h = Mix(h, players[i].readyweapon);
        h = Mix(h, SD_Frags(i));
    }
    if (gamestate != GS_LEVEL)
    {
        return h;
    }
    for (th = thinkercap.next; th != &thinkercap; th = th->next)
    {
        if (th->function.acp1 == (actionf_p1) P_MobjThinker)
        {
            mobj_t *mo = (mobj_t *) th;
            h = Mix(h, mo->type);
            h = Mix(h, mo->x);
            h = Mix(h, mo->y);
            h = Mix(h, mo->z);
            h = Mix(h, mo->momx ^ (mo->momy << 1));
            h = Mix(h, mo->angle);
            h = Mix(h, mo->health);
            h = Mix(h, (int) (mo->state - states));
            h = Mix(h, mo->tics);
        }
    }
    for (i = 0; i < numsectors; i++)
    {
        h = Mix(h, sectors[i].floorheight ^ (sectors[i].ceilingheight << 3));
    }
    return h;
}

// ---- running tics ----------------------------------------------------------

static void RunOneTic(ticcmd_t *cmds)
{
    boolean ingame[NET_MAXPLAYERS];
    int i;

    for (i = 0; i < NET_MAXPLAYERS; i++)
    {
        ingame[i] = i < MAXPLAYERS && playeringame[i];
    }
    D_LoopInterface()->RunTic(cmds, ingame);
    gametic++;
    ticsrun++;
    UnlagRecord();
}

// The ticcmds of this node's local players for the next tic.
static void BuildLocal(ticcmd_t *out)
{
    int i;

    D_LoopInterface()->RunMenu();
    for (i = 0; i < sd_local.count; i++)
    {
        ticcmd_t cmd;

        memset(&cmd, 0, sizeof(cmd));
        if (i == 0)
            localview.ticangleturn = 0;     // (G_BuildTiccmd: this ticcmd's key and pad turning)
        sd_local.build(i, &cmd, maketic);
        if (i == 0)
        {
            // the part of the turn to spread over the tic in the drawn view (SD_OnlineOwnView):
            // the keys' and pads'; the mouse's was drawn as it came. Without the keyboard and
            // mouse, all of it.
            ownkeyturn = SD_KeyboardLocal() == 0 ? localview.ticangleturn : cmd.angleturn;
        }
        if (cmd.buttons & BT_SPECIAL)
        {
            cmd.buttons = 0;        // no pausing or saving a netgame
        }
        cmd.chatchar = 0;
        cmd.consistancy = 0;
        cmd.inventory = 0;
        out[i] = cmd;
    }
    maketic++;
}

// ---- host ------------------------------------------------------------------

static void QPush(cmdq_t *q, const ticcmd_t *c)
{
    if (q->len == QLEN)
    {
        q->head = (q->head + 1) % QLEN;
        q->len--;
        q->taken++;     // (dropped: the member stops counting it as ahead)
    }
    q->q[(q->head + q->len) % QLEN] = *c;
    q->len++;
}

static ticcmd_t QTake(cmdq_t *q)
{
    ticcmd_t c = q->q[q->head];
    q->head = (q->head + 1) % QLEN;
    q->len--;
    q->taken++;
    return c;
}

// Merge the next waiting ticcmd into c: turns add up, presses are kept, the
// newer movement wins (one move is lost).
static void QMerge(cmdq_t *q, ticcmd_t *c)
{
    ticcmd_t d = QTake(q);

    c->angleturn += d.angleturn;
    c->lookdir += d.lookdir;
    if (d.inventory)
        c->inventory = d.inventory;     // (unlagged: the later of the two moments seen)
    c->forwardmove = d.forwardmove;
    c->sidemove = d.sidemove;
    if (d.buttons & BT_CHANGE)
    {
        c->buttons = (c->buttons & ~(BT_CHANGE | BT_WEAPONMASK)) | (d.buttons & (BT_CHANGE | BT_WEAPONMASK));
    }
    c->buttons |= d.buttons & (BT_ATTACK | BT_USE);
    if (d.lookfly)
        c->lookfly = d.lookfly;
    if (d.arti)
        c->arti = d.arti;
}

// The next ticcmd of a member's player. Late: keep moving as before, but no
// turn and no new presses. A few waiting are a cushion against the
// connection's jitter; a cushion that has not been used for two seconds
// shrinks by one (a merge), so it stays as small as the connection allows
// without running dry at each ordinary hiccup (a member that runs dry stops
// turning for a tic on everyone's screen). Merges are few on purpose: each
// makes the member's own drawn moves (which assume one tic per ticcmd) jump
// back a step (faded out: SD_PredictBegin). Far behind (a hidden page): down
// to two at once.
#define QCUSHION_MAX 12
static ticcmd_t QPop(cmdq_t *q)
{
    ticcmd_t c;

    if (q->len == 0)
    {
        c = q->last;
        c.angleturn = 0;
        c.lookdir = 0;
        c.lookfly = 0;
        c.arti = 0;
        c.buttons &= BT_ATTACK | BT_USE;
        // (unlagged: the member's picture went on a tic for every tic its ticcmd is late)
        q->late++;
        if (c.inventory & UNLAG_FLAG)
            c.inventory = UNLAG_FLAG | ((c.inventory + q->late * 256) & (UNLAG_FLAG - 1));
        return c;
    }
    q->late = 0;
    c = QTake(q);
    if (q->len > QCUSHION_MAX)
    {
        while (q->len > 2)
            QMerge(q, &c);
    }
    if (q->pops == 0 || q->len < q->minlen)
        q->minlen = q->len;
    if (++q->pops >= 2 * TICRATE)
    {
        if (q->minlen >= 2 && q->len >= 1)
            QMerge(q, &c);
        q->pops = 0;
    }
    q->last = c;
    return c;
}

static int CurKind(int s)
{
    return !playeringame[s] ? SLOT_EMPTY : sd_isbot[s] ? SLOT_BOT : SLOT_HUMAN;
}

static void SendTo(int peer, const byte *data, int len)
{
    NET_WEB_Send(peer, data, len);
}

// ---- snapshots ---------------------------------------------------------------

typedef struct
{
    byte *b;
    int n, cap;
} buf_t;

static void BGrow(buf_t *b, int more)
{
    if (b->n + more > b->cap)
    {
        b->cap = (b->n + more) * 2 + 4096;
        b->b = realloc(b->b, b->cap);
    }
}

static void BPut(buf_t *b, const void *p, int n)
{
    BGrow(b, n);
    memcpy(b->b + b->n, p, n);
    b->n += n;
}

static void BInt(buf_t *b, int v)
{
    BPut(b, &v, sizeof(int));
}

typedef struct
{
    const byte *b;
    int n, pos;
    boolean bad;
} rd_t;

static void RGet(rd_t *r, void *p, int n)
{
    if (r->pos + n > r->n)
    {
        r->bad = true;
        memset(p, 0, n);
        return;
    }
    memcpy(p, r->b + r->pos, n);
    r->pos += n;
}

static int RInt(rd_t *r)
{
    int v;
    RGet(r, &v, sizeof(int));
    return v;
}

// mobjs in thinker order (index i+1 = P_ThinkerToIndex)
static mobj_t **mobjlist;
static int nummobjs;

static void ListMobjs(void)
{
    thinker_t *th;
    int cap = 0;

    nummobjs = 0;
    for (th = thinkercap.next; th != &thinkercap; th = th->next)
    {
        if (th->function.acp1 != (actionf_p1) P_MobjThinker)
            continue;
        if (nummobjs == cap)
        {
            cap = cap * 2 + 256;
            mobjlist = realloc(mobjlist, cap * sizeof(mobj_t *));
        }
        mobjlist[nummobjs++] = (mobj_t *) th;
    }
}

// pointer -> index through a sorted copy (no O(n^2) on big maps)
typedef struct { mobj_t *mo; int idx; } mobjidx_t;
static mobjidx_t *sorted;

static int CmpMobj(const void *a, const void *b)
{
    const mobjidx_t *x = a, *y = b;
    return x->mo < y->mo ? -1 : x->mo > y->mo;
}

static void SortMobjs(void)
{
    int i;

    sorted = realloc(sorted, (nummobjs + 1) * sizeof(mobjidx_t));
    for (i = 0; i < nummobjs; i++)
    {
        sorted[i].mo = mobjlist[i];
        sorted[i].idx = i + 1;
    }
    qsort(sorted, nummobjs, sizeof(mobjidx_t), CmpMobj);
}

static int MobjIndex(mobj_t *mo)
{
    int lo = 0, hi = nummobjs - 1;

    if (!mo)
        return 0;
    while (lo <= hi)
    {
        int mid = (lo + hi) / 2;
        if (sorted[mid].mo == mo)
            return sorted[mid].idx;
        if (sorted[mid].mo < mo)
            lo = mid + 1;
        else
            hi = mid - 1;
    }
    return 0;
}

static mobj_t *MobjAt(int idx)
{
    return idx > 0 && idx <= nummobjs ? mobjlist[idx - 1] : NULL;
}

void T_FireFlicker(void *flick);

// Thinker classes as the savegame writes them (P_ArchiveThinkers,
// P_ArchiveSpecials, the extended data's fire flickers): 1 mobj, 2 special,
// 3 fire flicker, 0 not saved.
static int ThinkerClass(thinker_t *th)
{
    int i;

    if (th->function.acp1 == (actionf_p1) P_MobjThinker)
        return 1;
    if (th->function.acv == (actionf_v) NULL)
    {
        for (i = 0; i < MAXCEILINGS; i++)
            if (activeceilings[i] == (ceiling_t *) th)
                return 2;
        for (i = 0; i < MAXPLATS; i++)
            if (activeplats[i] == (plat_t *) th)
                return 2;
        return 0;
    }
    if (th->function.acp1 == (actionf_p1) T_MoveCeiling
     || th->function.acp1 == (actionf_p1) T_VerticalDoor
     || th->function.acp1 == (actionf_p1) T_MoveFloor
     || th->function.acp1 == (actionf_p1) T_PlatRaise
     || th->function.acp1 == (actionf_p1) T_LightFlash
     || th->function.acp1 == (actionf_p1) T_StrobeFlash
     || th->function.acp1 == (actionf_p1) T_Glow)
        return 2;
    if (th->function.acp1 == (actionf_p1) T_FireFlicker)
        return 3;
    return 0;
}

#define SNAP_MAGIC 0x4e4f4453   // "SDON"
static void UnlagWrite(buf_t *b);
static void UnlagRead(rd_t *r);

static void WriteExtra(buf_t *b)
{
    extern int prndindex, rndindex, crndindex;
    extern mobj_t *bodyque[];
    extern int bodyqueslot;
    byte tmp[16384];
    thinker_t *th;
    int i, j, n, counts[4];

    ListMobjs();
    SortMobjs();

    BInt(b, SNAP_MAGIC);
    BInt(b, gametic);
    BInt(b, leveltime);
    BInt(b, levelstarttic);
    BInt(b, prndindex);
    BInt(b, rndindex);
    BInt(b, crndindex);
    BInt(b, deathmatch);
    for (i = 0; i < MAXPLAYERS; i++)
    {
        BInt(b, playeringame[i]);
        BInt(b, sd_isbot[i]);
    }
    n = SD_RulesPack(tmp, sizeof(tmp));
    BInt(b, n);
    BPut(b, tmp, n);
    BInt(b, levelTimer);
    BInt(b, levelTimeCount);
    BPut(b, playerstarts, sizeof(playerstarts));
    BPut(b, playerstartsingame, sizeof(playerstartsingame));
    BPut(b, deathmatchstarts, sizeof(deathmatchstarts));
    BInt(b, (int) (deathmatch_p - deathmatchstarts));
    BInt(b, bodyqueslot);
    for (i = 0; i < BODYQUESIZE; i++)
        BInt(b, MobjIndex(bodyque[i]));
    for (i = 0; i < MAXPLAYERS; i++)
    {
        player_t *p = &players[i];
        BInt(b, MobjIndex(p->attacker));
        BInt(b, p->lookdir);
        BInt(b, p->oldlookdir);
        BInt(b, p->centering);
        BInt(b, p->jumpTics);
        BInt(b, p->recoilpitch);
        BInt(b, p->oldrecoilpitch);
        BInt(b, p->btuse);
        BInt(b, p->btuse_tics);
        BInt(b, p->neghealth);
        BPut(b, p->tryopen, sizeof(p->tryopen));
    }
    n = SD_GameSave(tmp, sizeof(tmp));
    BInt(b, n);
    BPut(b, tmp, n);
    n = SD_BotsSave(tmp, sizeof(tmp));
    BInt(b, n);
    BPut(b, tmp, n);

    // the thinker order (it decides who draws which random number first)
    n = 0;
    for (th = thinkercap.next; th != &thinkercap; th = th->next)
        n += ThinkerClass(th) != 0;
    BInt(b, n);
    memset(counts, 0, sizeof(counts));
    for (th = thinkercap.next; th != &thinkercap; th = th->next)
    {
        int c = ThinkerClass(th);
        if (c)
            BInt(b, (c << 24) | counts[c]++);
    }

    // sector and blockmap link order (who is touched, hit, crushed first)
    for (i = 0; i < numsectors; i++)
    {
        mobj_t *mo;
        for (n = 0, mo = sectors[i].thinglist; mo; mo = mo->snext)
            n++;
        BInt(b, n);
        for (mo = sectors[i].thinglist; mo; mo = mo->snext)
            BInt(b, MobjIndex(mo));
    }
    n = 0;
    for (i = 0; i < bmapwidth * bmapheight; i++)
        n += blocklinks[i] != NULL;
    BInt(b, n);
    for (i = 0; i < bmapwidth * bmapheight; i++)
    {
        mobj_t *mo;
        if (!blocklinks[i])
            continue;
        for (j = 0, mo = blocklinks[i]; mo; mo = mo->bnext)
            j++;
        BInt(b, i);
        BInt(b, j);
        for (mo = blocklinks[i]; mo; mo = mo->bnext)
            BInt(b, MobjIndex(mo));
    }

    // what each sector last heard (P_NoiseAlert): a savegame clears it, but a monster that has
    // not seen anyone yet wakes by it (A_Look), so a joiner without it would play on with
    // sleeping monsters the host's game has woken, and fall out of step
    for (i = 0; i < numsectors; i++)
    {
        BInt(b, MobjIndex(sectors[i].soundtarget));
        BInt(b, sectors[i].soundtraversed);
    }
    UnlagWrite(b);
    BInt(b, SNAP_MAGIC);
}

static void SendSnapshot(int peer)
{
    FILE *f;
    buf_t b = { NULL, 0, 0 };
    long size;
    int off, a;
    byte *pkt;

    save_stream = fopen(SNAPFILE, "wb");
    if (!save_stream)
    {
        return;
    }
    savegame_error = false;
    P_WriteSaveGameHeader("NET GAME");
    P_ArchivePlayers();
    P_ArchiveWorld();
    P_ArchiveThinkers();
    P_ArchiveSpecials();
    P_WriteSaveGameEOF();
    P_WriteExtendedSaveGameData();
    fclose(save_stream);
    save_stream = NULL;

    f = fopen(SNAPFILE, "rb");
    if (!f)
    {
        return;
    }
    fseek(f, 0, SEEK_END);
    size = ftell(f);
    fseek(f, 0, SEEK_SET);
    BInt(&b, (int) size);
    BGrow(&b, size);
    a = (int) fread(b.b + b.n, 1, size, f);
    b.n += a;
    fclose(f);
    remove(SNAPFILE);
    WriteExtra(&b);

    snapbytes = b.n;
    pkt = malloc(13 + CHUNK);
    for (off = 0; off < b.n; off += CHUNK)
    {
        int n = b.n - off < CHUNK ? b.n - off : CHUNK;
        pkt[0] = PK_SNAP;
        Put32(pkt + 1, gametic);
        Put32(pkt + 5, b.n);
        Put32(pkt + 9, off);
        memcpy(pkt + 13, b.b + off, n);
        SendTo(peer, pkt, 13 + n);
    }
    free(pkt);
    free(b.b);
    NET_WEB_Event("snapshot", "sent");
}

// Put the thinker list back in the host's order.
static void RelinkThinkers(rd_t *r)
{
    thinker_t **cls[4] = { NULL, NULL, NULL, NULL }, **order;
    int ncls[4] = { 0, 0, 0, 0 }, cap[4] = { 0, 0, 0, 0 };
    thinker_t *th, *prev;
    int i, k, n, used = 0, total = 0;

    for (th = thinkercap.next; th != &thinkercap; th = th->next)
    {
        int c = ThinkerClass(th);
        total++;
        if (ncls[c] == cap[c])
        {
            cap[c] = cap[c] * 2 + 64;
            cls[c] = realloc(cls[c], cap[c] * sizeof(thinker_t *));
        }
        cls[c][ncls[c]++] = th;
    }
    n = RInt(r);
    order = malloc((total + 1) * sizeof(thinker_t *));
    for (i = 0; i < n; i++)
    {
        int tag = RInt(r), c = (tag >> 24) & 3;
        k = tag & 0xffffff;
        if (c && k < ncls[c] && cls[c][k] && used < total)
        {
            order[used++] = cls[c][k];
            cls[c][k] = NULL;
        }
    }
    // anything the host did not list goes at the end
    for (i = 0; i < 4; i++)
        for (k = 0; k < ncls[i]; k++)
            if (cls[i][k] && used < total)
                order[used++] = cls[i][k];
    prev = &thinkercap;
    for (i = 0; i < used; i++)
    {
        prev->next = order[i];
        order[i]->prev = prev;
        prev = order[i];
    }
    prev->next = &thinkercap;
    thinkercap.prev = prev;
    for (i = 0; i < 4; i++)
        free(cls[i]);
    free(order);
}

static void ReadLinks(rd_t *r)
{
    int i, j, n, cells;

    ListMobjs();
    for (i = 0; i < numsectors; i++)
    {
        mobj_t *prev = NULL;
        n = RInt(r);
        sectors[i].thinglist = NULL;
        for (j = 0; j < n; j++)
        {
            mobj_t *mo = MobjAt(RInt(r));
            if (!mo)
                continue;
            mo->sprev = prev;
            mo->snext = NULL;
            if (prev)
                prev->snext = mo;
            else
                sectors[i].thinglist = mo;
            prev = mo;
        }
    }
    cells = RInt(r);
    memset(blocklinks, 0, bmapwidth * bmapheight * sizeof(*blocklinks));
    for (i = 0; i < cells && !r->bad; i++)
    {
        int cell = RInt(r);
        mobj_t *prev = NULL;
        n = RInt(r);
        for (j = 0; j < n; j++)
        {
            mobj_t *mo = MobjAt(RInt(r));
            if (!mo || cell < 0 || cell >= bmapwidth * bmapheight)
                continue;
            mo->bprev = prev;
            mo->bnext = NULL;
            if (prev)
                prev->bnext = mo;
            else
                blocklinks[cell] = mo;
            prev = mo;
        }
    }
}

static boolean LoadSnapshot(const byte *data, int total)
{
    extern int prndindex, rndindex, crndindex;
    extern mobj_t *bodyque[];
    extern int bodyqueslot;
    rd_t r;
    FILE *f;
    int a, i, n, t_gametic, t_leveltime, t_levelstart, t_prnd, t_rnd, t_crnd, savedmagic;
    int iskind[MAXPLAYERS], ingame[MAXPLAYERS];
    byte tmp[16384];

    if (total < 8)
        return false;
    a = (int) Get32(data);
    if (a <= 0 || a + 4 > total)
        return false;
    f = fopen(SNAPFILE, "wb");
    if (!f)
        return false;
    fwrite(data + 4, 1, a, f);
    fclose(f);

    r.b = data + 4 + a;
    r.n = total - 4 - a;
    r.pos = 0;
    r.bad = false;
    savedmagic = RInt(&r);
    if (savedmagic != SNAP_MAGIC)
        return false;
    t_gametic = RInt(&r);
    t_leveltime = RInt(&r);
    t_levelstart = RInt(&r);
    t_prnd = RInt(&r);
    t_rnd = RInt(&r);
    t_crnd = RInt(&r);
    deathmatch = RInt(&r);
    for (i = 0; i < MAXPLAYERS; i++)
    {
        ingame[i] = RInt(&r);
        iskind[i] = RInt(&r);
    }
    n = RInt(&r);
    if (n > 0 && n <= (int) sizeof(tmp))
    {
        RGet(&r, tmp, n);
        SD_RulesUnpack(tmp, n);
    }
    for (i = 0; i < MAXPLAYERS; i++)
    {
        playeringame[i] = ingame[i];
        sd_isbot[i] = iskind[i];
    }
    sd_numbots = 0;
    for (i = 0; i < MAXPLAYERS; i++)
        sd_numbots += sd_isbot[i];

    // the savegame (as G_DoLoadGame, without its single-player rules)
    save_stream = fopen(SNAPFILE, "rb");
    if (!save_stream)
        return false;
    savegame_error = false;
    if (!P_ReadSaveGameHeader())
    {
        fclose(save_stream);
        return false;
    }
    for (i = 0; i < MAXPLAYERS; i++)
        playeringame[i] = ingame[i];
    gametic = t_gametic;
    G_InitNew(gameskill, gameepisode, gamemap);
    leveltime = t_leveltime;
    P_UnArchivePlayers();
    P_UnArchiveWorld();
    P_UnArchiveThinkers();
    P_UnArchiveSpecials();
    P_RestoreTargets();
    if (!P_ReadSaveGameEOF())
    {
        fclose(save_stream);
        return false;
    }
    P_ReadExtendedSaveGameData(1);
    fclose(save_stream);
    save_stream = NULL;
    remove(SNAPFILE);

    // what the savegame leaves out
    ListMobjs();
    gametic = t_gametic;
    leveltime = t_leveltime;
    levelstarttic = t_levelstart;
    prndindex = t_prnd;
    rndindex = t_rnd;
    crndindex = t_crnd;
    levelTimer = RInt(&r);
    levelTimeCount = RInt(&r);
    RGet(&r, playerstarts, sizeof(playerstarts));
    RGet(&r, playerstartsingame, sizeof(playerstartsingame));
    RGet(&r, deathmatchstarts, sizeof(deathmatchstarts));
    deathmatch_p = deathmatchstarts + RInt(&r);
    bodyqueslot = RInt(&r);
    for (i = 0; i < BODYQUESIZE; i++)
        bodyque[i] = MobjAt(RInt(&r));
    for (i = 0; i < MAXPLAYERS; i++)
    {
        player_t *p = &players[i];
        p->attacker = MobjAt(RInt(&r));
        p->lookdir = RInt(&r);
        p->oldlookdir = RInt(&r);
        p->centering = RInt(&r);
        p->jumpTics = RInt(&r);
        p->recoilpitch = RInt(&r);
        p->oldrecoilpitch = RInt(&r);
        p->btuse = RInt(&r);
        p->btuse_tics = RInt(&r);
        p->neghealth = RInt(&r);
        RGet(&r, p->tryopen, sizeof(p->tryopen));
    }
    n = RInt(&r);
    if (n > 0 && r.pos + n <= r.n)
    {
        SD_GameLoad(r.b + r.pos, n);
        r.pos += n;
    }
    n = RInt(&r);
    if (n > 0 && r.pos + n <= r.n)
    {
        SD_BotsLoad(r.b + r.pos, n);
        r.pos += n;
    }
    RelinkThinkers(&r);
    ReadLinks(&r);
    for (i = 0; i < numsectors && !r.bad; i++)
    {
        sectors[i].soundtarget = MobjAt(RInt(&r));
        sectors[i].soundtraversed = RInt(&r);
    }
    UnlagRead(&r);
    if (RInt(&r) != SNAP_MAGIC || r.bad)
        return false;

    paused = false;
    displayplayer = consoleplayer;
    R_FillBackScreen();
    // A resync in the middle of a level is the same level a moment on: no screen wipe
    // (G_InitNew asked for one). A drop-in's first picture still melts in.
    if (resyncing)
        wipegamestate = gamestate;
    resyncing = false;
    return true;
}

// ---- the host's tic ----------------------------------------------------------

static int testduel[5];     // (tests: sharedoom_online_test_duel)

static void HostTic(void)
{
    byte pkt[16 + MAXEV * 3 + MAXPLAYERS * (sizeof(ticcmd_t) + 1)];
    ticcmd_t cmds[NET_MAXPLAYERS], mine[MAXPLAYERS];
    byte ev[MAXEV][3];
    int nev = 0, s, i, len;
    byte mask = 0;

    BuildLocal(mine);
    for (i = 0; i < sd_local.count; i++)
    {
        QPush(&netnodes[0].q[i], &mine[i]);
    }

    // slot changes, only during a level
    if (gamestate == GS_LEVEL && gameaction == ga_nothing && want_set)
    {
        for (s = 0; s < MAXPLAYERS; s++)
        {
            int cur = CurKind(s);
            if (want[s].kind == SLOT_HUMAN)
            {
                netnode_t *nd = &netnodes[want[s].peer];
                if (!nd->hello || nd->rejected)
                    continue;           // its engine is not up yet
                if (cur == SLOT_HUMAN && simpeer[s] == want[s].peer && simlocal[s] == want[s].local)
                    continue;
                ev[nev][0] = EV_HUMAN;
                ev[nev][1] = s;
                ev[nev][2] = cur != SLOT_BOT;      // a bot's frags stay with the slot
                nev++;
                simpeer[s] = want[s].peer;
                simlocal[s] = want[s].local;
                if (want[s].peer != 0 && nd->joining)
                    nd->wantsnap = true;
            }
            else if (want[s].kind == SLOT_BOT)
            {
                if (cur != SLOT_BOT)
                {
                    ev[nev][0] = EV_BOT;
                    ev[nev][1] = s;
                    ev[nev][2] = 1;
                    nev++;
                }
            }
            else if (cur != SLOT_EMPTY)
            {
                ev[nev][0] = EV_EMPTY;
                ev[nev][1] = s;
                ev[nev][2] = 0;
                nev++;
            }
        }
    }
    if (testduel[0] && gamestate == GS_LEVEL && gameaction == ga_nothing && nev + 2 <= MAXEV)
    {
        // (tests: the spot this tic, the set piece the next)
        if (testduel[0] == 2)
        {
            ev[nev][0] = EV_TPOSX; ev[nev][1] = testduel[3] & 255; ev[nev][2] = (testduel[3] >> 8) & 255; nev++;
            ev[nev][0] = EV_TPOSY; ev[nev][1] = testduel[4] & 255; ev[nev][2] = (testduel[4] >> 8) & 255; nev++;
            testduel[0] = 1;
        }
        else
        {
            ev[nev][0] = EV_TDUEL; ev[nev][1] = testduel[1]; ev[nev][2] = testduel[2]; nev++;
            testduel[0] = 0;
        }
    }
    for (i = 0; i < nev; i++)
    {
        ApplyEvent(ev[i][0], ev[i][1], ev[i][2]);
    }

    memset(cmds, 0, sizeof(cmds));
    for (s = 0; s < MAXPLAYERS; s++)
    {
        if (playeringame[s] && !sd_isbot[s])
        {
            cmds[s] = QPop(&netnodes[simpeer[s] & 255].q[simlocal[s] & 3]);
            if (!sd_unlagged || simpeer[s] == 0)
                cmds[s].inventory = 0;      // (unlagged off; the host's own players see the game as it is)
            mask |= 1 << s;
        }
    }

    pkt[0] = PK_TIC;
    Put32(pkt + 1, gametic);
    pkt[5] = mask;
    pkt[6] = havehash ? 1 : 0;
    len = 7;
    if (havehash)
    {
        Put32(pkt + len, lasthash);
        len += 4;
        havehash = false;
    }
    pkt[len++] = nev;
    for (i = 0; i < nev; i++)
    {
        memcpy(pkt + len, ev[i], 3);
        len += 3;
    }
    for (s = 0; s < MAXPLAYERS; s++)
    {
        if (mask & (1 << s))
        {
            memcpy(pkt + len, &cmds[s], CMDSIZE);
            len += CMDSIZE;
        }
    }
    for (s = 0; s < MAXPLAYERS; s++)
    {
        if (mask & (1 << s))
            pkt[len++] = netnodes[simpeer[s] & 255].q[simlocal[s] & 3].taken & 255;
    }
    SendTo(255, pkt, len);

    RunOneTic(cmds);

    if (gametic % HASH_EVERY == 0)
    {
        lasthash = StateHash();
        havehash = true;
    }

    // drop-in joiners whose slots are in: their snapshot, at a safe moment
    if (gamestate == GS_LEVEL && gameaction == ga_nothing)
    {
        for (i = 1; i < 256; i++)
        {
            netnode_t *nd = &netnodes[i];
            if (!nd->wantsnap || !nd->hello || nd->rejected)
                continue;
            nd->wantsnap = false;
            nd->joining = false;
            SendSnapshot(i);    // (a hash taken just now goes with the next tic)
        }
    }
}

static void HostFrame(int now)
{
    int s, target, n;

    if (!started)
    {
        boolean all = true;

        if (!want_set)
            return;
        if (waitstart < 0)
            waitstart = now;
        for (s = 0; s < MAXPLAYERS; s++)
        {
            if (want[s].kind == SLOT_HUMAN && want[s].peer != 0 && !netnodes[want[s].peer].hello)
                all = false;
        }
        if (!all && now - waitstart < HOST_WAIT)
            return;
        started = true;
        clock0 = now;
        produced = 0;
        for (s = 0; s < MAXPLAYERS; s++)
        {
            simpeer[s] = want[s].kind == SLOT_HUMAN ? want[s].peer : 0;
            simlocal[s] = want[s].kind == SLOT_HUMAN ? want[s].local : 0;
            if (CurKind(s) == SLOT_HUMAN && want[s].kind != SLOT_HUMAN)
            {
                // a human the room no longer has: the slot change fixes it
                simpeer[s] = 255;
            }
        }
        NET_WEB_Event("started", NULL);
    }

    target = now - clock0;
    for (n = 0; produced < target && n < (pumping ? 40 : 10); n++, produced++)
    {
        HostTic();
    }
    if (target - produced > 2 * TICRATE)
    {
        clock0 = now - produced;    // the page was asleep: no racing to catch up
    }
}

// ---- a member's frame ------------------------------------------------------

static void SendHello(void)
{
    byte pkt[3 + 40 + 4];

    Sha();
    pkt[0] = PK_HELLO;
    pkt[1] = sd_local.count;
    pkt[2] = joining ? 1 : 0;
    memcpy(pkt + 3, wadsha, 20);
    memcpy(pkt + 23, dehsha, 20);
    Put32(pkt + 43, nonce);
    SendTo(0, pkt, sizeof(pkt));
}

static void SendCmds(int now)
{
    byte pkt[3 + 8 * MAXPLAYERS * sizeof(ticcmd_t)];
    ticcmd_t mine[MAXPLAYERS];
    int k, i, len = 3;

    if (buildclock < 0)
        buildclock = now;
    k = now - buildclock;
    if (k > 8)
        k = 8;      // the page was asleep: those tics are gone
    buildclock = now;
    if (k <= 0)
        return;
    for (i = 0; i < k; i++)
    {
        BuildLocal(mine);
        {
            int j, moment = UnlagViewMoment();     // (unlagged hits: what was on screen)
            for (j = 0; j < sd_local.count; j++)
                mine[j].inventory = moment;
        }
        sentcmd[sentcount++ & 255] = mine[0];
        memcpy(pkt + len, mine, sd_local.count * CMDSIZE);
        len += sd_local.count * CMDSIZE;
    }
    pkt[0] = PK_CMDS;
    pkt[1] = k;
    pkt[2] = sd_local.count;
    SendTo(0, pkt, len);
}

static void Resync(void)
{
    resyncing = true;
    joining = true;
    nonce++;
    hellotime = -1000;
    sentcount = 0;          // (the host counts again from our new hello)
    predicted = false;
    usedcount = -1;
    nshotsnd = 0;
    playms = -1;
    ArrivalReset();
    free(snap);
    snap = NULL;
    snapready = false;
    snaptic = -1;
}

// Run up to max of the tics that have come; how many ran (-1: a resync began).
static int ClientRunTics(int max)
{
    int n;

    for (n = 0; ticq_len > 0 && n < max; )
    {
        ticmsg_t *m = &ticq[ticq_head];
        ticcmd_t cmds[NET_MAXPLAYERS];
        int i;

        if (m->tic < gametic)
        {
            ticq_head = (ticq_head + 1) % ticq_cap;
            ticq_len--;
            continue;
        }
        if (m->tic > gametic || (m->hashed && StateHash() != m->hash))
        {
            // Tics went missing (the connection dropped a moment) or the state differs from the
            // host's: ask for a fresh snapshot and wait for it, as a drop-in joiner does.
            char why[64];
            desyncs++;
            M_snprintf(why, sizeof(why), "%s tic %d at %d, %d waiting", m->tic > gametic ? "gap" : "hash", m->tic, gametic, ticq_len);
            NET_WEB_Event("desync", why);
            lastdesync = gametic;
            if (ticsrun - lastresync >= RESYNC_GAP || m->tic > gametic)
            {
                lastresync = ticsrun;
                Resync();
                return -1;
            }
        }
        for (i = 0; i < m->nev; i++)
        {
            ApplyEvent(m->ev[i][0], m->ev[i][1], m->ev[i][2]);
        }
        memset(cmds, 0, sizeof(cmds));
        memcpy(cmds, m->cmds, sizeof(m->cmds));
        {
            int me = sd_local.player[0];
            usedcount = m->hastaken && (m->mask & (1 << me)) ? m->taken[me] : -1;
        }
        ticq_head = (ticq_head + 1) % ticq_cap;
        ticq_len--;
        RunOneTic(cmds);
        n++;
    }
    return n;
}

// How unevenly the tics come (ClientPlay's buffer). Each tic's time of arrival against the
// steady clock it was made on (gametic / 35 s): the earliest of the last half minute is how
// fast the connection can be; every other is that late. The buffer covers the lateness of
// anything that happened at least ARR_RANK times in that half minute (the connection's
// hiccups, lost TCP segments: stops of up to ARR_OUTAGE), so ordinary hiccups never hold the
// picture: the others are a steady moment later instead (the user's call: steady extra delay,
// no pauses). A one-off (a slow frame of the host's, a stop of a second) holds once and does
// not leave everyone half a second late for the next half minute. It grows at once and
// shrinks only slowly once the connection has stayed calm (ClientPlay).
// Before, the buffer grew by half a tic at each stall (a hold each time) and shrank by a
// quarter every 5 calm seconds.
#define ARR_N      1024             // tics (29 s)
#define ARR_OUTAGE 500.0            // ms: later than this is a stop of the connection (held)
#define ARR_RANK   10               // the 10th worst of 1024 tics
static double arr_off[ARR_N];
static int arr_n, arr_i;
static double arr_late = 0;         // ms (status: the buffer's reason)

static void ArrivalNote(int tic)
{
    double off = emscripten_get_now() - tic * (1000.0 / TICRATE);
    double base, worst[ARR_RANK];
    int i, k;

    arr_off[arr_i] = off;
    arr_i = (arr_i + 1) % ARR_N;
    if (arr_n < ARR_N)
        arr_n++;
    base = arr_off[0];
    for (i = 1; i < arr_n; i++)
        if (arr_off[i] < base)
            base = arr_off[i];
    for (k = 0; k < ARR_RANK; k++)
        worst[k] = 0;
    for (i = 0; i < arr_n; i++)
    {
        double l = arr_off[i] - base;
        if (l > ARR_OUTAGE || l <= worst[ARR_RANK - 1])
            continue;
        for (k = ARR_RANK - 1; k > 0 && l > worst[k - 1]; k--)
            worst[k] = worst[k - 1];
        worst[k] = l;
    }
    arr_late = arr_n < 4 * ARR_RANK ? worst[0] : worst[ARR_RANK - 1];
}

static void ArrivalReset(void)
{
    arr_n = arr_i = 0;
    arr_late = 0;
}

// Play the tics that have come on a steady clock. Tics come over the room's relay unevenly
// (in pairs, late, early); run as they come, the picture would stutter, and the camera's
// smoothing, which goes by this clock, would jump back and forth. Keep about playtarget tics
// in hand, as many as the connection's lateness needs (ArrivalNote) and no more: a little
// faster when more have piled up, a little slower when few are left.
static void ClientPlay(void)
{
    double ms = emscripten_get_now();
    double dt, level, speed;

    if (pumping || playms < 0 || ticq_len > PLAY_CATCHUP)
    {
        // hidden, just begun, or far behind (a snapshot, a slow frame): catch up now
        if (ClientRunTics(pumping ? 2000 : playms < 0 ? 400 : ticq_len - (int) playtarget) < 0)
            return;
        playms = ms;
        playpos = 1.0;
        playlevel = -100;
        return;
    }
    dt = (ms - playms) * (TICRATE / 1000.0);
    playms = ms;
    if (dt > 4)
        dt = 4;
    {
        // the worst lateness in tics, and most of a tic more for the sawtooth of tics run one
        // by one and a frame's slack; up at once, down by at most a tic in 10 s
        double want = arr_late * (TICRATE / 1000.0) + 0.9;
        want = want < 1.0 ? 1.0 : want > PLAY_MAXHAND ? PLAY_MAXHAND : want;
        if (want >= playtarget)
            playtarget = want;
        else
        {
            playtarget -= dt / (10.0 * TICRATE);
            if (playtarget < want)
                playtarget = want;
        }
    }

    level = ticq_len - playpos;
    playlevel = playlevel < -50 ? level : playlevel + (level - playlevel) * 0.04;
    // (gently: the others' drawn speed follows it; a dip of the level during a hiccup the
    // buffer covers refills by itself)
    speed = 1.0 + (playlevel - playtarget) * 0.03;
    speed = speed < 0.95 ? 0.95 : speed > 1.1 ? 1.1 : speed;
    if (playlevel - playtarget > 4)
    {
        // well behind (after a stop of the connection longer than the buffer): play up to
        // twice as fast to catch up instead of jumping there or staying late
        // (by the smoothed level: the raw one steps by a tic as each arrives, and the others'
        // drawn speed would step with it)
        double hurry = 1.0 + (playlevel - playtarget - 4) * 0.15;
        speed = hurry > 2.0 ? 2.0 : hurry > speed ? hurry : speed;
    }

    playpos += dt * speed;
    while (playpos >= 1.0 && ticq_len > 0)
    {
        if (ClientRunTics(1) < 0)
            return;
        playpos -= 1.0;
    }
    if (playpos >= 1.0)
    {
        // ran dry: hold the picture
        playpos = 1.0;
        stalls++;
    }
}

// The camera's place between two tics, by the playback clock (I_UpdateFracTic).
static fixed_t ClientFracTic(void)
{
    if (!started || joining || playms < 0)
        return I_GetFracRealTime();
    return playpos >= 1.0 ? FRACUNIT : playpos <= 0.0 ? 0 : (fixed_t) (playpos * FRACUNIT);
}

static void ClientFrame(int now)
{
    if (rejected[0])
    {
        NET_WEB_Event("wadmismatch", rejected);
        I_Error("%s", rejected);
    }
    if (joining)
    {
        if (snapready)
        {
            snapready = false;
            if (!LoadSnapshot(snap, snaptotal))
            {
                NET_WEB_Event("failed", "Could not load the game from the host.");
                I_Error("Could not load the game from the host.");
            }
            free(snap);
            snap = NULL;
            joining = false;
            started = true;
            buildclock = now;
            NET_WEB_Event("started", "dropin");
        }
        else
        {
            if (now - hellotime >= 2 * HELLO_EVERY)
            {
                hellotime = now;
                SendHello();
            }
            return;
        }
    }
    if (!started)
    {
        if (ticq_len > 0)
        {
            started = true;
            buildclock = now;
            NET_WEB_Event("started", NULL);
        }
        else
        {
            if (now - hellotime >= HELLO_EVERY)
            {
                hellotime = now;
                SendHello();
            }
            return;
        }
    }
    SendCmds(now);
    ClientPlay();
}

static void OnlineRunTics(void)
{
    int now = I_GetTime();

    I_StartTic();
    D_LoopInterface()->ProcessEvents();
    if (is_host)
    {
        if (!netnodes[0].hello)
        {
            netnodes[0].hello = true;
            netnodes[0].nlocal = sd_local.count;
        }
        HostFrame(now);
    }
    else
    {
        ClientFrame(now);
    }
}

// ---- packets in ------------------------------------------------------------

static void HostRecv(int peer, const byte *data, int len)
{
    netnode_t *nd = &netnodes[peer & 255];
    int i, k, n;

    switch (data[0])
    {
        case PK_HELLO:
            if (len < 47 || peer == 0)
                return;
            Sha();
            if (memcmp(data + 3, wadsha, 20) || memcmp(data + 23, dehsha, 20))
            {
                static const char why[] = "XYour game files differ from the host's.";
                nd->rejected = true;
                SendTo(peer, (const byte *) why, sizeof(why) - 1);
                return;
            }
            if (!nd->hello)
            {
                nd->hello = true;
                nd->nlocal = data[1] > MAXPLAYERS ? MAXPLAYERS : data[1];
                nd->joining = data[2] != 0;
                nd->nonce = Get32(data + 43);
                // (after a handover: a joiner still waiting for its snapshot, its slots already in)
                for (i = 0; i < MAXPLAYERS && nd->joining && started; i++)
                {
                    if (CurKind(i) == SLOT_HUMAN && simpeer[i] == peer)
                        nd->wantsnap = true;
                }
                NET_WEB_Event("hello", nd->joining ? "dropin" : "start");
            }
            else if (data[2] && Get32(data + 43) != nd->nonce)
            {
                // a node already in the game asks again: its page reloaded, or it fell out of
                // step. Its slots stay; it gets a fresh snapshot at the next safe tic.
                nd->nonce = Get32(data + 43);
                nd->joining = true;
                nd->wantsnap = true;
                for (i = 0; i < MAXPLAYERS; i++)
                {
                    nd->q[i].len = 0;
                    nd->q[i].taken = 0;     // (its new engine counts from here)
                }
                NET_WEB_Event("hello", "resync");
            }
            break;
        case PK_CMDS:
            if (len < 3 || !nd->hello)
                return;
            k = data[1];
            n = data[2];
            if (n < 1 || n > MAXPLAYERS || len < 3 + k * n * CMDSIZE)
                return;
            for (i = 0; i < k * n; i++)
            {
                ticcmd_t c;
                memcpy(&c, data + 3 + i * CMDSIZE, CMDSIZE);
                if (c.buttons & BT_SPECIAL)
                    c.buttons = 0;
                c.chatchar = 0;
                QPush(&nd->q[i % n], &c);
            }
            break;
    }
}

static void ClientRecv(int peer, const byte *data, int len)
{
    int i, pos, total, off;

    if (peer != 0)
        return;
    switch (data[0])
    {
        case PK_TIC:
        {
            ticmsg_t *m;
            if (len < 8)
                return;
            if (ticq_len == ticq_cap)
            {
                if (ticq_cap < TICQ_MAX)
                {
                    // (grow, oldest first again)
                    ticmsg_t *q = malloc(2 * ticq_cap * sizeof(ticmsg_t));
                    for (i = 0; i < ticq_len; i++)
                        q[i] = ticq[(ticq_head + i) % ticq_cap];
                    free(ticq);
                    ticq = q;
                    ticq_head = 0;
                    ticq_cap *= 2;
                }
                else
                {
                    ticq_head = (ticq_head + 1) % ticq_cap;   // (then a gap: a resync)
                    ticq_len--;
                }
            }
            m = &ticq[(ticq_head + ticq_len) % ticq_cap];
            memset(m, 0, sizeof(*m));
            m->tic = Get32(data + 1);
            m->mask = data[5];
            m->hashed = data[6] & 1;
            pos = 7;
            // (every field checked against the packet's length before it is read: a short or
            // crafted packet is dropped, never read past its end)
            if (m->hashed)
            {
                if (pos + 4 > len)
                    return;
                m->hash = Get32(data + pos);
                pos += 4;
            }
            if (pos + 1 > len)
                return;
            m->nev = data[pos++];
            if (m->nev > MAXEV || pos + 3 * m->nev > len)
                return;
            for (i = 0; i < m->nev; i++, pos += 3)
                memcpy(m->ev[i], data + pos, 3);
            for (i = 0; i < MAXPLAYERS; i++)
            {
                if (m->mask & (1 << i))
                {
                    if (pos + CMDSIZE > len)
                        return;
                    memcpy(&m->cmds[i], data + pos, CMDSIZE);
                    pos += CMDSIZE;
                }
            }
            if (pos + __builtin_popcount(m->mask) <= len)
            {
                m->hastaken = true;
                for (i = 0; i < MAXPLAYERS; i++)
                {
                    if (m->mask & (1 << i))
                        m->taken[i] = data[pos++];
                }
            }
            ticq_len++;
            ArrivalNote(m->tic);
            break;
        }
        case PK_SNAP:
            if (len < 13 || !joining)
                return;
            total = Get32(data + 5);
            off = Get32(data + 9);
            if (total <= 0 || total > 64 * 1024 * 1024 || off < 0 || off + (len - 13) > total)
                return;
            if (!snap || snaptotal != total || snaptic != (int) Get32(data + 1))
            {
                free(snap);
                snap = malloc(total);
                snaptotal = total;
                snapgot = 0;
                snaptic = Get32(data + 1);
            }
            memcpy(snap + off, data + 13, len - 13);
            snapgot += len - 13;
            if (snapgot >= snaptotal)
                snapready = true;
            break;
        case PK_REJECT:
        {
            char why[200];
            int n = len - 1 < (int) sizeof(why) - 1 ? len - 1 : (int) sizeof(why) - 1;
            memcpy(why, data + 1, n);
            why[n] = '\0';
            // (the error waits for our own frame: never unwind out of the shell's call)
            M_StringCopy(rejected, why, sizeof(rejected));
            break;
        }
    }
}

static void OnlineRecv(int peer, const byte *data, int len)
{
    if (len < 1)
        return;
    if (is_host)
        HostRecv(peer, data, len);
    else
        ClientRecv(peer, data, len);
}

// ---- the shell's side ----------------------------------------------------

// The host's shell: who the room wants in each slot (kind 0 empty, 1 human,
// 2 bot; a human's room peer and local player index).
SD_EXPORT void sharedoom_online_want(int slot, int kind, int peer, int local)
{
    if (slot < 0 || slot >= MAXPLAYERS)
        return;
    want[slot].kind = kind;
    want[slot].peer = peer & 255;
    want[slot].local = local & 3;
    want_set = true;
}

// A member's shell: the room made this node the host (the host left). Run
// every tic that came from the old host, then make the tics from here on.
// The shell has told us who the room wants in each slot already
// (sharedoom_online_want). 0 if this engine cannot: it was still waiting for
// its snapshot.
SD_EXPORT int sharedoom_online_promote(void)
{
    int s;

    if (!sd_online || is_host)
        return sd_online;
    if (joining || !started)
        return 0;
    ClientRunTics(TICQ_MAX);
    if (joining)
        return 0;           // (it fell out of step just now)
    is_host = true;
    I_FracTicHook = NULL;
    ticq_len = 0;
    memset(netnodes, 0, sizeof(netnodes));
    netnodes[0].hello = true;
    netnodes[0].nlocal = sd_local.count;
    for (s = 0; s < MAXPLAYERS; s++)
    {
        // the room's slots as they are: nobody respawns; a slot the room no longer has a
        // human for (the old host's) is changed by the next tic's events
        if (CurKind(s) == SLOT_HUMAN)
        {
            simpeer[s] = want[s].kind == SLOT_HUMAN ? want[s].peer : 255;
            simlocal[s] = want[s].kind == SLOT_HUMAN ? want[s].local : 0;
        }
    }
    clock0 = I_GetTime();
    produced = 0;
    havehash = false;
    NET_WEB_Event("promoted", NULL);
    return 1;
}

// A member's shell: the room has a new host. Say hello to it (its engine has
// no record of us yet) and count our ticcmds from there.
SD_EXPORT void sharedoom_online_newhost(void)
{
    if (!sd_online || is_host)
        return;
    nonce++;
    sentcount = 0;
    usedcount = -1;
    hellotime = I_GetTime();
    ArrivalReset();         // (its tics come on its own clock)
    SendHello();
}

// The host's shell: a member left the room; its node starts over if the
// peer number comes back.
SD_EXPORT void sharedoom_online_forget(int peer)
{
    if (peer > 0 && peer < 256)
        memset(&netnodes[peer], 0, sizeof(netnodes[peer]));
}

// A HUD message for every local player (chat, players coming and going),
// with the chat sound (Crispy's rule: DSRADIO in Doom 2, else DSTINK).
SD_EXPORT void sharedoom_hud_message(const char *text, int sound)
{
    static char ring[4][80];
    static int next;
    char *msg = ring[next];
    int i;

    if (!text || gamestate != GS_LEVEL)
        return;
    next = (next + 1) & 3;
    M_StringCopy(msg, text, sizeof(ring[0]));
    for (i = 0; i < sd_local.count; i++)
    {
        players[sd_local.player[i]].message = msg;
    }
    message_dontfuckwithme = true;
    if (sound)
    {
        S_StartSound(NULL, gamemode == commercial ? sfx_radio : sfx_tink);
    }
}

// The chat input line (the shell owns the keyboard); NULL or "" with on=0
// closes it.
SD_EXPORT void sharedoom_chat_line(int on, const char *text)
{
    sd_chaton = on != 0;
    M_StringCopy(sd_chatline, on && text ? text : "", sizeof(sd_chatline));
    HU_SD_ChatLine(on ? sd_chatline : NULL);
}

// [0] online [1] host [2] started [3] joining [4] game tic [5] tics run
// [6] desyncs [7] last snapshot bytes [8] tics queued [9] slot kinds
// (2 bits each, 0 empty 1 human 2 bot) [10] local players
// [11..14] host: ticcmds queued per slot; member: [11] own ticcmds ahead of the host
// [12] member: tic lateness covered (ms) [13] frames drawn predicted [14] member: corrections faded out
// [15] member: tics kept in hand x100
SD_EXPORT int *sharedoom_online_status(void)
{
    static int st[16];
    int s;

    memset(st, 0, sizeof(st));
    st[0] = sd_online;
    st[1] = is_host;
    st[2] = started;
    st[3] = joining;
    st[4] = gametic;
    st[5] = ticsrun;
    st[6] = desyncs;
    st[7] = snapbytes;
    st[8] = ticq_len;
    for (s = 0; s < MAXPLAYERS; s++)
    {
        st[9] |= CurKind(s) << (2 * s);
        if (is_host && playeringame[s] && !sd_isbot[s])
            st[11 + s] = netnodes[simpeer[s] & 255].q[simlocal[s] & 3].len;
    }
    st[10] = sd_local.count;
    if (!is_host)
    {
        st[11] = usedcount < 0 ? -1 : (int) ((sentcount - (unsigned) usedcount) & 255);
        st[12] = (int) arr_late;    // (the lateness the playback buffer covers, ms)
        st[13] = predframes;
        st[14] = sd_predcorrections;
    }
    st[15] = (int) (playtarget * 100);
    return st;
}

// The shell's pump while the page is hidden (no animation frames then): the game goes on for
// everyone, and a hidden member keeps up.
SD_EXPORT void sharedoom_online_pump(void)
{
    if (!sd_online)
        return;
    pumping = true;
    OnlineRunTics();
    pumping = false;
}

// The shell, between animation frames (a few ms apart) while the page is visible: the host
// makes and sends each tic as soon as it is due, and a member sends its ticcmds as soon as they
// are built, instead of at the next frame (up to 17 ms later at 60 frames a second, 33 at 30,
// more on a slow frame). The tics were made in bursts a frame apart, which the members' buffers
// then had to cover too. A member's playback stays on its frames (ClientPlay).
SD_EXPORT void sharedoom_online_tick(void)
{
    if (!sd_online || !started || pumping)
        return;
    if (is_host)
    {
        OnlineRunTics();
        return;
    }
    if (joining || rejected[0])
        return;
    I_StartTic();
    D_LoopInterface()->ProcessEvents();
    SendCmds(I_GetTime());
}

// How far the view of this node's keyboard player should turn beyond its
// thing's angle: the turning not yet in a tic (Crispy's localview.angle) and,
// on a member, the turns sent that the host has not used yet. 0 when not to
// (not online, dead, frozen by a teleport, another player's view).
angle_t SD_OnlineTurnAhead(const player_t *player)
{
    angle_t a;
    unsigned n, i;
    int sum = 0;

    if (!sd_online || !started || joining || demoplayback || player != &players[consoleplayer]
        || player->playerstate != PST_LIVE || !player->mo || player->mo->reactiontime)
        return 0;
    a = localview.angle;
    if (!is_host && usedcount >= 0 && !predicted)
    {
        n = (sentcount - (unsigned) usedcount) & 255;
        if (n > sentcount)
            n = sentcount;
        if (n < 200)
        {
            for (i = 1; i <= n; i++)
                sum += sentcmd[(sentcount - i) & 255].angleturn;
            a += (angle_t) sum << 16;
        }
    }
    return a;
}

// The drawn view of this node's keyboard player between tics (R_SetupFrame, the camera
// interpolated): its angle beyond its thing's. Every ticcmd built is in it at once (on a
// member, the ones the host has not used yet too: SD_OnlineTurnAhead), and so is the mouse
// turning not yet in one (localview.angle), as Crispy draws a single player's mouse. Only the
// last ticcmd's key and pad turning is spread over the tic it was built for, by this page's
// own clock (ticcmds are built on it), as Crispy's localview.ticangle does it.
// Before: the view took the thing's angle between its last two tics whenever no mouse turning
// was waiting, which on every new tic drew the mouse's last turn back and then forth again
// (a turning view that shook 35 times a second). false: not to (as SD_OnlineTurnAhead).
boolean SD_OnlineOwnView(const player_t *player, angle_t *ahead)
{
    fixed_t frac;
    int64_t left;

    if (!sd_online || !started || joining || demoplayback || player != &players[consoleplayer]
        || player->playerstate != PST_LIVE || !player->mo || player->mo->reactiontime)
        return false;
    if (!is_host && !predicted && (usedcount < 0 || ((sentcount - (unsigned) usedcount) & 255) >= 200))
        return false;       // (not known which turns the thing has: as before)
    *ahead = SD_OnlineTurnAhead(player);
    frac = I_GetFracRealTime();
    left = (int64_t) (FRACUNIT - frac) * ((int64_t) ownkeyturn << 16) / FRACUNIT;
    *ahead -= (angle_t) left;
    return true;
}

// ---- own moves ahead of the host ---------------------------------------------

void P_MovePlayer(player_t *player);
void P_CalcHeight(player_t *player);
void P_XYMovement(mobj_t *mo);
void P_ZMovement(mobj_t *mo);

// One tic of a player's own movement, as P_PlayerThink and P_MobjThinker do it.
static void PredictTic(player_t *pl, const ticcmd_t *cmd)
{
    mobj_t *mo = pl->mo;

    pl->cmd = *cmd;
    if (pl->cheats & CF_NOCLIP)
        mo->flags |= MF_NOCLIP;
    else
        mo->flags &= ~MF_NOCLIP;
    P_MovePlayer(pl);
    P_CalcHeight(pl);
    if (mo->momx || mo->momy)
        P_XYMovement(mo);
    if (mo->z != mo->floorz || mo->momz)
        P_ZMovement(mo);
}

// ---- own shots ahead of the host (drawn and heard only) ----------------------
//
// A member's fire press reached its own screen only when the host's tic with it
// came back: a round trip, the host's cushion and the playback buffer later
// (netlag.py, firelag.py: about 300 ms at 50 ms each way). Its moves and turns
// were already drawn at once (above); now its weapon is too. For the frame, the
// same ticcmds run through the weapon's states (P_MovePsprites) with the weapon
// actions cut down to what shows: the next state, the flash, the light, the
// ammo count, the sound. No shot is fired, nothing random is drawn, and the
// player is put back after the frame with the rest (SD_PredictEnd), so the game
// never sees it. Each sound is played once, the first frame its ticcmd fires
// it; when the real tic fires it, that one is left out (SD_OnlineShotHeard).

int sd_fireahead = 1;            // (sharedoom_fireahead: tests measure with and without)
int sd_ownsounds;                // sounds started from this page's player (tests: sd_net.c)
static boolean wpn_stop, wpn_playing;
static unsigned wpn_seq;         // the ticcmd being run (sentcount numbering)

void A_WeaponReady(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_ReFire(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_CheckReload(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_Lower(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_Raise(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_GunFlash(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_FirePistol(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_FireShotgun(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_FireShotgun2(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_FireCGun(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_FireMissile(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_FirePlasma(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_FireBFG(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_BFGsound(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_OpenShotgun2(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_LoadShotgun2(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_CloseShotgun2(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_Light0(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_Light1(mobj_t *mo, player_t *pl, pspdef_t *psp);
void A_Light2(mobj_t *mo, player_t *pl, pspdef_t *psp);
extern int deh_bfg_cells_per_shot;

// The ticcmd's position against the host's count of them used: -1 is the one the tic being
// run used (ClientRunTics sets usedcount first); 0 and up are still ahead.
static int ShotAhead(unsigned seq)
{
    return (signed char) ((seq - (unsigned) usedcount) & 255);
}

static void WpnSound(void *origin, int sfx)
{
    int k;

    for (k = 0; k < nshotsnd; k++)
    {
        int d = (signed char) ((wpn_seq - shotsnd[k].seq) & 255);
        if (shotsnd[k].sfx == sfx && d >= -2 && d <= 2)
        {
            // played on an earlier frame (a tic or two off when the tics run since then
            // differed from the ticcmds as sent: a merge, a late one; the chaingun's shots are
            // four apart)
            shotsnd[k].seq = wpn_seq;
            return;
        }
    }
    if (nshotsnd == 16)
    {
        memmove(shotsnd, shotsnd + 1, 15 * sizeof(shotsnd[0]));
        nshotsnd--;
    }
    shotsnd[nshotsnd].seq = wpn_seq;
    shotsnd[nshotsnd].sfx = sfx;
    nshotsnd++;
    wpn_playing = true;
    S_StartSound(origin, sfx);
    wpn_playing = false;
}

// The real S_StartSound: false to play it. True for this page's player's sound that a frame
// played ahead already (the oldest such, its ticcmd the one being run or about).
boolean SD_OnlineShotHeard(void *origin, int sfx)
{
    player_t *pl = &players[consoleplayer];
    int k, best = -1, bestd = 1000;

    if (!sd_online || !origin || (origin != pl->so && origin != pl->mo))
        return false;
    if (!wpn_playing && !is_host && usedcount >= 0)
    {
        for (k = 0; k < nshotsnd; k++)
        {
            int d = ShotAhead(shotsnd[k].seq);
            if (shotsnd[k].sfx == sfx && d <= 2 && d >= -8 && d < bestd)
            {
                best = k;
                bestd = d;
            }
        }
        if (best >= 0)
        {
            memmove(shotsnd + best, shotsnd + best + 1, (nshotsnd - best - 1) * sizeof(shotsnd[0]));
            nshotsnd--;
            return true;
        }
    }
    sd_ownsounds++;
    return false;
}

// P_CheckAmmo without its weapon change (a change is not drawn ahead)
static boolean WpnAmmo(player_t *pl)
{
    weapontype_t w = pl->readyweapon;
    int ammo = weaponinfo[w].ammo;
    int count = w == wp_bfg ? deh_bfg_cells_per_shot : w == wp_supershotgun ? 2 : 1;

    if (!pl->weaponowned[w] || (ammo != am_noammo && (ammo >= NUMAMMO || pl->ammo[ammo] < count)))
        return false;
    return true;
}

static void WpnUse(player_t *pl, int n)
{
    int ammo = weaponinfo[pl->readyweapon].ammo;

    if (ammo < NUMAMMO)
        pl->ammo[ammo] = pl->ammo[ammo] > n ? pl->ammo[ammo] - n : 0;
}

static void WpnSet(player_t *pl, int pos, int stnum);

static void WpnFire(player_t *pl)
{
    if (!WpnAmmo(pl))
    {
        wpn_stop = true;
        return;
    }
    WpnSet(pl, ps_weapon, weaponinfo[pl->readyweapon].atkstate);
}

// A weapon state's action, as much of it as is drawn or heard
static void WpnAction(player_t *pl, pspdef_t *psp)
{
    actionf_p3 a = psp->state->action.acp3;
    weapontype_t w = pl->readyweapon;
    int flash = weaponinfo[w].flashstate;

    if (a == (actionf_p3) A_WeaponReady)
    {
        if (pl->pendingweapon != wp_nochange || !pl->health)
            wpn_stop = true;
        else if (pl->cmd.buttons & BT_ATTACK)
        {
            if (!pl->attackdown || (w != wp_missile && w != wp_bfg))
            {
                pl->attackdown = true;
                WpnFire(pl);
            }
        }
        else
            pl->attackdown = false;
    }
    else if (a == (actionf_p3) A_ReFire || a == (actionf_p3) A_CloseShotgun2)
    {
        if (a == (actionf_p3) A_CloseShotgun2)
            WpnSound(pl->so, sfx_dbcls);
        if ((pl->cmd.buttons & BT_ATTACK) && pl->pendingweapon == wp_nochange && pl->health)
        {
            pl->refire++;
            WpnFire(pl);
        }
        else
        {
            pl->refire = 0;
            if (!WpnAmmo(pl))
                wpn_stop = true;
        }
    }
    else if (a == (actionf_p3) A_CheckReload)
    {
        if (!WpnAmmo(pl))
            wpn_stop = true;
    }
    else if (a == (actionf_p3) A_Lower || a == (actionf_p3) A_Raise)
        wpn_stop = true;        // (a weapon change: left to the real tics)
    else if (a == (actionf_p3) A_GunFlash)
        WpnSet(pl, ps_flash, flash);
    else if (a == (actionf_p3) A_FirePistol || a == (actionf_p3) A_FireShotgun || a == (actionf_p3) A_FireShotgun2)
    {
        WpnSound(pl->so, a == (actionf_p3) A_FirePistol ? sfx_pistol : a == (actionf_p3) A_FireShotgun ? sfx_shotgn : sfx_dshtgn);
        WpnUse(pl, a == (actionf_p3) A_FireShotgun2 ? 2 : 1);
        WpnSet(pl, ps_flash, flash);
    }
    else if (a == (actionf_p3) A_FireCGun)
    {
        int ammo = weaponinfo[w].ammo;
        WpnSound(pl->so, sfx_pistol);
        if (ammo < NUMAMMO && !pl->ammo[ammo])
            return;
        WpnUse(pl, 1);
        WpnSet(pl, ps_flash, flash + (psp->state - &states[S_CHAIN1]));
    }
    else if (a == (actionf_p3) A_FirePlasma)
    {
        WpnUse(pl, 1);
        WpnSet(pl, ps_flash, flash);    // (the real one picks one of two at random)
    }
    else if (a == (actionf_p3) A_FireMissile)
        WpnUse(pl, 1);
    else if (a == (actionf_p3) A_FireBFG)
        WpnUse(pl, deh_bfg_cells_per_shot);
    else if (a == (actionf_p3) A_BFGsound)
        WpnSound(pl->mo, sfx_bfg);
    else if (a == (actionf_p3) A_OpenShotgun2)
        WpnSound(pl->so, sfx_dbopn);
    else if (a == (actionf_p3) A_LoadShotgun2)
        WpnSound(pl->so, sfx_dbload);
    else if (a == (actionf_p3) A_Light0)
        pl->extralight = 0;
    else if (a == (actionf_p3) A_Light1)
        pl->extralight = 1;
    else if (a == (actionf_p3) A_Light2)
        pl->extralight = 2;
    // (anything else, the fist's and the saw's hits among them: nothing drawn ahead)
}

// P_SetPsprite with WpnAction
static void WpnSet(player_t *pl, int pos, int stnum)
{
    pspdef_t *psp = &pl->psprites[pos];
    int guard;

    for (guard = 0; guard < 64 && !wpn_stop; guard++)
    {
        state_t *st;

        if (!stnum)
        {
            psp->state = NULL;
            break;
        }
        st = &states[stnum];
        psp->state = st;
        psp->tics = st->tics;
        if (st->misc1)
        {
            psp->sx = psp->sx2 = st->misc1 << FRACBITS;
            psp->sy = psp->sy2 = st->misc2 << FRACBITS;
        }
        if (st->action.acp3)
        {
            WpnAction(pl, psp);
            if (!psp->state)
                break;
        }
        if (psp->tics)
            break;
        stnum = psp->state->nextstate;
    }
}

// One tic of the weapon (P_MovePsprites), for the frame
static void PredictWeapon(player_t *pl)
{
    int i;

    if (pl->cmd.buttons & BT_CHANGE)
        wpn_stop = true;        // (a weapon change: left to the real tics)
    for (i = ps_weapon; i <= ps_flash && !wpn_stop; i++)
    {
        pspdef_t *psp = &pl->psprites[i];
        if (psp->state && psp->tics != -1 && !--psp->tics)
            WpnSet(pl, i, psp->state->nextstate);
    }
    pl->psprites[ps_flash].sx = pl->psprites[ps_weapon].sx;
    pl->psprites[ps_flash].sy = pl->psprites[ps_weapon].sy;
}

// Before a frame is drawn: this member's player where its own ticcmds the
// host has not used yet will take it. Its old position is where the last but
// one of them takes it, so the camera moves smoothly on this page's own clock.
void SD_PredictBegin(void)
{
    player_t *pl = &players[consoleplayer];
    mobj_t *mo = pl->mo;
    unsigned n, i;
    fixed_t ex = 0, ey = 0;
    boolean compared = false;

    predicted = false;
    for (i = 0; i < nshotsnd && usedcount >= 0; )
    {
        if (ShotAhead(shotsnd[i].seq) < -8)
        {
            // played ahead, but the real tic did not fire it: forget it
            memmove(shotsnd + i, shotsnd + i + 1, (nshotsnd - i - 1) * sizeof(shotsnd[0]));
            nshotsnd--;
        }
        else
            i++;
    }
    if (!sd_online || is_host || !started || joining || usedcount < 0 || gamestate != GS_LEVEL
        || demoplayback || !playeringame[consoleplayer] || pl->playerstate != PST_LIVE || !mo
        || mo->reactiontime || sd_isbot[consoleplayer])
        return;
    n = (sentcount - (unsigned) usedcount) & 255;
    if (n == 0 || n > sentcount || n > 70)
    {
        predoffx = predoffy = 0;
        return;
    }
    pred_mo = *mo;
    pred_pl = *pl;
    pred_lv = localview;
    pred_prnd = prndindex;
    sd_predicting = true;
    wpn_stop = !sd_fireahead;
    for (i = n; i > 0; i--)
    {
        if (i == 1)
        {
            mo->oldx = mo->x;
            mo->oldy = mo->y;
            mo->oldz = mo->z;
            mo->oldangle = mo->angle;
            pl->oldviewz = pl->viewz;
            pl->oldlookdir = pl->lookdir;
        }
        PredictTic(pl, &sentcmd[(sentcount - i) & 255]);
        if (!wpn_stop)
        {
            wpn_seq = sentcount - i;
            PredictWeapon(pl);
        }
        {
            // the same ticcmd took the player somewhere else last time: the
            // host's tics have put the prediction right (the newest such one)
            unsigned seq = sentcount - i;
            if (predring[seq & 255].seq1 == seq + 1)
            {
                ex = predring[seq & 255].x - mo->x;
                ey = predring[seq & 255].y - mo->y;
                compared = true;
            }
            predring[seq & 255].seq1 = seq + 1;
            predring[seq & 255].x = mo->x;
            predring[seq & 255].y = mo->y;
        }
    }
    sd_predicting = false;
    {
        // a correction is not drawn as a jump: the view starts where it
        // was and closes the gap over a few frames
        int now = I_GetTimeMS();
        double f = now > predofftime ? pow(0.5, (now - predofftime) / PRED_FADE_MS) : 1.0;
        predofftime = now;
        predoffx *= f;
        predoffy *= f;
        if (compared && (ex || ey))
        {
            if (abs(ex) > PRED_SNAP || abs(ey) > PRED_SNAP)
                predoffx = predoffy = 0;
            else
            {
                predoffx += ex;
                predoffy += ey;
            }
        }
        if (fabs(predoffx) > PRED_SNAP / 2 || fabs(predoffy) > PRED_SNAP / 2)
            predoffx = predoffy = 0;
        if (fabs(predoffx) < 64 && fabs(predoffy) < 64)       // (under 1/1000 of a unit)
            predoffx = predoffy = 0;
        sd_predcorrections += compared && (ex || ey);
    }
    predframes++;
    localview = pred_lv;        // (P_MovePlayer's fast-polling bookkeeping: not ours to keep)
    mo->interp = true;
    predicted = true;
}

// After the frame: everything back as the game left it. The player's thing
// goes back into its sector's and block's lists exactly where it was, since
// the order of those lists is part of the lockstep.
void SD_PredictEnd(void)
{
    player_t *pl = &players[consoleplayer];
    mobj_t *mo = pl->mo;

    if (!predicted)
        return;
    predicted = false;
    P_UnsetThingPosition(mo);
    *mo = pred_mo;
    if (!(mo->flags & MF_NOSECTOR))
    {
        if (mo->snext)
            mo->snext->sprev = mo;
        if (mo->sprev)
            mo->sprev->snext = mo;
        else
            mo->subsector->sector->thinglist = mo;
    }
    if (!(mo->flags & MF_NOBLOCKMAP))
    {
        int bx = (mo->x - bmaporgx) >> MAPBLOCKSHIFT;
        int by = (mo->y - bmaporgy) >> MAPBLOCKSHIFT;

        if (mo->bnext)
            mo->bnext->bprev = mo;
        if (mo->bprev)
            mo->bprev->bnext = mo;
        else if (bx >= 0 && bx < bmapwidth && by >= 0 && by < bmapheight)
            blocklinks[by * bmapwidth + bx] = mo;
    }
    *pl = pred_pl;
    prndindex = pred_prnd;
}

// The drawn view of a predicted player: a correction still fading out
// (R_SetupFrame).
void SD_PredictView(const player_t *player, fixed_t *x, fixed_t *y)
{
    if (!predicted || player != &players[consoleplayer])
        return;
    *x += (fixed_t) predoffx;
    *y += (fixed_t) predoffy;
}

// Is this player drawn where its own moves will take it (the camera follows
// this page's clock then: I_GetFracRealTime)?
boolean SD_Predicted(const player_t *player)
{
    return predicted && player == &players[consoleplayer];
}

// ---- unlagged hits -----------------------------------------------------------
//
// A member sees the other players where the host's tics it has played put them: a moment in
// the past (the tic's way from the host plus the playback buffer), while its own player is
// drawn ahead (above) and its shots land in the host's game later still (its ticcmds' way to
// the host plus the host's cushion). Aimed straight at a player running sideways, the shot
// went where that player had been 10 or more tics before: at 100 ms round trip a super
// shotgun blast centred on him barely scraped him. Zandronum's answer is sv_unlagged: for a
// hitscan attack, the server puts the other players back where the shooter saw them, fires,
// and puts them back (unlagged.cpp). The same here, inside the lockstep:
//
// * Every node keeps where each player was after each of the last UNLAG_TICS tics (the same
//   everywhere: all run the same tics; a snapshot carries it to a joiner).
// * A member puts into each ticcmd it sends (ticcmd_t.inventory, unused by Doom) the moment
//   of the game it had on screen when it built it: the level time of the tic drawn and how far
//   the camera was between it and the one before, in 1/256 tic.
// * When a player's hitscan or melee attack runs (p_pspr.c: the fist, saw, pistol, shotgun,
//   super shotgun, chaingun), every node puts the other players where that moment had them,
//   between two recorded tics, runs the attack, and puts them back. The host stays the
//   authority: it is its tic, with its ticcmd, that every node runs the same way.
// * Blood from a player hit where he was is moved to where he is (Zandronum's hit offset).
//
// The host can turn it off (sharedoom_unlagged 0): it then sends no moments in its tics.
// Projectiles are not rewound (nor in Zandronum): they fly in the game as it is.

#define UNLAG_TICS   64             // the record (a power of two)
#define UNLAG_MAX    (50 * 256)      // at most 50 tics back (Zandronum: 35; here the steady playback buffer adds to it)

typedef struct
{
    int tag;                        // the level time after the tic (0: nothing kept)
    mobj_t *mo;                     // the body it was (a new body: a respawn, no rewinding)
    fixed_t x, y, z;
} unlagpos_t;

static unlagpos_t unlagrec[MAXPLAYERS][UNLAG_TICS];
int sd_unlagged = 1;                // (host: sharedoom_unlagged)
static boolean unlag_on;            // players moved back (SD_UnlagBegin)
static struct { mobj_t *mo; fixed_t x, y, z, fx, fy, fz, floorz, ceilingz; } unlag_moved[MAXPLAYERS];
static int unlag_nmoved;
static int unlag_shots[MAXPLAYERS], unlag_hits[MAXPLAYERS][MAXPLAYERS];   // (tests)
static int unlag_lastlag[MAXPLAYERS];   // the last attack's rewind, 1/256 tic (tests)
static int unlag_lastlt = 0x7fffffff;   // the level time recorded last

// After each tic, on every node.
static void UnlagRecord(void)
{
    int i;

    if (gamestate != GS_LEVEL)
        return;
    if (leveltime <= unlag_lastlt)
        UnlagClear();       // (a new level: nothing from the last one)
    unlag_lastlt = leveltime;
    for (i = 0; i < MAXPLAYERS; i++)
    {
        unlagpos_t *u = &unlagrec[i][leveltime & (UNLAG_TICS - 1)];
        mobj_t *mo = players[i].mo;

        if (!playeringame[i] || !mo || (mo->flags & MF_NOBLOCKMAP))
        {
            u->tag = 0;
            continue;
        }
        u->tag = leveltime;
        u->mo = mo;
        u->x = mo->x;
        u->y = mo->y;
        u->z = mo->z;
    }
}

static void UnlagClear(void)
{
    memset(unlagrec, 0, sizeof(unlagrec));
}

// (the snapshot: who was where, the body as "the player's own now" or not)
static void UnlagWrite(buf_t *b)
{
    int i, k;

    for (i = 0; i < MAXPLAYERS; i++)
        for (k = 0; k < UNLAG_TICS; k++)
        {
            unlagpos_t *u = &unlagrec[i][k];
            boolean ok = u->tag && u->mo && u->mo == players[i].mo;
            BInt(b, ok ? u->tag : 0);
            BInt(b, u->x);
            BInt(b, u->y);
            BInt(b, u->z);
        }
}

static void UnlagRead(rd_t *r)
{
    int i, k;

    for (i = 0; i < MAXPLAYERS; i++)
        for (k = 0; k < UNLAG_TICS; k++)
        {
            unlagpos_t *u = &unlagrec[i][k];
            u->tag = RInt(r);
            u->x = RInt(r);
            u->y = RInt(r);
            u->z = RInt(r);
            u->mo = u->tag ? players[i].mo : NULL;
        }
    unlag_lastlt = leveltime;
}

// Where player i was at the moment t (1/256 tic of level time); false: not known.
static boolean UnlagAt(int i, int t, fixed_t *x, fixed_t *y, fixed_t *z)
{
    int a = t >> 8, f = t & 255;
    unlagpos_t *u = &unlagrec[i][a & (UNLAG_TICS - 1)];
    unlagpos_t *v = &unlagrec[i][(a + 1) & (UNLAG_TICS - 1)];
    mobj_t *mo = players[i].mo;

    if (u->tag != a || u->mo != mo)
        return false;
    if (!f || v->tag != a + 1 || v->mo != mo)
    {
        *x = u->x;
        *y = u->y;
        *z = u->z;
        return true;
    }
    // (integers only: the same on every node)
    *x = u->x + (fixed_t) (((int64_t) (v->x - u->x) * f) >> 8);
    *y = u->y + (fixed_t) (((int64_t) (v->y - u->y) * f) >> 8);
    *z = u->z + (fixed_t) (((int64_t) (v->z - u->z) * f) >> 8);
    return true;
}

// A player's hitscan or melee attack is about to run (p_pspr.c): the other players where its
// ticcmd says it saw them.
void SD_UnlagBegin(player_t *pl)
{
    int me = (int) (pl - players), i, lag, t;

    if (unlag_on || me < 0 || me >= MAXPLAYERS)
        return;
    unlag_shots[me]++;
    unlag_lastlag[me] = 0;
    if (!sd_online || gamestate != GS_LEVEL || sd_isbot[me] || !(pl->cmd.inventory & UNLAG_FLAG))
        return;
    t = pl->cmd.inventory & (UNLAG_FLAG - 1);
    lag = leveltime * 256 - t;
    if (lag <= 0)
        return;
    if (lag > UNLAG_MAX)
        lag = UNLAG_MAX;
    t = leveltime * 256 - lag;
    unlag_lastlag[me] = lag;
    unlag_on = true;
    unlag_nmoved = 0;
    for (i = 0; i < MAXPLAYERS; i++)
    {
        mobj_t *mo = players[i].mo;
        fixed_t x, y, z;

        if (i == me || !playeringame[i] || !mo || (mo->flags & (MF_NOBLOCKMAP | MF_NOSECTOR)))
            continue;
        if (!UnlagAt(i, t, &x, &y, &z) || (x == mo->x && y == mo->y && z == mo->z))
            continue;
        unlag_moved[unlag_nmoved].mo = mo;
        unlag_moved[unlag_nmoved].x = mo->x;
        unlag_moved[unlag_nmoved].y = mo->y;
        unlag_moved[unlag_nmoved].z = mo->z;
        unlag_moved[unlag_nmoved].floorz = mo->floorz;
        unlag_moved[unlag_nmoved].ceilingz = mo->ceilingz;
        unlag_moved[unlag_nmoved].fx = x;
        unlag_moved[unlag_nmoved].fy = y;
        unlag_moved[unlag_nmoved].fz = z;
        unlag_nmoved++;
        P_UnsetThingPosition(mo);
        mo->x = x;
        mo->y = y;
        mo->z = z;
        P_SetThingPosition(mo);
    }
}

// ... and has run: everyone back (unless the attack itself moved someone, as Zandronum).
void SD_UnlagEnd(void)
{
    int k;

    if (!unlag_on)
        return;
    unlag_on = false;
    for (k = 0; k < unlag_nmoved; k++)
    {
        mobj_t *mo = unlag_moved[k].mo;

        if (mo->x != unlag_moved[k].fx || mo->y != unlag_moved[k].fy || mo->z != unlag_moved[k].fz)
            continue;
        P_UnsetThingPosition(mo);
        mo->x = unlag_moved[k].x;
        mo->y = unlag_moved[k].y;
        mo->z = unlag_moved[k].z;
        P_SetThingPosition(mo);
        mo->floorz = unlag_moved[k].floorz;
        mo->ceilingz = unlag_moved[k].ceilingz;
    }
    unlag_nmoved = 0;
}

// A hitscan hit on th at x, y, z (PTR_ShootTraverse): a player hit where he was gets the blood
// where he is.
void SD_UnlagHit(mobj_t *shooter, mobj_t *th, fixed_t *x, fixed_t *y, fixed_t *z)
{
    int k;

    if (shooter && shooter->player && th->player)
    {
        int a = (int) (shooter->player - players), b = (int) (th->player - players);
        if (a >= 0 && a < MAXPLAYERS && b >= 0 && b < MAXPLAYERS)
            unlag_hits[a][b]++;
    }
    if (!unlag_on)
        return;
    for (k = 0; k < unlag_nmoved; k++)
    {
        if (unlag_moved[k].mo == th)
        {
            *x += unlag_moved[k].x - unlag_moved[k].fx;
            *y += unlag_moved[k].y - unlag_moved[k].fy;
            *z += unlag_moved[k].z - unlag_moved[k].fz;
            return;
        }
    }
}

// The moment this member has on screen, for its ticcmds (SendCmds): the level time of the
// tic drawn last and how far the camera was from the one before it.
static int UnlagViewMoment(void)
{
    double f;
    int t;

    if (gamestate != GS_LEVEL || playms < 0 || joining)
        return 0;
    f = playpos < 0.0 ? 0.0 : playpos > 1.0 ? 1.0 : playpos;
    if (!crispy->uncapped)
        f = 1.0;            // (35 frames a second: the others are drawn where the last tic put them)
    t = (leveltime - 1) * 256 + (int) (f * 256.0 + 0.5);
    if (t <= 0)
        return 0;
    return UNLAG_FLAG | (t & (UNLAG_FLAG - 1));
}

// Tests, on the host: player shooter to x, y facing east with a super shotgun, player target dist
// units east of it facing it, in the game itself (two tics' events, so every node does it).
SD_EXPORT int sharedoom_online_test_duel(int shooter, int target, int x, int y, int dist)
{
    if (!sd_online || !is_host || !started || shooter < 0 || shooter >= MAXPLAYERS || target < 0 || target >= MAXPLAYERS)
        return 0;
    testduel[0] = 2;
    testduel[1] = shooter;
    testduel[2] = target | ((dist / 32) << 2);
    testduel[3] = x;
    testduel[4] = y;
    return 1;
}

// The host's shell or tests: unlagged hits on (1) or off (0); -1 only asks.
SD_EXPORT int sharedoom_unlagged(int on)
{
    int was = sd_unlagged;
    if (on >= 0)
        sd_unlagged = on != 0;
    return was;
}

// Tests: [0..3] attacks run per player, [4..19] hitscan hits [shooter * 4 + target],
// [20..23] the last attack's rewind per player (1/256 tic), [24] unlagged on (host).
SD_EXPORT int *sharedoom_unlag_status(void)
{
    static int st[25];
    int i, j;

    for (i = 0; i < MAXPLAYERS; i++)
    {
        st[i] = unlag_shots[i];
        st[20 + i] = unlag_lastlag[i];
        for (j = 0; j < MAXPLAYERS; j++)
            st[4 + i * 4 + j] = unlag_hits[i][j];
    }
    st[24] = sd_unlagged;
    return st;
}

boolean SD_OnlineStarted(void)
{
    return sd_online && started;
}

int SD_OnlineDesyncs(void)
{
    return desyncs;
}

#endif
