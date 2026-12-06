//
// [sharedoom] Deathmatch / co-op bots.
//
// Ported from b_bot.c of Doom 64 Splitscreen by Vio (GPL-3; used here by its
// author's permission, so this file and the combined program are GPL-3).
//
// Bots occupy free player slots and produce an ordinary ticcmd, as a player's
// controller would, so every game rule (pickups, damage, weapon changes,
// doors) runs through the normal player code. They turn at a skill-limited
// rate.
//
// Behaviour: pick the nearest visible enemy (other players in deathmatch,
// monsters in co-op), face it with skill-scaled error, fire when lined up,
// strafe and keep a working distance (chasing a far one along a route), with
// the weapon that suits the range and the ammo. Without an enemy, head for
// the most useful item the route graph can reach, press unused switches,
// follow the nearest human in co-op, otherwise wander to random reachable
// spots. Routes are followed by steering straight at the farthest opening
// ahead that can be walked to; a bot that stops getting closer backs off and
// routes around the opening it was stuck at.
//
// Porting notes (Doom 64 -> vanilla):
// - Doom 64 subsectors carry convex leaf polygons; vanilla's don't. They are
//   rebuilt at level start by clipping down the BSP partitions and then by
//   the subsector's own segs (as glBSP / PrBoom's gl_preprocess do), so open
//   BSP boundaries become graph edges.
// - Vanilla line specials: manual doors (with keys), use-lifts, S1 switches,
//   teleporters 39/97 to the MT_TELEPORTMAN in the tagged sector.
// - The thinker list replaces mobjhead; references to removed things are
//   cleared by SD_BotsForget instead of searching the list.
// - Output is a ticcmd (angleturn, forwardmove, sidemove, buttons); the bot
//   never writes mo->angle.
// - Determinism: run inside G_Ticker from shared state on every node, with a
//   private random number generator (never P_Random).
// - New: weapon choice by range and ammo; co-op bots follow a human.
//

#include <limits.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "doomdef.h"
#include "d_items.h"
#include "deh_misc.h"
#include "doomstat.h"
#include "i_system.h"
#include "m_bbox.h"
#include "p_mapformat.h"
#include "p_local.h"
#include "p_spec.h"
#include "r_local.h"
#include "sd_bots.h"
#include "sd_online.h"
#include "sd_rando.h"
#include "sd_rules.h"
#include "sd_team.h"
#include "sd_web.h"
#include "z_zone.h"

boolean sd_isbot[MAXPLAYERS];
int     sd_numbots;
int     sd_botstats[4 + MAXPLAYERS];    // subsectors, edges, switch presses, -, shots per player

extern boolean net_client_connected;

//============================================================================
// private random numbers: the game's P_Random sequence is never touched
//============================================================================

static unsigned int bot_rng;

static int B_Random(void)
{
    bot_rng ^= bot_rng << 13;
    bot_rng ^= bot_rng >> 17;
    bot_rng ^= bot_rng << 5;
    return (bot_rng >> 24) & 0xff;
}

//============================================================================
// things: the thinker list
//============================================================================

static mobj_t *B_NextMobj(thinker_t *th)
{
    for (th = th->next; th != &thinkercap; th = th->next)
    {
        if (th->function.acp1 == (actionf_p1) P_MobjThinker)
            return (mobj_t *) th;
    }
    return NULL;
}

#define FOR_MOBJS(mo) for (mo = B_NextMobj(&thinkercap); mo; mo = B_NextMobj(&mo->thinker))

//============================================================================
// convex subsector polygons, from the BSP
//============================================================================

typedef struct
{
    double x, y;
} pt_t;

static pt_t *poly_pts;          // every subsector's polygon, one after another
static int   poly_cap, poly_used;
static int  *poly_first;        // [numsubsectors]
static int  *poly_num;

// keep the part of polygon 'in' where a*x + b*y + c >= 0
static int B_ClipPoly(const pt_t *in, int n, double a, double b, double c, pt_t *out)
{
    int i, m = 0;

    for (i = 0; i < n; i++)
    {
        const pt_t *p = &in[i], *q = &in[(i + 1) % n];
        double sp = a * p->x + b * p->y + c;
        double sq = a * q->x + b * q->y + c;

        if (sp >= 0)
            out[m++] = *p;
        if ((sp >= 0) != (sq >= 0))
        {
            double t = sp / (sp - sq);
            out[m].x = p->x + (q->x - p->x) * t;
            out[m].y = p->y + (q->y - p->y) * t;
            m++;
        }
    }
    return m;
}

static void B_StorePoly(int ss, const pt_t *pts, int n)
{
    if (poly_used + n > poly_cap)
    {
        poly_cap = (poly_used + n) * 2 + 1024;
        poly_pts = I_Realloc(poly_pts, poly_cap * sizeof(pt_t));
    }
    memcpy(&poly_pts[poly_used], pts, n * sizeof(pt_t));
    poly_first[ss] = poly_used;
    poly_num[ss] = n;
    poly_used += n;
}

// leaf: the cell, cut down by the subsector's own segs (it lies in front of every one)
static void B_LeafPoly(int ss, pt_t *poly, int n)
{
    subsector_t *sub = &subsectors[ss];
    pt_t *tmp = malloc((n + sub->numlines + 4) * sizeof(pt_t));
    pt_t *cur = malloc((n + sub->numlines + 4) * sizeof(pt_t));
    int i;

    memcpy(cur, poly, n * sizeof(pt_t));
    for (i = 0; i < sub->numlines && n >= 3; i++)
    {
        seg_t *sg = &segs[sub->firstline + i];
        double x1 = sg->v1->x / 65536.0, y1 = sg->v1->y / 65536.0;
        double dx = sg->v2->x / 65536.0 - x1, dy = sg->v2->y / 65536.0 - y1;
        double len = dx * dx + dy * dy;
        pt_t *sw;

        if (len < 1e-6)
            continue;
        // right of v1 -> v2 is the front: dy*(x-x1) - dx*(y-y1) >= 0 (small slack against rounding)
        n = B_ClipPoly(cur, n, dy, -dx, -dy * x1 + dx * y1 + 0.1 * sqrt(len), tmp);
        sw = cur; cur = tmp; tmp = sw;
    }
    if (n >= 3)
        B_StorePoly(ss, cur, n);
    free(tmp);
    free(cur);
}

static void B_SplitNode(int num, pt_t *poly, int n, int depth)
{
    node_t *nd;
    pt_t *half;
    double x, y, dx, dy;
    int m;

    if (num & NF_SUBSECTOR)
    {
        int ss = num & ~NF_SUBSECTOR;
        if (ss < numsubsectors)
            B_LeafPoly(ss, poly, n);
        return;
    }
    if (n < 3 || depth > 256)
        return;

    nd = &nodes[num];
    x = nd->x / 65536.0;
    y = nd->y / 65536.0;
    dx = nd->dx / 65536.0;
    dy = nd->dy / 65536.0;
    half = malloc((n + 2) * sizeof(pt_t));

    // children[0] is the front: R_PointOnSide's dy*(x-nx) - dx*(y-ny) > 0
    m = B_ClipPoly(poly, n, dy, -dx, -dy * x + dx * y, half);
    B_SplitNode(nd->children[0], half, m, depth + 1);
    m = B_ClipPoly(poly, n, -dy, dx, dy * x - dx * y, half);
    B_SplitNode(nd->children[1], half, m, depth + 1);
    free(half);
}

static void B_BuildPolys(void)
{
    pt_t box[4];
    double x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    int i;

    poly_first = Z_Malloc(numsubsectors * sizeof(int), PU_LEVEL, NULL);
    poly_num = Z_Malloc(numsubsectors * sizeof(int), PU_LEVEL, NULL);
    memset(poly_num, 0, numsubsectors * sizeof(int));
    poly_used = 0;

    for (i = 0; i < numvertexes; i++)
    {
        double vx = vertexes[i].x / 65536.0, vy = vertexes[i].y / 65536.0;
        if (vx < x0) x0 = vx;
        if (vx > x1) x1 = vx;
        if (vy < y0) y0 = vy;
        if (vy > y1) y1 = vy;
    }
    x0 -= 64; y0 -= 64; x1 += 64; y1 += 64;
    box[0].x = x0; box[0].y = y0;
    box[1].x = x1; box[1].y = y0;
    box[2].x = x1; box[2].y = y1;
    box[3].x = x0; box[3].y = y1;

    if (numnodes == 0)
        B_LeafPoly(0, box, 4);
    else
        B_SplitNode(numnodes - 1, box, 4, 0);
}

// is (x,y) inside subsector ss's polygon (within 'slack' map units)?
static boolean B_InPoly(int ss, double x, double y, double slack)
{
    const pt_t *p = &poly_pts[poly_first[ss]];
    int n = poly_num[ss], i, pos = 0, neg = 0;

    if (n < 3)
        return false;
    for (i = 0; i < n; i++)
    {
        const pt_t *a = &p[i], *b = &p[(i + 1) % n];
        double ex = b->x - a->x, ey = b->y - a->y;
        double len = ex * ex + ey * ey;
        double d;

        if (len < 1e-9)
            continue;
        d = (ex * (y - a->y) - ey * (x - a->x)) / sqrt(len);   // signed distance from the edge's line
        if (d > slack)
            pos++;
        else if (d < -slack)
            neg++;
    }
    return !(pos && neg);   // convex: inside means never clearly on both sides
}

//============================================================================
// navigation graph: subsectors connected through passable two-sided segs,
// open BSP boundaries and teleporters
//============================================================================

#define MAXPATH     48

typedef struct
{
    int     to;             // neighbouring subsector
    int     seg;            // >= 0 seg crossed; -1 open BSP boundary; <= -2 teleporter line (-2 - line)
    int     ax, ay;         // middle of the opening (map units)
    fixed_t x1, y1, x2, y2; // its ends
} navedge_t;

static int       *nav_first;    // [numsubsectors+1] edge ranges
static navedge_t *nav_edges;
static int        nav_cap;
static int       *nav_parent;   // flood scratch: subsector we came from ...
static int       *nav_pedge;    // ... through this edge
static int       *nav_len;      // ... after walking about this far
static int       *nav_queue;
static int        nav_floodfrom;
static boolean    nav_ready;
static int        nav_plannedtic;
static player_t  *nav_player;   // whose keys open locked doors in this flood

static int B_SubsectorNum(fixed_t x, fixed_t y)
{
    return (int) (R_PointInSubsector(x, y) - subsectors);
}

// point just in front of a line (its front side), where a teleporter is entered from
static void B_LineFront(line_t *ld, fixed_t dist, fixed_t *x, fixed_t *y)
{
    fixed_t mx = (ld->v1->x >> 1) + (ld->v2->x >> 1);
    fixed_t my = (ld->v1->y >> 1) + (ld->v2->y >> 1);
    angle_t an = R_PointToAngle2(ld->v1->x, ld->v1->y, ld->v2->x, ld->v2->y) - ANG90;
    *x = mx + FixedMul(dist, finecosine[an >> ANGLETOFINESHIFT]);
    *y = my + FixedMul(dist, finesine[an >> ANGLETOFINESHIFT]);
}

static boolean B_IsTeleport(line_t *ld)
{
    return ld->special == 39 || ld->special == 97;   // W1 / WR teleport (players)
}

// the destination of a teleporter line, as EV_Teleport finds it
static mobj_t *B_TeleportDest(line_t *ld)
{
    int i;
    mobj_t *m;

    for (i = 0; i < numsectors; i++)
    {
        if (sectors[i].tag != ld->tag)
            continue;
        FOR_MOBJS(m)
        {
            if (m->type == MT_TELEPORTMAN && m->subsector->sector == &sectors[i])
                return m;
        }
    }
    return NULL;
}

static navedge_t *B_NewEdge(int **efrom, int *n, int from)
{
    if (*n >= nav_cap)
    {
        nav_cap = nav_cap * 2 + 1024;
        nav_edges = I_Realloc(nav_edges, nav_cap * sizeof(navedge_t));
        *efrom = I_Realloc(*efrom, nav_cap * sizeof(int));
    }
    (*efrom)[*n] = from;
    return &nav_edges[(*n)++];
}

typedef struct
{
    double lo, hi;
    int seg;
} span_t;

static void B_BuildNav(void)
{
    int i, j, k, n, ns, np, from;
    int *efrom = NULL;
    navedge_t *ed, *sorted;
    int *fill;
    span_t spans[64], pieces[2 * 64 + 1];

    nav_ready = false;
    if (numsubsectors <= 0)
        return;

    B_BuildPolys();

    nav_first = Z_Malloc((numsubsectors + 1) * sizeof(int), PU_LEVEL, NULL);
    nav_parent = Z_Malloc(numsubsectors * sizeof(int), PU_LEVEL, NULL);
    nav_queue = Z_Malloc(numsubsectors * sizeof(int), PU_LEVEL, NULL);
    nav_pedge = Z_Malloc(numsubsectors * sizeof(int), PU_LEVEL, NULL);
    nav_len = Z_Malloc(numsubsectors * sizeof(int), PU_LEVEL, NULL);
    nav_cap = 0;
    nav_edges = NULL;

    // edges from each subsector's polygon: two-sided segs along it and the open stretches between them
    n = 0;
    for (i = 0; i < numsubsectors; i++)
    {
        subsector_t *sub = &subsectors[i];
        const pt_t *pp = &poly_pts[poly_first[i]];
        int nv = poly_num[i];

        for (j = 0; j < nv; j++)
        {
            pt_t a = pp[j], b = pp[(j + 1) % nv];
            double ex = b.x - a.x, ey = b.y - a.y, l2 = ex * ex + ey * ey, len, cur;

            if (l2 < 1.0)
                continue;
            len = sqrt(l2);

            // the segs lying along this edge, as stretches of it (0..1)
            ns = 0;
            for (k = 0; k < sub->numlines && ns < 64; k++)
            {
                seg_t *sg = &segs[sub->firstline + k];
                double sx = sg->v1->x / 65536.0, sy = sg->v1->y / 65536.0;
                double tx = sg->v2->x / 65536.0, ty = sg->v2->y / 65536.0;
                double dx = tx - sx, dy = ty - sy, sl = sqrt(dx * dx + dy * dy), t1, t2;

                if (sl < 0.01)
                    continue;
                if (fabs(dy * (a.x - sx) - dx * (a.y - sy)) / sl > 1.0 ||
                    fabs(dy * (b.x - sx) - dx * (b.y - sy)) / sl > 1.0)
                    continue;   // not on this edge's line
                t1 = ((sx - a.x) * ex + (sy - a.y) * ey) / l2;
                t2 = ((tx - a.x) * ex + (ty - a.y) * ey) / l2;
                if (t1 > t2) { double t = t1; t1 = t2; t2 = t; }
                if (t1 < 0) t1 = 0;
                if (t2 > 1) t2 = 1;
                if ((t2 - t1) * len < 0.5)
                    continue;
                spans[ns].lo = t1;
                spans[ns].hi = t2;
                spans[ns].seg = sub->firstline + k;
                ns++;
            }
            // sort by start (few)
            for (k = 1; k < ns; k++)
            {
                span_t s = spans[k];
                int m = k - 1;
                while (m >= 0 && spans[m].lo > s.lo)
                {
                    spans[m + 1] = spans[m];
                    m--;
                }
                spans[m + 1] = s;
            }

            // cut the edge into pieces: seg stretches and the open gaps between them
            np = 0;
            cur = 0;
            for (k = 0; k < ns; k++)
            {
                double lo = (spans[k].lo > cur) ? spans[k].lo : cur;
                if (spans[k].lo > cur)
                {
                    pieces[np].lo = cur; pieces[np].hi = spans[k].lo; pieces[np].seg = -1; np++;
                }
                if (spans[k].hi > lo)
                {
                    pieces[np].lo = lo; pieces[np].hi = spans[k].hi; pieces[np].seg = spans[k].seg; np++;
                }
                if (spans[k].hi > cur)
                    cur = spans[k].hi;
            }
            if (cur < 1)
            {
                pieces[np].lo = cur; pieces[np].hi = 1; pieces[np].seg = -1; np++;
            }

            for (k = 0; k < np; k++)
            {
                {
                    double plo = pieces[k].lo, phi = pieces[k].hi, mx, my, nx, ny;
                    int seg = pieces[k].seg, to;
                    seg_t *sg = NULL;

                    if ((phi - plo) * len < 8)
                        continue;   // sliver
                    if (seg >= 0)
                    {
                        sg = &segs[seg];
                        if (!sg->backsector || !sg->linedef)
                            continue;   // wall. ML_BLOCKING lines stay: B_Passable checks them live
                    }

                    mx = a.x + ex * (plo + phi) / 2;
                    my = a.y + ey * (plo + phi) / 2;
                    nx = -ey / len * 4;
                    ny = ex / len * 4;
                    // probe both sides of the opening; the neighbour is the side that isn't us
                    to = B_SubsectorNum((fixed_t) ((mx + nx) * 65536), (fixed_t) ((my + ny) * 65536));
                    if (to == i)
                    {
                        nx = -nx;
                        ny = -ny;
                        to = B_SubsectorNum((fixed_t) ((mx + nx) * 65536), (fixed_t) ((my + ny) * 65536));
                    }
                    if (to == i)
                        continue;
                    if (sg ? subsectors[to].sector != sg->backsector : !B_InPoly(to, mx + nx, my + ny, 0.5))
                        continue;   // an open stretch must lead into the neighbour's own area, not the void

                    ed = B_NewEdge(&efrom, &n, i);
                    ed->to = to;
                    ed->seg = seg;
                    ed->ax = (int) floor(mx + 0.5);
                    ed->ay = (int) floor(my + 0.5);
                    ed->x1 = (fixed_t) ((a.x + ex * plo) * 65536);
                    ed->y1 = (fixed_t) ((a.y + ey * plo) * 65536);
                    ed->x2 = (fixed_t) ((a.x + ex * phi) * 65536);
                    ed->y2 = (fixed_t) ((a.y + ey * phi) * 65536);
                }
            }
        }
    }

    for (i = 0; i < numlines; i++)
    {
        line_t *ld = &lines[i];
        mobj_t *m;
        fixed_t x, y;
        int to;

        if (!B_IsTeleport(ld) || !(m = B_TeleportDest(ld)))
            continue;
        B_LineFront(ld, 8 * FRACUNIT, &x, &y);
        from = B_SubsectorNum(x, y);
        to = B_SubsectorNum(m->x, m->y);
        if (to == from)
            continue;
        ed = B_NewEdge(&efrom, &n, from);
        ed->to = to;
        ed->seg = -2 - i;
        ed->ax = ((ld->v1->x >> 1) + (ld->v2->x >> 1)) >> FRACBITS;
        ed->ay = ((ld->v1->y >> 1) + (ld->v2->y >> 1)) >> FRACBITS;
        ed->x1 = ld->v1->x;
        ed->y1 = ld->v1->y;
        ed->x2 = ld->v2->x;
        ed->y2 = ld->v2->y;
    }

    // counting sort by source subsector
    memset(nav_first, 0, (numsubsectors + 1) * sizeof(int));
    for (i = 0; i < n; i++)
        nav_first[efrom[i] + 1]++;
    for (i = 0; i < numsubsectors; i++)
        nav_first[i + 1] += nav_first[i];
    fill = malloc((numsubsectors + 1) * sizeof(int));
    sorted = malloc((n + 1) * sizeof(navedge_t));
    memcpy(fill, nav_first, (numsubsectors + 1) * sizeof(int));
    for (i = 0; i < n; i++)
        sorted[fill[efrom[i]]++] = nav_edges[i];
    if (n)
        memcpy(nav_edges, sorted, n * sizeof(navedge_t));
    free(sorted);
    free(fill);
    free(efrom);

    nav_ready = true;
    sd_botstats[0] = numsubsectors;
    sd_botstats[1] = n;
}

//============================================================================
// passability
//============================================================================

// is this sector a lift that is running (lowered and waiting, or on its way)? It will come back up.
static boolean B_LiftActive(sector_t *sec)
{
    return sec->specialdata && ((thinker_t *) sec->specialdata)->function.acp1 == (actionf_p1) T_PlatRaise;
}

// a door opened by using its own line; with the key it needs
static boolean B_ManualDoor(line_t *ld, player_t *pl)
{
    switch (ld->special)
    {
    case 1: case 31: case 117: case 118:
        return true;
    case 26: case 32:
        return !pl || pl->cards[it_bluecard] || pl->cards[it_blueskull];
    case 27: case 34:
        return !pl || pl->cards[it_yellowcard] || pl->cards[it_yellowskull];
    case 28: case 33:
        return !pl || pl->cards[it_redcard] || pl->cards[it_redskull];
    }
    return false;
}

// a lift lowered by using its own line
static boolean B_UseLift(line_t *ld)
{
    return ld->special == 21 || ld->special == 62 || ld->special == 122 || ld->special == 123;
}

// can a player take this edge right now? *needuse = a door/lift must be used first
static boolean B_Passable(navedge_t *ed, boolean *needuse)
{
    seg_t *sg;
    sector_t *f, *b;
    fixed_t floor, ceil;

    *needuse = false;
    if (ed->seg < 0)
        return true;    // open BSP boundary or teleporter

    sg = &segs[ed->seg];
    if (sg->linedef->flags & ML_BLOCKING)
        return false;
    f = sg->frontsector;
    b = sg->backsector;
    floor = (f->floorheight > b->floorheight) ? f->floorheight : b->floorheight;
    ceil = (f->ceilingheight < b->ceilingheight) ? f->ceilingheight : b->ceilingheight;

    // P_TryMove refuses any opening lower than a player
    if (ceil - floor < mobjinfo[MT_PLAYER].height)
    {
        if (B_ManualDoor(sg->linedef, nav_player))
        {
            *needuse = true;    // closed door: try opening it
            return true;
        }
        return false;
    }

    if (b->floorheight - f->floorheight > 24 * FRACUNIT)
    {
        if (B_LiftActive(f))
            return true;    // standing on a lift that is moving (or waiting to go back up): ride it
        if (!B_UseLift(sg->linedef))
            return false;
        *needuse = true;    // lift: use it to bring it down
        return true;
    }

    return true;
}

// the subsector an edge leaves from (edges are sorted by source)
static int B_EdgeFrom(int e)
{
    int lo = 0, hi = numsubsectors - 1;

    while (lo < hi)
    {
        int mid = (lo + hi + 1) >> 1;
        if (nav_first[mid] <= e)
            lo = mid;
        else
            hi = mid - 1;
    }
    return lo;
}

#define MAXBANS 4

typedef struct
{
    int     edge[MAXBANS];  // edges this bot failed to get through ...
    int     until[MAXBANS]; // ... left out of its routes until then
    int     next;
} navbans_t;

static boolean B_Banned(navbans_t *bans, int e)
{
    int i;

    if (!bans)
        return false;
    for (i = 0; i < MAXBANS; i++)
        if (bans->edge[i] == e && gametic < bans->until[i])
            return true;
    return false;
}

// Breadth-first flood over every subsector reachable from (x,y): nav_parent/nav_pedge give the route back,
// nav_len an estimate of the walking distance (map units) along it. Returns the number reached; nav_queue
// holds them in order of distance in steps.
static int B_Flood(fixed_t x, fixed_t y, navbans_t *bans)
{
    int head, tail, cur, e, nb, from;
    boolean use;

    from = B_SubsectorNum(x, y);
    memset(nav_parent, 0xff, numsubsectors * sizeof(int));
    head = tail = 0;
    nav_queue[tail++] = from;
    nav_parent[from] = from;
    nav_pedge[from] = -1;
    nav_len[from] = 0;
    nav_floodfrom = from;

    while (head < tail)
    {
        int cx, cy;

        cur = nav_queue[head++];
        if (nav_pedge[cur] >= 0)
        {
            cx = nav_edges[nav_pedge[cur]].ax;
            cy = nav_edges[nav_pedge[cur]].ay;
        }
        else
        {
            cx = x >> FRACBITS;
            cy = y >> FRACBITS;
        }
        for (e = nav_first[cur]; e < nav_first[cur + 1]; e++)
        {
            nb = nav_edges[e].to;
            if (nav_parent[nb] != -1)
                continue;
            if (!B_Passable(&nav_edges[e], &use) || B_Banned(bans, e))
                continue;
            nav_parent[nb] = cur;
            nav_pedge[nb] = e;
            nav_len[nb] = nav_len[cur] + (P_AproxDistance((nav_edges[e].ax - cx) << FRACBITS,
                                                          (nav_edges[e].ay - cy) << FRACBITS) >> FRACBITS);
            nav_queue[tail++] = nb;
        }
    }
    return tail;
}

// route from the last flood's start to 'to': up to MAXPATH edge indices, nearest first. Returns length (0 = none).
static int B_ExtractPath(int to, int *path)
{
    int k, len, e, cur;
    int rev[MAXPATH];

    if (to < 0 || nav_parent[to] == -1 || to == nav_floodfrom)
        return 0;

    // walk back from the goal; a ring keeps the MAXPATH steps nearest the bot
    k = 0;
    for (cur = to; cur != nav_floodfrom; cur = nav_parent[cur])
    {
        rev[k % MAXPATH] = nav_pedge[cur];
        k++;
    }

    len = (k < MAXPATH) ? k : MAXPATH;
    for (e = 0; e < len; e++)
        path[e] = rev[(k - 1 - e) % MAXPATH];
    return len;
}

//============================================================================
// bot state
//============================================================================

// what a bot's route leads to
#define ROUTE_NONE   0
#define ROUTE_GOAL   1  // the goal item
#define ROUTE_ENEMY  2  // chasing an enemy
#define ROUTE_WANDER 3  // a random reachable spot
#define ROUTE_SWITCH 4  // an unused one-shot switch it has seen
#define ROUTE_FOLLOW 5  // co-op: the nearest human
#define ROUTE_EXIT   6  // [sharedoom] the level's exit (sd_botexit)

#define MAXBADGOALS  4
#define PULLAHEAD    5  // openings looked ahead for a straight-line shortcut

// buttons while thinking (turned into a ticcmd at the end)
#define BB_ATTACK       1
#define BB_USE          2
#define BB_STRAFELEFT   4
#define BB_STRAFERIGHT  8

typedef struct
{
    mobj_t  *enemy;
    mobj_t  *goal;
    int     stucktics;
    fixed_t lastx, lasty;
    int     strafedir;
    int     strafetics;
    angle_t wanderangle;
    int     reaction;
    int     path[MAXPATH];  // edges to take, nearest first
    int     pathlen, pathpos;
    int     pathfor;        // ROUTE_*: what the path leads to
    int     pullk;          // path index of the opening being steered at (>= pathpos)
    int     offpath;        // tics spent off the route
    fixed_t wx, wy;         // wander destination
    int     replantic;
    int     unsticktics;    // > 0: backing away from an obstacle ...
    angle_t unstickangle;   // ... in this direction
    int     aimerr;         // current aim error (degrees), re-rolled every so often
    int     aimtics;
    int     bursttics;      // > 0 firing, < 0 pausing
    boolean strafing;
    int     stuckcount;     // stuck episodes on the current goal
    mobj_t *badgoal[MAXBADGOALS];   // goals given up on ...
    int     badgoaltic[MAXBADGOALS];// ... until then
    int     badnext;
    int     goaltic;        // when the current goal was chosen
    int     usetic;         // next tic a door/lift on the route may be used again
    int     nogoaltic;      // next tic an empty goal search is repeated
    int     wandertic;      // next tic a new wander destination may be picked
    int     nochasetic;     // no route to the enemy: don't chase it before then
    int     progresstic;    // last time the bot got closer to where it is going
    int     bestremain;     // fewest route steps left so far
    int     progkey;        // opening the distance below is measured to
    fixed_t bestdist;       // nearest it got to that opening
    navbans_t bans;         // openings it could not get through
    int     swline;         // switch it is going to press: line number + 1 (0 = none)
    int     swtic;          // when it picked it
    fixed_t swx, swy;       // where to stand: in front of the switch
    int     swbad[4];       // switches given up on (line + 1) ...
    int     swbadtic[4];    // ... until then
    int     swbadnext;
    int     weapontic;      // next tic a weapon change may be asked for
} bot_t;

static bot_t bots[MAXPLAYERS];
static angle_t b_facing;    // the bot's angle after this tic's turn (it turns through angleturn)
static int inter_start = -1;

// per skill (Easy, Normal, Hard, Nightmare)
#define BANG(d)  ((angle_t)((d) * (ANG45 / 45)))
static const angle_t bot_turn[4]   = { BANG(3), BANG(5), BANG(8), BANG(12) };  // max turn per tic
static const int   bot_aimerr[4]   = { 22, 12, 6, 2 };     // +- degrees of slowly drifting aim error
static const int   bot_reaction[4] = { 27, 16, 9, 4 };     // tics before the first shot at a new target
static const angle_t bot_cone[4]   = { BANG(6), BANG(5), BANG(4), BANG(3) }; // fire when this close
static const int   bot_burston[4]  = { 9, 14, 30, 60 };    // fire burst length (tics) ...
static const int   bot_burstoff[4] = { 24, 14, 6, 0 };     // ... then pause (tics)
static const int   bot_strafe[4]   = { 64, 128, 200, 256 };// chance /256 to strafe while fighting
static const int   bot_range[4]    = { 1024, 1536, 2048, 2048 }; // engagement range (map units)
static const int   bot_damage[4]   = { 40, 70, 100, 100 }; // % of player damage dealt

#define SKILL() (sd_rules.botskill & 3)
#define PLAYERNUM(pl) ((int) ((pl) - players))

int SD_BotDamage(mobj_t *source, int damage)
{
    int pct;

    if (!sd_numbots || !source || !source->player || !sd_isbot[PLAYERNUM(source->player)] || damage >= 1000)
        return damage;  // telefrags still kill
    pct = bot_damage[SKILL()];
    if (pct < 100)
    {
        damage = damage * pct / 100;
        if (damage < 1)
            damage = 1;
    }
    return damage;
}

void SD_BotsForget(mobj_t *mo)
{
    int p, i;

    if (!sd_numbots)
        return;
    for (p = 0; p < MAXPLAYERS; p++)
    {
        bot_t *b = &bots[p];
        if (b->enemy == mo)
            b->enemy = NULL;
        if (b->goal == mo)
        {
            b->goal = NULL;
            b->pathlen = 0;
        }
        for (i = 0; i < MAXBADGOALS; i++)
            if (b->badgoal[i] == mo)
                b->badgoal[i] = NULL;
    }
}

//----------------------------------------------------------------------------
// One-shot switches. Bots press the unused ones they see (no enemy in sight): a switch that opens bars or
// lowers a wall is how the map opens up, and in deathmatch nobody else may ever press it. Left alone: repeatable
// switches (doors and lifts on routes are used by the route code), exits, closers and crushers, locked ones.
#define MAXBOTSWITCHES  64
static int bot_switches[MAXBOTSWITCHES];
static int numbotswitches;

static boolean B_SwitchCandidate(line_t *ld)
{
    switch (ld->special)    // vanilla S1 lines that open, raise or lower things
    {
    case 7: case 9: case 14: case 15: case 18: case 20: case 21: case 23: case 29: case 71:
    case 101: case 102: case 103: case 111: case 112: case 122: case 127: case 131: case 140:
        return true;
    }
    return false;
}

static void B_FindSwitches(void)
{
    int i;

    numbotswitches = 0;
    for (i = 0; i < numlines && numbotswitches < MAXBOTSWITCHES; i++)
        if (B_SwitchCandidate(&lines[i]))
            bot_switches[numbotswitches++] = i;
}

// the line's middle (mx, my) and the spot 32 units in front of it (x, y)
static void B_SwitchSpot(line_t *ld, fixed_t *x, fixed_t *y, fixed_t *mx, fixed_t *my)
{
    fixed_t dx = ld->v2->x - ld->v1->x, dy = ld->v2->y - ld->v1->y;
    fixed_t len = P_AproxDistance(dx, dy);

    *mx = ld->v1->x + dx / 2;
    *my = ld->v1->y + dy / 2;
    if (len < FRACUNIT)
        len = FRACUNIT;
    // the front side is on the right of v1 -> v2
    *x = *mx + FixedMul(FixedDiv(dy, len), 32 * FRACUNIT);
    *y = *my - FixedMul(FixedDiv(dx, len), 32 * FRACUNIT);
}

static boolean B_SwitchBad(bot_t *b, int line1)
{
    int i;

    for (i = 0; i < 4; i++)
        if (b->swbad[i] == line1 && gametic < b->swbadtic[i])
            return true;
    return false;
}

static void B_GiveUpSwitch(bot_t *b)
{
    b->swbad[b->swbadnext] = b->swline;
    b->swbadtic[b->swbadnext] = gametic + 60 * TICRATE;
    b->swbadnext = (b->swbadnext + 1) & 3;
    b->swline = 0;
    b->pathfor = ROUTE_NONE;
}

// nearest unused switch in sight, within 1024 units
static void B_LookForSwitch(int p)
{
    bot_t *b = &bots[p];
    mobj_t *self = players[p].mo;
    mobj_t spot;
    line_t *ld;
    fixed_t x, y, mx, my, d, bestd = 1024 * FRACUNIT;
    int i, best = -1;

    for (i = 0; i < numbotswitches; i++)
    {
        ld = &lines[bot_switches[i]];
        if (!B_SwitchCandidate(ld) || B_SwitchBad(b, bot_switches[i] + 1))
            continue;
        B_SwitchSpot(ld, &x, &y, &mx, &my);
        d = P_AproxDistance(x - self->x, y - self->y);
        if (d >= bestd)
            continue;
        memset(&spot, 0, sizeof(spot));
        spot.x = x;
        spot.y = y;
        spot.subsector = R_PointInSubsector(x, y);
        spot.z = spot.subsector->sector->floorheight;
        spot.height = 56 * FRACUNIT;
        if (!P_CheckSight(self, &spot))
            continue;
        bestd = d;
        best = i;
    }
    if (best < 0)
        return;
    b->swline = bot_switches[best] + 1;
    b->swtic = gametic;
    B_SwitchSpot(&lines[bot_switches[best]], &b->swx, &b->swy, &mx, &my);
}

static void B_FindExits(void);  // [sharedoom] exit seeking (below)

//============================================================================
// setup
//============================================================================

void SD_BotsAssign(int numhumans)
{
    int i, n = sd_rules.bots;

    memset(sd_isbot, 0, sizeof(sd_isbot));
    sd_numbots = 0;
    for (i = numhumans; i < MAXPLAYERS && n > 0; i++, n--)
    {
        playeringame[i] = true;
        sd_isbot[i] = true;
        sd_numbots++;
    }
    // respawning, multiplayer things and the frag tally: a game with bots is
    // a netgame, even on one machine (like -solo-net)
    if (sd_numbots)
        netgame = true;
}

// [sharedoom] online: bots come and go during a level (a human takes a
// bot's slot, a bot takes a leaver's), on every node at the same tic.
static void B_ResetBot(int p)
{
    memset(&bots[p], 0, sizeof(bots[p]));
    bots[p].strafedir = (p & 1) ? 1 : -1;
    bots[p].wanderangle = (angle_t) (p * 0x40000000u);
    bots[p].bestremain = INT_MAX;
    bots[p].bestdist = INT_MAX;
}

void SD_BotSetSlot(int p, boolean bot)
{
    int i;

    if (p < 0 || p >= MAXPLAYERS)
        return;
    sd_isbot[p] = bot;
    B_ResetBot(p);
    sd_numbots = 0;
    for (i = 0; i < MAXPLAYERS; i++)
        sd_numbots += sd_isbot[i];
    if (sd_numbots)
        netgame = true;
}

// Bot state for an online snapshot: mobj pointers travel as thinker indices
// (P_ThinkerToIndex), exactly like the savegame's own target pointers.
uint32_t P_ThinkerToIndex(thinker_t *thinker);
thinker_t *P_IndexToThinker(uint32_t index);

#define B_TOINDEX(mo) ((mobj_t *) (uintptr_t) P_ThinkerToIndex((thinker_t *) (mo)))
#define B_FROMINDEX(mo) ((mobj_t *) P_IndexToThinker((uint32_t) (uintptr_t) (mo)))

int SD_BotsSave(byte *buf, int max)
{
    int n = 0, p, i;
    bot_t b;

    if (max < (int) (3 * sizeof(int) + MAXPLAYERS * sizeof(bot_t)))
        return 0;
    memcpy(buf + n, &bot_rng, sizeof(int)); n += sizeof(int);
    memcpy(buf + n, &inter_start, sizeof(int)); n += sizeof(int);
    memcpy(buf + n, &nav_plannedtic, sizeof(int)); n += sizeof(int);
    for (p = 0; p < MAXPLAYERS; p++)
    {
        b = bots[p];
        b.enemy = B_TOINDEX(b.enemy);
        b.goal = B_TOINDEX(b.goal);
        for (i = 0; i < MAXBADGOALS; i++)
            b.badgoal[i] = B_TOINDEX(b.badgoal[i]);
        memcpy(buf + n, &b, sizeof(b));
        n += sizeof(b);
    }
    return n;
}

int SD_BotsLoad(const byte *buf, int len)
{
    int n = 0, p, i;

    if (len < (int) (3 * sizeof(int) + MAXPLAYERS * sizeof(bot_t)))
        return 0;
    memcpy(&bot_rng, buf + n, sizeof(int)); n += sizeof(int);
    memcpy(&inter_start, buf + n, sizeof(int)); n += sizeof(int);
    memcpy(&nav_plannedtic, buf + n, sizeof(int)); n += sizeof(int);
    for (p = 0; p < MAXPLAYERS; p++)
    {
        bot_t *b = &bots[p];
        memcpy(b, buf + n, sizeof(*b));
        n += sizeof(*b);
        b->enemy = B_FROMINDEX(b->enemy);
        b->goal = B_FROMINDEX(b->goal);
        for (i = 0; i < MAXBADGOALS; i++)
            b->badgoal[i] = B_FROMINDEX(b->badgoal[i]);
    }
    return n;
}

void SD_BotsInit(void)
{
    int p;

    memset(bots, 0, sizeof(bots));
    if (!sd_numbots && !sd_online)  // [sharedoom] online, bots may join later
    {
        nav_ready = false;
        return;
    }
    bot_rng = 0x9e3779b9u ^ (unsigned) (gameepisode * 977 + gamemap * 131071 + gameskill * 7);
    for (p = 0; p < MAXPLAYERS; p++)
    {
        bots[p].strafedir = (p & 1) ? 1 : -1;
        bots[p].wanderangle = (angle_t) B_Random() << 24;
        bots[p].bestremain = INT_MAX;
        bots[p].bestdist = INT_MAX;
    }

    nav_plannedtic = -1;
    B_BuildNav();
    B_FindSwitches();
    B_FindExits();  // [sharedoom] exit seeking (sd_botexit only)
}

//============================================================================
// routes
//============================================================================

// new destination: the progress watchdog starts over
static void B_ResetProgress(bot_t *b)
{
    b->progresstic = gametic;
    b->bestremain = INT_MAX;
    b->bestdist = INT_MAX;
    b->progkey = -1;
}

// Has the bot got any closer? 'remain' = route steps left, 'key' identifies the point it steers at and
// 'dist' its distance to it. Sliding along a wall moves the bot without bringing it closer, so the plain
// "did it move" test never notices; this one does.
static void B_Progress(bot_t *b, int remain, int key, fixed_t dist)
{
    if (remain < b->bestremain || (key == b->progkey && dist < b->bestdist - 16 * FRACUNIT))
    {
        b->bestremain = remain;
        b->progkey = key;
        b->bestdist = dist;
        b->progresstic = gametic;
    }
    else if (key != b->progkey)
    {
        b->progkey = key;
        b->bestdist = dist;
    }
}

// take the route to subsector 'to' from the last flood
static void B_SetPath(bot_t *b, int to, int kind)
{
    b->pathlen = B_ExtractPath(to, b->path);
    b->pathpos = 0;
    b->pullk = 0;
    b->offpath = 0;
    if (kind != b->pathfor)
        B_ResetProgress(b);
    b->pathfor = kind;
    b->replantic = gametic + 60;
}

static int B_FloodFor(int p)
{
    nav_player = &players[p];
    return B_Flood(players[p].mo->x, players[p].mo->y, &bots[p].bans);
}

// Plan a route to (x,y); at most one bot plans per tic to spread the cost. Returns false if it didn't plan
// this tic, or if (x,y) can't be reached from here.
static boolean B_Plan(int p, fixed_t x, fixed_t y, int kind)
{
    bot_t *b = &bots[p];
    int to;

    if (!nav_ready || nav_plannedtic == gametic)
        return false;
    nav_plannedtic = gametic;

    B_FloodFor(p);
    to = B_SubsectorNum(x, y);
    B_SetPath(b, to, kind);
    return nav_parent[to] != -1;
}

// nothing to do: head for a random spot the bot can actually get to, preferably a far one
static void B_Wander(int p)
{
    bot_t *b = &bots[p];
    int n, ss;

    if (!nav_ready || nav_plannedtic == gametic)
        return;
    nav_plannedtic = gametic;

    n = B_FloodFor(p);
    if (n < 2)
    {
        b->pathlen = 0;
        b->pathfor = ROUTE_WANDER;
        b->replantic = gametic + TICRATE;
        return;
    }
    ss = nav_queue[n / 2 + ((B_Random() * (n - n / 2)) >> 8)];
    b->wx = nav_edges[nav_pedge[ss]].ax << FRACBITS;
    b->wy = nav_edges[nav_pedge[ss]].ay << FRACBITS;
    b->pathfor = ROUTE_NONE;    // new destination
    B_SetPath(b, ss, ROUTE_WANDER);
}

//----------------------------------------------------------------------------
// [sharedoom] Exit seeking (the screensaver's single player, sd_botexit). With nothing to fight and no item
// nearby worth having (or after 45 s, unless under-armed), a bot heads for the nearest exit it can reach:
// across a walk-over exit line, or up to an exit switch to press. Keys count as items, so locked routes
// open up. With no exit in reach it wanders and looks again later.
#define MAXBOTEXITS 16
boolean sd_botexit;
int     sd_botexitstat[2];
static int bot_exits[MAXBOTEXITS];
static int numbotexits;
static struct { int line; fixed_t x, y; int notic; } bot_exit[MAXPLAYERS];  // line + 1, where to go, not before

static boolean B_ExitSwitch(line_t *ld)
{
    return ld->special == 11 || ld->special == 51;
}

static boolean B_ExitLine(line_t *ld)
{
    return B_ExitSwitch(ld) || ld->special == 52 || ld->special == 124;
}

static void B_FindExits(void)
{
    int i;

    numbotexits = 0;
    memset(bot_exit, 0, sizeof(bot_exit));
    for (i = 0; sd_botexit && i < numlines && numbotexits < MAXBOTEXITS; i++)
        if (B_ExitLine(&lines[i]))
            bot_exits[numbotexits++] = i;
    sd_botexitstat[0] = numbotexits;
    sd_botexitstat[1] = 0;
}

// a key's worth (-1: not a key)
static int B_KeyValue(player_t *pl, mobj_t *mo)
{
    int card;

    switch (mo->type)
    {
    case MT_MISC4: card = it_bluecard; break;
    case MT_MISC5: card = it_redcard; break;
    case MT_MISC6: card = it_yellowcard; break;
    case MT_MISC7: card = it_yellowskull; break;
    case MT_MISC8: card = it_redskull; break;
    case MT_MISC9: card = it_blueskull; break;
    default: return -1;
    }
    return pl->cards[card] ? 0 : 110;
}

static boolean B_UnderArmed(player_t *pl);

static boolean B_ExitWanted(int p)
{
    if (!sd_botexit || deathmatch || !numbotexits || gametic < bot_exit[p].notic)
        return false;
    return !bots[p].goal || (leveltime > 45 * TICRATE && !B_UnderArmed(&players[p]));
}

// route to the nearest exit the bot can reach; false if none (or it already planned this tic)
static boolean B_PlanExit(int p)
{
    mobj_t *self = players[p].mo;
    int i, ss, best = -1, bestss = -1, bestlen = INT_MAX;
    fixed_t x, y, mx, my, bx = 0, by = 0;

    if (!nav_ready || nav_plannedtic == gametic)
        return false;
    nav_plannedtic = gametic;
    B_FloodFor(p);
    for (i = 0; i < numbotexits; i++)
    {
        line_t *ld = &lines[bot_exits[i]];
        if (!B_ExitLine(ld))
            continue;
        B_SwitchSpot(ld, &x, &y, &mx, &my);         // in front of a switch
        if (!B_ExitSwitch(ld) && P_PointOnLineSide(self->x, self->y, ld) == 0)
        {
            x = mx + (mx - x);                      // a walk-over line: its far side
            y = my + (my - y);
        }
        ss = B_SubsectorNum(x, y);
        if (nav_parent[ss] == -1 || nav_len[ss] >= bestlen)
            continue;
        bestlen = nav_len[ss];
        best = i;
        bestss = ss;
        bx = x;
        by = y;
    }
    if (best < 0)
        return false;
    bot_exit[p].line = bot_exits[best] + 1;
    bot_exit[p].x = bx;
    bot_exit[p].y = by;
    B_SetPath(&bots[p], bestss, ROUTE_EXIT);
    return true;
}

//----------------------------------------------------------------------------
// straight-line walk test: can the bot walk from where it stands to (x2,y2) without hitting a wall, a step it
// can't climb or an opening too low for it? Checked along its centre line and both sides of its body.
// (Its own line trace over the blockmap: P_PathTraverse would emulate vanilla's intercepts overflow.)
//----------------------------------------------------------------------------

#define MAXWALKLINES 128

static double bw_x1, bw_y1, bw_dx, bw_dy;
static struct { double frac; line_t *line; } bw_hits[MAXWALKLINES];
static int bw_num;

static boolean BW_AddLine(line_t *ld)
{
    double ax = ld->v1->x / 65536.0, ay = ld->v1->y / 65536.0;
    double ex = ld->v2->x / 65536.0 - ax, ey = ld->v2->y / 65536.0 - ay;
    double sa = bw_dx * (ay - bw_y1) - bw_dy * (ax - bw_x1);
    double sb = bw_dx * (ay + ey - bw_y1) - bw_dy * (ax + ex - bw_x1);
    double t1 = ex * (bw_y1 - ay) - ey * (bw_x1 - ax);
    double t2 = ex * (bw_y1 + bw_dy - ay) - ey * (bw_x1 + bw_dx - ax);
    double den;

    if ((sa >= 0) == (sb >= 0) || (t1 >= 0) == (t2 >= 0))
        return true;    // not crossed
    den = bw_dx * ey - bw_dy * ex;
    if (den == 0)
        return true;
    if (bw_num >= MAXWALKLINES)
        return false;
    bw_hits[bw_num].frac = ((ax - bw_x1) * ey - (ay - bw_y1) * ex) / den;
    bw_hits[bw_num].line = ld;
    bw_num++;
    return true;
}

static boolean B_WalkLine(fixed_t floorz, fixed_t x1, fixed_t y1, fixed_t x2, fixed_t y2)
{
    int bx, by, xl, xh, yl, yh, i, j;
    fixed_t fl = floorz;

    bw_x1 = x1 / 65536.0;
    bw_y1 = y1 / 65536.0;
    bw_dx = (x2 - x1) / 65536.0;
    bw_dy = (y2 - y1) / 65536.0;
    bw_num = 0;

    xl = (((x1 < x2) ? x1 : x2) - bmaporgx) >> MAPBLOCKSHIFT;
    xh = (((x1 > x2) ? x1 : x2) - bmaporgx) >> MAPBLOCKSHIFT;
    yl = (((y1 < y2) ? y1 : y2) - bmaporgy) >> MAPBLOCKSHIFT;
    yh = (((y1 > y2) ? y1 : y2) - bmaporgy) >> MAPBLOCKSHIFT;
    if (xl < 0) xl = 0;
    if (yl < 0) yl = 0;
    if (xh >= bmapwidth) xh = bmapwidth - 1;
    if (yh >= bmapheight) yh = bmapheight - 1;

    validcount++;
    for (bx = xl; bx <= xh; bx++)
        for (by = yl; by <= yh; by++)
            if (!P_BlockLinesIterator(bx, by, BW_AddLine))
                return false;   // too many lines: say no

    // nearest first
    for (i = 1; i < bw_num; i++)
    {
        double f = bw_hits[i].frac;
        line_t *l = bw_hits[i].line;
        for (j = i - 1; j >= 0 && bw_hits[j].frac > f; j--)
            bw_hits[j + 1] = bw_hits[j];
        bw_hits[j + 1].frac = f;
        bw_hits[j + 1].line = l;
    }

    for (i = 0; i < bw_num; i++)
    {
        line_t *li = bw_hits[i].line;
        sector_t *front, *back, *far;
        fixed_t top, bottom;

        if (!li->backsector || (li->flags & ML_BLOCKING) || B_IsTeleport(li))
            return false;   // wall; and never cut across a teleporter by accident
        front = li->frontsector;
        back = li->backsector;
        far = P_PointOnLineSide(x1, y1, li) ? front : back;
        top = (front->ceilingheight < back->ceilingheight) ? front->ceilingheight : back->ceilingheight;
        bottom = (front->floorheight > back->floorheight) ? front->floorheight : back->floorheight;
        if (top - bottom < mobjinfo[MT_PLAYER].height)
            return false;
        if (far->floorheight - fl > 24 * FRACUNIT)
            return false;
        fl = far->floorheight;
    }
    return true;
}

static boolean B_Walkable(mobj_t *self, fixed_t x2, fixed_t y2)
{
    angle_t an;
    fixed_t ox, oy;
    int i;

    if (P_AproxDistance(x2 - self->x, y2 - self->y) > 1024 * FRACUNIT)
        return false;   // keep the trace short

    an = (R_PointToAngle2(self->x, self->y, x2, y2) + ANG90) >> ANGLETOFINESHIFT;
    ox = FixedMul(18 * FRACUNIT, finecosine[an]);
    oy = FixedMul(18 * FRACUNIT, finesine[an]);
    for (i = -1; i <= 1; i++)
    {
        if (!B_WalkLine(self->floorz, self->x + i * ox, self->y + i * oy, x2 + i * ox, y2 + i * oy))
            return false;
    }
    return true;
}

// an opening the bot can steer past without doing anything there (no door to open, no lift, no teleporter)
static boolean B_PlainEdge(navedge_t *ed)
{
    boolean use;
    seg_t *sg;

    if (ed->seg < -1)
        return false;
    if (!B_Passable(ed, &use) || use)
        return false;
    if (ed->seg >= 0)
    {
        sg = &segs[ed->seg];
        if (sg->backsector->floorheight - sg->frontsector->floorheight > 24 * FRACUNIT)
            return false;   // lift ride
    }
    return true;
}

// Where to steer to get through the opening of edge e: the nearest point of the opening, kept clear of its ends
// by more than the player's radius, and a little way past it. The middle of the opening, approached at an angle,
// drags the bot's body over the corner at the near end (a rock, a pillar, a door frame), where it catches.
static void B_EdgeAim(mobj_t *self, int e, fixed_t *tx, fixed_t *ty)
{
    navedge_t *ed = &nav_edges[e];
    int dx, dy, bx, by, len, side;
    long long l2, t;
    fixed_t px, py, nx, ny;
    const int margin = (mobjinfo[MT_PLAYER].radius >> FRACBITS) + 10;

    if (ed->seg < -1)
    {
        // teleporter line: through its middle
        fixed_t ax = ed->ax << FRACBITS, ay = ed->ay << FRACBITS;
        angle_t an = R_PointToAngle2(self->x, self->y, ax, ay);
        *tx = ax + FixedMul(24 * FRACUNIT, finecosine[an >> ANGLETOFINESHIFT]);
        *ty = ay + FixedMul(24 * FRACUNIT, finesine[an >> ANGLETOFINESHIFT]);
        return;
    }

    dx = (ed->x2 - ed->x1) >> FRACBITS;
    dy = (ed->y2 - ed->y1) >> FRACBITS;
    bx = (self->x - ed->x1) >> FRACBITS;
    by = (self->y - ed->y1) >> FRACBITS;
    len = P_AproxDistance(dx << FRACBITS, dy << FRACBITS) >> FRACBITS;
    l2 = (long long) dx * dx + (long long) dy * dy;

    if (len <= 2 * margin || l2 == 0)
        t = 0x8000;     // narrow: the middle
    else
    {
        t = (((long long) bx * dx + (long long) by * dy) << 16) / l2;
        if (t < ((long long) margin << 16) / len)
            t = ((long long) margin << 16) / len;
        if (t > 0x10000 - ((long long) margin << 16) / len)
            t = 0x10000 - ((long long) margin << 16) / len;
    }
    px = ed->x1 + (fixed_t) (((long long) (ed->x2 - ed->x1) * t) >> 16);
    py = ed->y1 + (fixed_t) (((long long) (ed->y2 - ed->y1) * t) >> 16);

    // step past the opening, away from the side the bot is on
    side = (int) (((long long) dx * by - (long long) dy * bx) > 0);    // bot left of x1 -> x2
    if (len > 0)
    {
        nx = (fixed_t) ((((long long) -dy) << 16) * 32 / len);     // left normal, 32 units
        ny = (fixed_t) ((((long long) dx) << 16) * 32 / len);
        if (side)
        {
            nx = -nx;
            ny = -ny;
        }
        px += nx;
        py += ny;
    }
    *tx = px;
    *ty = py;
}

// next point to steer to along the planned route; false if there is none
static boolean B_FollowPath(int p, fixed_t *tx, fixed_t *ty, boolean *use, boolean *wait)
{
    bot_t *b = &bots[p];
    mobj_t *self = players[p].mo;
    navedge_t *ed;
    int here, k, last, lim;

    *use = *wait = false;
    if (b->pathpos >= b->pathlen)
        return false;

    nav_player = &players[p];
    here = B_SubsectorNum(self->x, self->y);

    // advance past edges we have already taken. Look a few steps ahead: cutting corners, and subsectors too
    // thin for the bot's centre to ever stand in (a strip along a wall), skip steps of the route.
    last = -1;
    for (k = b->pathpos; k < b->pathlen && k < b->pathpos + 8; k++)
        if (nav_edges[b->path[k]].to == here)
            last = k;
    if (last >= 0)
    {
        b->pathpos = last + 1;
        b->offpath = 0;
    }
    else if (B_EdgeFrom(b->path[b->pathpos]) != here)
    {
        // pushed off the route (or cut across a subsector that isn't on it): replan soon
        if (++b->offpath > TICRATE)
        {
            b->offpath = 0;
            b->replantic = gametic;
        }
    }
    else
        b->offpath = 0;

    if (b->pathpos >= b->pathlen)
        return false;

    ed = &nav_edges[b->path[b->pathpos]];
    if (ed->seg >= 0)
    {
        // riding a lift up to the next step: stay on it until it gets there
        seg_t *sg = &segs[ed->seg];
        if (B_LiftActive(sg->frontsector) && self->subsector->sector == sg->frontsector &&
            sg->backsector->floorheight - sg->frontsector->floorheight > 24 * FRACUNIT)
            *wait = true;
    }
    B_Passable(ed, use);
    if (!*use && b->pathpos + 1 < b->pathlen)
    {
        // a door just past a BSP split: the bot is up against it while still crossing the split
        navedge_t *next = &nav_edges[b->path[b->pathpos + 1]];
        boolean nextuse;
        B_Passable(next, &nextuse);
        if (nextuse && P_AproxDistance((next->ax << FRACBITS) - self->x, (next->ay << FRACBITS) - self->y) < 64 * FRACUNIT)
            *use = true;
    }

    // String pulling, every few tics: steer straight at the farthest opening a little way along the route that
    // can be walked to in a straight line. Steering at each opening's midpoint in turn zig-zags across big
    // rooms and drags the bot along walls and into corners next to the openings. Never past an opening where
    // something has to be done (door, lift, teleporter).
    if (*use || *wait)
        b->pullk = b->pathpos;
    else if (((gametic + p) & 3) == 0 || b->pullk < b->pathpos)
    {
        lim = b->pathpos;
        while (lim + 1 < b->pathlen && lim + 1 <= b->pathpos + PULLAHEAD && B_PlainEdge(&nav_edges[b->path[lim]]))
            lim++;
        b->pullk = b->pathpos;
        for (k = lim; k > b->pathpos; k--)
        {
            navedge_t *pe = &nav_edges[b->path[k]];
            if (B_Walkable(self, pe->ax << FRACBITS, pe->ay << FRACBITS))
            {
                b->pullk = k;
                break;
            }
        }
    }

    if (b->pullk > b->pathpos)
    {
        ed = &nav_edges[b->path[b->pullk]];
        *tx = ed->ax << FRACBITS;
        *ty = ed->ay << FRACBITS;
    }
    else
        B_EdgeAim(self, b->path[b->pathpos], tx, ty);
    return true;
}

// progress bookkeeping for the point the route is steering at
static void B_RouteProgress(bot_t *b, boolean onpath, fixed_t dist)
{
    if (onpath)
    {
        int k = (b->pullk > b->pathpos) ? b->pullk : b->pathpos;
        B_Progress(b, b->pathlen - k, b->path[k], dist);
    }
    else
        B_Progress(b, 0, -2, dist);
}

//============================================================================
// enemies, items, weapons
//============================================================================

static boolean B_IsEnemy(int p, mobj_t *mo)
{
    if (mo == players[p].mo || mo->health <= 0 || !(mo->flags & MF_SHOOTABLE))
        return false;
    if (mo->player)
        return deathmatch != 0 && !SD_Teammates(p, mo->player - players);  // [sharedoom] team games
    return (mo->flags & MF_COUNTKILL) != 0;
}

static mobj_t *B_FindEnemy(int p)
{
    mobj_t *self = players[p].mo;
    mobj_t *mo, *best = NULL;
    fixed_t d, bestd = bot_range[SKILL()] * FRACUNIT;
    int i;

    // players first (cheap)
    for (i = 0; i < MAXPLAYERS; i++)
    {
        if (!playeringame[i] || i == p || !players[i].mo)
            continue;
        mo = players[i].mo;
        if (!B_IsEnemy(p, mo))
            continue;
        d = P_AproxDistance(mo->x - self->x, mo->y - self->y);
        // [sharedoom] CTF: whoever carries our flag comes first, at any range
        if (SD_CTFCarrying(i) == 1 + SD_Team(p))
            d = MIN(d / 4, bot_range[SKILL()] * FRACUNIT - 1);
        if (d < bestd && P_CheckSight(self, mo))
        {
            bestd = d;
            best = mo;
        }
    }

    if (best || deathmatch)
        return best;

    FOR_MOBJS(mo)
    {
        if (!(mo->flags & MF_COUNTKILL) || !B_IsEnemy(p, mo))
            continue;
        d = P_AproxDistance(mo->x - self->x, mo->y - self->y);
        if (d < bestd && P_CheckSight(self, mo))
        {
            bestd = d;
            best = mo;
        }
    }
    return best;
}

static int B_KeyValue(player_t *pl, mobj_t *mo);   // [sharedoom] exit seeking: keys (below)

static int B_ItemValue(player_t *pl, mobj_t *mo)
{
    if (sd_botexit && !deathmatch && B_KeyValue(pl, mo) >= 0)
        return B_KeyValue(pl, mo);
    switch (mo->type)
    {
    case MT_SHOTGUN:        return pl->weaponowned[wp_shotgun] ? 0 : 60;
    case MT_SUPERSHOTGUN:   return pl->weaponowned[wp_supershotgun] ? 0 : 80;
    case MT_CHAINGUN:       return pl->weaponowned[wp_chaingun] ? 0 : 70;
    case MT_MISC27:         return pl->weaponowned[wp_missile] ? 0 : 85;     // rocket launcher
    case MT_MISC28:         return pl->weaponowned[wp_plasma] ? 0 : 90;      // plasma rifle
    case MT_MISC25:         return pl->weaponowned[wp_bfg] ? 0 : 95;         // BFG 9000
    case MT_MISC26:         return pl->weaponowned[wp_chainsaw] ? 0 : 20;    // chainsaw
    case MT_MISC11:         return (pl->health < 100) ? 120 - pl->health : 0;  // medikit
    case MT_MISC10:         return (pl->health < 100) ? 100 - pl->health : 0;  // stimpack
    case MT_MISC12:         // soulsphere
    case MT_MEGA:           return 100;
    case MT_MISC0:          return (pl->armorpoints < 100) ? 50 : 0;         // green armor
    case MT_MISC1:          return (pl->armorpoints < 200) ? 70 : 0;         // blue armor
    case MT_MISC13:         // berserk
    case MT_INV:
    case MT_INS:            return 60;
    case MT_MISC14:         return 10;                                       // radiation suit
    // full ammo can't be picked up: the item would stay put and the bot would circle it
    case MT_CLIP:
    case MT_MISC17:         return (pl->ammo[am_clip] < pl->maxammo[am_clip]) ? 15 : 0;
    case MT_MISC22:
    case MT_MISC23:         return (pl->ammo[am_shell] < pl->maxammo[am_shell]) ? 15 : 0;
    case MT_MISC18:
    case MT_MISC19:         return (pl->ammo[am_misl] < pl->maxammo[am_misl]) ? 15 : 0;
    case MT_MISC20:
    case MT_MISC21:         return (pl->ammo[am_cell] < pl->maxammo[am_cell]) ? 15 : 0;
    case MT_MISC24:         return 15;                                       // backpack
    case MT_MISC2:          // health bonus
    case MT_MISC3:          return 8;                                        // armor bonus
    default:
        break;
    }
    return SD_CTFFlagValue(pl - players, mo);   // [sharedoom] CTF: take, return, capture, defend
}

// only fist / pistol / chainsaw: weapons are worth fighting your way to
static boolean B_UnderArmed(player_t *pl)
{
    return !(pl->weaponowned[wp_shotgun] || pl->weaponowned[wp_supershotgun] || pl->weaponowned[wp_chaingun] ||
             pl->weaponowned[wp_missile] || pl->weaponowned[wp_plasma] || pl->weaponowned[wp_bfg]);
}

static boolean B_IsWeaponType(int type)
{
    return type == MT_SHOTGUN || type == MT_SUPERSHOTGUN || type == MT_CHAINGUN ||
           type == MT_MISC27 || type == MT_MISC28 || type == MT_MISC25;
}

static boolean B_HasAmmo(player_t *pl, weapontype_t w)
{
    ammotype_t a = weaponinfo[w].ammo;
    int need = 1;

    if (!pl->weaponowned[w])
        return false;
    if (a == am_noammo)
        return true;
    if (w == wp_bfg)
        need = deh_bfg_cells_per_shot;
    else if (w == wp_supershotgun)
        need = 2;
    return pl->ammo[a] >= need;
}

// how well a weapon suits a fight at this distance (map units); 0 = don't use it
static int B_WeaponScore(player_t *pl, weapontype_t w, int dist)
{
    if (!B_HasAmmo(pl, w))
        return 0;
    if (!SD_CellWeapons() && (w == wp_plasma || w == wp_bfg))
        return 0;
    switch (w)
    {
    case wp_fist:           return (pl->powers[pw_strength] && dist < 96) ? 60 : 1;
    case wp_chainsaw:       return (dist < 96) ? 50 : 3;
    case wp_pistol:         return 10;
    case wp_shotgun:
        // the shotgun slot gives the super shotgun while it can fire
        if (pl->weaponowned[wp_supershotgun] && pl->readyweapon != wp_supershotgun)
            return 0;
        return (dist < 600) ? 40 : 20;
    case wp_supershotgun:   return (dist < 300) ? 70 : (dist < 600) ? 35 : 8;
    case wp_chaingun:       return (dist < 300) ? 45 : 55;
    case wp_missile:        return (dist < 200) ? 0 : 75;   // its own blast at close range
    case wp_plasma:         return 65;
    case wp_bfg:            return (dist < 200) ? 0 : 90;
    default:
        break;
    }
    return 0;
}

// the weapon slot to press for a better weapon, or -1
static int B_ChooseWeapon(int p, int dist)
{
    player_t *pl = &players[p];
    bot_t *b = &bots[p];
    int w, best = -1, bestscore, cur;

    if (gametic < b->weapontic || pl->pendingweapon != wp_nochange)
        return -1;
    cur = B_WeaponScore(pl, pl->readyweapon, dist);
    bestscore = cur + 5;
    for (w = 0; w < NUMWEAPONS; w++)
    {
        int s = B_WeaponScore(pl, w, dist);
        if (w != (int) pl->readyweapon && s > bestscore)
        {
            bestscore = s;
            best = w;
        }
    }
    if (best < 0)
        return -1;
    b->weapontic = gametic + TICRATE;
    if (best == wp_supershotgun)
        return wp_shotgun;  // the shotgun slot selects it
    if (best == wp_fist && pl->weaponowned[wp_chainsaw])
        return -1;          // the fist slot would give the chainsaw
    return best;
}

static boolean B_BadGoal(bot_t *b, mobj_t *mo)
{
    int i;

    for (i = 0; i < MAXBADGOALS; i++)
        if (b->badgoal[i] == mo && gametic < b->badgoaltic[i])
            return true;
    return false;
}

// give up on the current goal for a while
static void B_DropGoal(bot_t *b, int tics)
{
    if (b->goal)
    {
        b->badgoal[b->badnext] = b->goal;
        b->badgoaltic[b->badnext] = gametic + tics;
        b->badnext = (b->badnext + 1) % MAXBADGOALS;
    }
    b->goal = NULL;
    b->pathlen = 0;
}

// Pick the most worthwhile item. With the route graph, only items the bot can actually walk to count, and the
// distance is the walking distance: an item behind a wall or up on a ledge with no way up is close in a straight
// line but out of reach, and heading for it only ever rams the wall.
static mobj_t *B_FindGoal(int p)
{
    player_t *pl = &players[p];
    mobj_t *self = pl->mo;
    bot_t *b = &bots[p];
    mobj_t *mo, *best = NULL;
    int v, score, bestscore = 0;
    fixed_t d;

    if (nav_ready)
    {
        B_FloodFor(p);
        nav_plannedtic = gametic;
    }

    FOR_MOBJS(mo)
    {
        if (!(mo->flags & MF_SPECIAL))
            continue;
        v = B_ItemValue(pl, mo);
        if (v <= 0)
            continue;
        if (B_UnderArmed(pl))
            v = B_IsWeaponType(mo->type) ? v * 4 : v / 2;   // weapons first when under-armed
        if (nav_ready)
        {
            int ss = mo->subsector - subsectors;
            int e = nav_pedge[ss];
            if (nav_parent[ss] == -1)
                continue;   // no way there
            // walking distance to the subsector, then on to the item
            d = nav_len[ss] + (P_AproxDistance(mo->x - ((e >= 0) ? nav_edges[e].ax << FRACBITS : self->x),
                                               mo->y - ((e >= 0) ? nav_edges[e].ay << FRACBITS : self->y)) >> FRACBITS);
            if (d > 4096 && !SD_CTFIsFlag(mo))
                continue;   // (a flag is worth crossing the map for)
        }
        else
        {
            d = P_AproxDistance(mo->x - self->x, mo->y - self->y) >> FRACBITS;
            if ((d > 3072 || !P_CheckSight(self, mo)) && !SD_CTFIsFlag(mo))
                continue;   // without a route graph only chase what we can see
        }
        if (B_BadGoal(b, mo))
            continue;   // recently failed to reach it
        score = (v * 1024) / (d + 64);
        if (mo == b->goal)
            score += score / 2; // stick with the current goal: picking by distance otherwise flips between
                                // two items as the route winds, and neither is reached
        if (score > bestscore)
        {
            bestscore = score;
            best = mo;
        }
    }
    return best;
}

// co-op: the nearest living human
static mobj_t *B_NearestHuman(int p, fixed_t *dist)
{
    mobj_t *self = players[p].mo, *best = NULL;
    fixed_t d;
    int i;

    *dist = INT_MAX;
    for (i = 0; i < MAXPLAYERS; i++)
    {
        mobj_t *mo = players[i].mo;
        if (!playeringame[i] || sd_isbot[i] || !mo || mo->health <= 0)
            continue;
        d = P_AproxDistance(mo->x - self->x, mo->y - self->y);
        if (d < *dist)
        {
            *dist = d;
            best = mo;
        }
    }
    return best;
}

//============================================================================
// moving
//============================================================================

static void B_TurnTo(angle_t want, int maxturn)
{
    int delta = (int) (want - b_facing);

    if (delta > maxturn)
        delta = maxturn;
    else if (delta < -maxturn)
        delta = -maxturn;

    b_facing += delta;
}

// Use only acts on a fresh press, so holding it works once; but using a door again while it opens sends it
// back down. Tap it, then leave it alone long enough for a door to open or a lift to come down.
static boolean B_RouteUse(bot_t *b)
{
    if (gametic < b->usetic)
        return false;
    b->usetic = gametic + 2 * TICRATE;
    return true;
}

// would a step in this direction drop us off a ledge (into a pit, off a lift)?
static boolean B_DropAhead(mobj_t *self, angle_t an)
{
    fixed_t x = self->x + FixedMul(48 * FRACUNIT, finecosine[an >> ANGLETOFINESHIFT]);
    fixed_t y = self->y + FixedMul(48 * FRACUNIT, finesine[an >> ANGLETOFINESHIFT]);
    return R_PointInSubsector(x, y)->sector->floorheight < self->floorz - 24 * FRACUNIT;
}

// forward (-80..80) and strafe buttons that move the bot toward world angle 'movean', whichever way it faces
static int B_MoveToward(angle_t movean, int *buttons)
{
    angle_t rel = (movean - b_facing) >> ANGLETOFINESHIFT;
    int forward = 0;

    if (finecosine[rel] > FRACUNIT / 3)
        forward = 80;
    else if (finecosine[rel] < -FRACUNIT / 3)
        forward = -80;
    if (finesine[rel] > FRACUNIT / 3)
        *buttons |= BB_STRAFELEFT;
    else if (finesine[rel] < -FRACUNIT / 3)
        *buttons |= BB_STRAFERIGHT;
    return forward;
}

// a way to back off from whatever the bot is stuck on: sideways, back, or diagonally, whichever is open
static angle_t B_FreeAngle(mobj_t *self)
{
    static const angle_t tries[4] = { ANG90, ANG90 + ANG45, ANG180, ANG45 };
    int i, side, flip = B_Random() & 1;
    angle_t an;

    for (i = 0; i < 4; i++)
    {
        for (side = 0; side < 2; side++)
        {
            an = b_facing + (((side ^ flip) != 0) ? -tries[i] : tries[i]);
            if (B_Walkable(self, self->x + FixedMul(64 * FRACUNIT, finecosine[an >> ANGLETOFINESHIFT]),
                           self->y + FixedMul(64 * FRACUNIT, finesine[an >> ANGLETOFINESHIFT])))
                return an;
        }
    }
    return b_facing + ANG180 + ((angle_t) (B_Random() - 128) << 22);
}

// Stuck: back off in an open direction, then replan. 'ban' (no progress for seconds, e.g. sliding along a wall
// or pushing into a corner next to an opening) also leaves the opening it was trying to get through out of its
// routes for a while: the route graph only knows sector heights, not how wide a gap is or what stands in it.
static void B_Unstick(int p, boolean ban)
{
    bot_t *b = &bots[p];
    mobj_t *self = players[p].mo;

    if (ban && b->pathpos < b->pathlen)
    {
        b->bans.edge[b->bans.next] = b->path[b->pathpos];
        b->bans.until[b->bans.next] = gametic + 15 * TICRATE;
        b->bans.next = (b->bans.next + 1) % MAXBANS;
    }
    b->stucktics = 0;
    b->unsticktics = 12 + (B_Random() & 15);
    b->unstickangle = B_FreeAngle(self);
    b->pathlen = 0;
    b->pathpos = 0;
    b->replantic = gametic; // replan from wherever we end up
    B_ResetProgress(b);

    if (++b->stuckcount >= 3)
    {
        b->stuckcount = 0;
        B_DropGoal(b, 10 * TICRATE);
        b->wanderangle = b_facing + ANG90 + ((angle_t) (B_Random() & 127) << 24);
        if (b->pathfor == ROUTE_EXIT)   // [sharedoom] exit seeking: look around first
            bot_exit[p].notic = gametic + 10 * TICRATE;
    }
}

//============================================================================
// one tic of thinking
//============================================================================

static void B_Think(int p, ticcmd_t *cmd)
{
    player_t *pl = &players[p];
    mobj_t *self = pl->mo;
    bot_t *b = &bots[p];
    int skill = SKILL();
    int buttons = 0, weapon = -1;
    int forward = 0;
    angle_t want, diff;
    fixed_t dist, tx = 0, ty = 0;
    boolean routing = false, chase = false, onpath, needuse = false, wait = false, watch = false;

    b_facing = self->angle;

    // dead: respawn after a short wait
    if (pl->playerstate == PST_DEAD)
    {
        if ((gametic & 31) == 0)
            cmd->buttons |= BT_USE;
        // respawning somewhere else: start over
        b->pathlen = 0;
        b->pathfor = ROUTE_NONE;
        b->goal = NULL;
        b->enemy = NULL;
        b->unsticktics = 0;
        b->swline = 0;
        B_ResetProgress(b);
        return;
    }

    // re-think every 4 tics, staggered per bot
    if (((gametic + p) & 3) == 0)
    {
        if (b->enemy && (b->enemy->health <= 0 || !P_CheckSight(self, b->enemy)))
            b->enemy = NULL;

        if (b->enemy == NULL)
        {
            b->enemy = B_FindEnemy(p);
            if (b->enemy)
            {
                b->reaction = bot_reaction[skill];
                b->bursttics = bot_burston[skill];
            }
        }

        // an unused switch in sight (looked for every 16 tics, not while fighting)
        if (b->enemy == NULL && b->swline == 0 && ((gametic + p) & 15) == 0 && numbotswitches)
            B_LookForSwitch(p);

        // goals are kept up to date while fighting too: an under-armed bot goes for a weapon
        if (b->enemy == NULL || B_UnderArmed(pl) || SD_CTFCarrying(p) || (b->goal && SD_CTFIsFlag(b->goal)))
        {
            // drop a goal that is gone or no longer worth anything to us. Items that stay in the world after
            // being touched (weapon stay, full ammo) would otherwise be circled for ever.
            if (b->goal && (!(b->goal->flags & MF_SPECIAL) || B_ItemValue(pl, b->goal) <= 0))
            {
                b->goal = NULL;
                b->pathlen = 0;
            }
            // still not there after a long time (a route the bot can't actually take): try something else
            if (b->goal && gametic - b->goaltic > 20 * TICRATE)
                B_DropGoal(b, 20 * TICRATE);
            // periodic re-pick, staggered per bot (this block only runs when (gametic + p) is a multiple of 4)
            if ((b->goal == NULL && gametic >= b->nogoaltic) || (((gametic + p) & 63) == 0))
            {
                mobj_t *g = B_FindGoal(p);
                if (g != b->goal)
                {
                    b->stuckcount = 0;
                    b->goaltic = gametic;
                    b->pathfor = ROUTE_NONE;
                    B_ResetProgress(b);
                }
                b->goal = g;
                if (g && nav_ready)
                    B_SetPath(b, g->subsector - subsectors, ROUTE_GOAL);   // straight from the search's flood
                else if (!g)
                    b->nogoaltic = gametic + TICRATE;   // nothing worth having: don't search every think
            }
        }
    }

    if (b->enemy)
    {
        // aim error that drifts slowly, so shots really miss instead of averaging out
        if (--b->aimtics <= 0)
        {
            b->aimtics = 20 + (B_Random() & 15);
            b->aimerr = ((B_Random() - 128) * bot_aimerr[skill]) / 128;
        }
        want = R_PointToAngle2(self->x, self->y, b->enemy->x, b->enemy->y);
        want += (b->aimerr >= 0) ? BANG(b->aimerr) : -BANG(-b->aimerr);
        B_TurnTo(want, bot_turn[skill]);

        dist = P_AproxDistance(b->enemy->x - self->x, b->enemy->y - self->y);
        diff = b_facing - want;
        if ((int) diff < 0) diff = -diff;

        // the weapon for this range [sharedoom]
        if (((gametic + p) & 7) == 0)
            weapon = B_ChooseWeapon(p, dist >> FRACBITS);

        // burst fire with pauses (lower skills pause longer)
        if (b->bursttics > 0)
        {
            if (--b->bursttics == 0)
                b->bursttics = -bot_burstoff[skill];
        }
        else if (b->bursttics < 0)
        {
            if (++b->bursttics == 0)
                b->bursttics = bot_burston[skill];
        }

        if (b->reaction > 0)
            b->reaction--;
        else if (diff < bot_cone[skill] && b->bursttics > 0 &&
                 !(pl->readyweapon == wp_missile && dist < 160 * FRACUNIT))
            buttons |= BB_ATTACK;

        // Move along a route while still facing and shooting: under-armed with a weapon goal, toward the
        // weapon; with a melee weapon or a far-off enemy, toward the enemy. Walking straight at an enemy seen
        // through a window or across a pit only pushes into the wall in between.
        routing = (B_UnderArmed(pl) && b->goal && B_IsWeaponType(b->goal->type)) ||
                  (b->goal && SD_CTFIsFlag(b->goal));   // [sharedoom] CTF: a flag run goes on under fire
        chase = !routing && nav_ready && gametic >= b->nochasetic &&
                (pl->readyweapon == wp_fist || pl->readyweapon == wp_chainsaw || dist > 512 * FRACUNIT);
        if (routing || chase)
        {
            int kind = routing ? ROUTE_GOAL : ROUTE_ENEMY;
            mobj_t *dest = routing ? b->goal : b->enemy;
            fixed_t tdist;

            if ((b->pathfor != kind || gametic >= b->replantic) && nav_plannedtic != gametic)
            {
                if (!B_Plan(p, dest->x, dest->y, kind) && kind == ROUTE_ENEMY)
                    b->nochasetic = gametic + 3 * TICRATE;  // seen across a pit or through a window: hold
                else if (kind == ROUTE_ENEMY)
                    b->replantic = gametic + 20;    // it moves
            }
            onpath = (b->pathfor == kind) && B_FollowPath(p, &tx, &ty, &needuse, &wait);
            if (!onpath)
            {
                tx = dest->x;
                ty = dest->y;
                needuse = wait = false;
            }
            tdist = P_AproxDistance(tx - self->x, ty - self->y);
            B_RouteProgress(b, onpath, tdist);
            watch = true;
            forward = B_MoveToward(R_PointToAngle2(self->x, self->y, tx, ty), &buttons);
            if (needuse && B_RouteUse(b))
                buttons |= BB_USE;
            if (wait)
            {
                forward = 0;
                buttons &= ~(BB_STRAFELEFT | BB_STRAFERIGHT);
            }
            b->strafing = false;
        }
        // keep a working distance; melee weapons close in
        else
        {
            if (nav_ready && dist > 512 * FRACUNIT)
                forward = 0;    // there's no route to it (or the bot would be chasing it)
            else if (pl->readyweapon == wp_fist || pl->readyweapon == wp_chainsaw)
                forward = 80;
            else if (dist > 512 * FRACUNIT)
                forward = 60;
            else if (dist < 160 * FRACUNIT)
                forward = -50;

            if (--b->strafetics <= 0)
            {
                b->strafetics = 20 + (B_Random() & 31);
                b->strafedir = (B_Random() & 1) ? 1 : -1;
                b->strafing = B_Random() < bot_strafe[skill];
            }
            if (b->strafing)
            {
                // fighting moves (strafe, back off, close in) never step off a ledge: a bot that strafes off a
                // lift or a bridge into a pit spends the rest of the fight, and more, climbing back out
                if (B_DropAhead(self, b_facing + ((b->strafedir > 0) ? -ANG90 : ANG90)))
                    b->strafedir = -b->strafedir;
                if (B_DropAhead(self, b_facing + ((b->strafedir > 0) ? -ANG90 : ANG90)))
                    b->strafing = false;
                else
                    buttons |= (b->strafedir > 0) ? BB_STRAFERIGHT : BB_STRAFELEFT;
            }
            if (forward != 0 && B_DropAhead(self, (forward > 0) ? b_facing : b_facing + ANG180))
                forward = 0;
        }
    }
    else
    {
        int kind = b->goal ? ROUTE_GOAL : ROUTE_WANDER;
        boolean atswitch = false, athuman = false;
        mobj_t *human = NULL;
        fixed_t hdist = INT_MAX;

        // between fights, the best general weapon [sharedoom]
        if (((gametic + p) & 31) == 0)
            weapon = B_ChooseWeapon(p, 400);

        // [sharedoom] exit seeking: the exit rather than wandering (or more items, after a while)
        if (B_ExitWanted(p))
            kind = ROUTE_EXIT;

        // co-op: with nothing to pick up, stay with the nearest human [sharedoom]
        if (!deathmatch && !b->goal)
        {
            human = B_NearestHuman(p, &hdist);
            if (human)
                kind = ROUTE_FOLLOW;
        }

        // a switch to press comes first (until pressed, or given up on after 12 s)
        if (b->swline && !B_SwitchCandidate(&lines[b->swline - 1]))
        {
            b->swline = 0;
            b->pathfor = ROUTE_NONE;
        }
        else if (b->swline && gametic - b->swtic > 12 * TICRATE)
            B_GiveUpSwitch(b);
        if (b->swline)
            kind = ROUTE_SWITCH;

        if (kind == ROUTE_FOLLOW && hdist < 160 * FRACUNIT && P_CheckSight(self, human))
        {
            athuman = true;     // close enough: wait here, looking where the human looks
            b->pathlen = 0;
            b->pathfor = ROUTE_NONE;
        }

        // route to the switch, the goal item or the human, or to a random reachable spot
        if (nav_ready && !athuman)
        {
            if (kind == ROUTE_SWITCH && (b->pathfor != kind || gametic >= b->replantic) &&
                nav_plannedtic != gametic && !B_Plan(p, b->swx, b->swy, kind))
            {
                B_GiveUpSwitch(b);
                kind = b->goal ? ROUTE_GOAL : human ? ROUTE_FOLLOW : ROUTE_WANDER;
            }
            if (kind == ROUTE_SWITCH)
                ;
            else if (kind == ROUTE_GOAL)
            {
                if ((b->pathfor != kind || gametic >= b->replantic) && nav_plannedtic != gametic &&
                    !B_Plan(p, b->goal->x, b->goal->y, kind))
                {
                    B_DropGoal(b, 10 * TICRATE);    // out of reach now (routes it got stuck on are left out)
                    kind = ROUTE_WANDER;
                }
            }
            else if (kind == ROUTE_FOLLOW)
            {
                if ((b->pathfor != kind || gametic >= b->replantic) && nav_plannedtic != gametic)
                {
                    if (B_Plan(p, human->x, human->y, kind))
                        b->replantic = gametic + TICRATE;   // the human moves
                }
            }
            else if (kind == ROUTE_EXIT)    // [sharedoom] exit seeking
            {
                if ((b->pathfor != kind || gametic >= b->replantic) && nav_plannedtic != gametic && !B_PlanExit(p))
                {
                    bot_exit[p].notic = gametic + 10 * TICRATE;     // none in reach yet
                    kind = b->goal ? ROUTE_GOAL : ROUTE_WANDER;
                }
            }
            else if ((b->pathfor != kind || b->pathpos >= b->pathlen) && gametic >= b->wandertic)
            {
                b->wandertic = gametic + TICRATE / 2;
                B_Wander(p);
            }
            else if (b->pathfor == kind && gametic >= b->replantic)
                B_Plan(p, b->wx, b->wy, kind);
        }

        dist = INT_MAX;
        onpath = !athuman && (b->pathfor == kind) && B_FollowPath(p, &tx, &ty, &needuse, &wait);
        if (onpath)
        {
            want = R_PointToAngle2(self->x, self->y, tx, ty);
            dist = P_AproxDistance(tx - self->x, ty - self->y);
            if (needuse && dist < 96 * FRACUNIT && B_RouteUse(b))
                buttons |= BB_USE;
        }
        else if (athuman)
            want = human->angle;
        else if (kind == ROUTE_SWITCH)
        {
            tx = b->swx;
            ty = b->swy;
            want = R_PointToAngle2(self->x, self->y, tx, ty);
            dist = P_AproxDistance(tx - self->x, ty - self->y);
        }
        else if (kind == ROUTE_FOLLOW)
        {
            tx = human->x;
            ty = human->y;
            want = R_PointToAngle2(self->x, self->y, tx, ty);
            dist = hdist;
        }
        else if (kind == ROUTE_EXIT)        // [sharedoom] exit seeking: past the end of the route
        {
            tx = bot_exit[p].x;
            ty = bot_exit[p].y;
            want = R_PointToAngle2(self->x, self->y, tx, ty);
            dist = P_AproxDistance(tx - self->x, ty - self->y);
        }
        else if (b->goal)
        {
            tx = b->goal->x;
            ty = b->goal->y;
            want = R_PointToAngle2(self->x, self->y, tx, ty);
            dist = P_AproxDistance(tx - self->x, ty - self->y);
        }
        else
            want = b->wanderangle;

        // at the switch: face it and press use
        if (kind == ROUTE_SWITCH)
        {
            fixed_t sx, sy, smx, smy;
            B_SwitchSpot(&lines[b->swline - 1], &sx, &sy, &smx, &smy);
            if (P_AproxDistance(smx - self->x, smy - self->y) < 80 * FRACUNIT)
            {
                atswitch = true;
                needuse = wait = false;
                tx = smx;
                ty = smy;
                want = R_PointToAngle2(self->x, self->y, smx, smy);
                dist = P_AproxDistance(smx - self->x, smy - self->y);
            }
        }

        // [sharedoom] exit seeking: at an exit switch, face it and press use as at any switch
        if (kind == ROUTE_EXIT)
        {
            line_t *ld = bot_exit[p].line ? &lines[bot_exit[p].line - 1] : NULL;
            fixed_t sx, sy, smx, smy;
            sd_botexitstat[1]++;
            if (ld && B_ExitSwitch(ld))
            {
                B_SwitchSpot(ld, &sx, &sy, &smx, &smy);
                if (P_AproxDistance(smx - self->x, smy - self->y) < 80 * FRACUNIT)
                {
                    atswitch = true;
                    needuse = wait = false;
                    want = R_PointToAngle2(self->x, self->y, smx, smy);
                    dist = P_AproxDistance(smx - self->x, smy - self->y);
                }
            }
        }

        if (!athuman && (onpath || b->goal || kind == ROUTE_SWITCH || kind == ROUTE_FOLLOW || kind == ROUTE_EXIT))
        {
            B_RouteProgress(b, onpath, dist);
            watch = true;
        }

        B_TurnTo(want, bot_turn[skill]);
        diff = b_facing - want;
        if ((int) diff < 0) diff = -diff;
        // far off course near the target: turn on the spot. Creeping forward while turning at a skill-limited
        // rate circles the target at a radius wider than the pickup distance, for as long as the item stays.
        if (athuman)
            forward = 0;
        else if (atswitch)
        {
            forward = (diff < ANG45 / 2 && dist > 40 * FRACUNIT) ? 30 : 0;
            if (diff < ANG45 / 2 && B_RouteUse(b))
            {
                buttons |= BB_USE;
                sd_botstats[2]++;
            }
        }
        else if (wait)
            forward = 0;
        else if (needuse && dist < 96 * FRACUNIT)
            forward = (diff < ANG45 / 4) ? 40 : 0;  // square up to a door or lift before pushing on it: coming in
                                                    // at an angle the bot slides along the wall and its use
                                                    // presses miss the line
        else if (diff < ANG45)
            forward = 80;
        else
            forward = (dist < 192 * FRACUNIT) ? 0 : 20;
    }

    if (wait)
        b->progresstic = gametic;   // riding a lift

    // Stuck: not moving at all while trying to (a wall, a corner, another player), or not getting any closer
    // for seconds (sliding along a wall, wedged next to an opening). Back off in an open direction and replan;
    // after repeated failures give up on the goal for a while.
    if (b->unsticktics > 0)
    {
        b->unsticktics--;
        buttons &= ~(BB_STRAFELEFT | BB_STRAFERIGHT);
        forward = B_MoveToward(b->unstickangle, &buttons);
        b->progresstic = gametic;
    }
    else
    {
        if (forward != 0)
        {
            if (P_AproxDistance(self->x - b->lastx, self->y - b->lasty) < 2 * FRACUNIT)
                b->stucktics++;
            else
                b->stucktics = 0;

            if (b->stucktics > 6)
                buttons |= BB_USE;

            if (b->stucktics > 14)
                B_Unstick(p, false);
        }
        if (watch && b->unsticktics == 0 && gametic - b->progresstic > (needuse ? 5 : 3) * TICRATE)
            B_Unstick(p, true);
    }
    b->lastx = self->x;
    b->lasty = self->y;

    if (b->goal == NULL && b->enemy == NULL && (B_Random() < 3))
        b->wanderangle += (angle_t) ((B_Random() - 128) << 22);

    // the ticcmd: vanilla run speeds (forwardmove 50, sidemove 40) for Doom 64's full stick (80)
    cmd->forwardmove = (signed char) (forward * 50 / 80);
    if (buttons & BB_STRAFERIGHT)
        cmd->sidemove = 40;
    else if (buttons & BB_STRAFELEFT)
        cmd->sidemove = -40;
    cmd->angleturn = (short) (((int) (b_facing - self->angle) + 0x8000) >> 16);
    if (buttons & BB_ATTACK)
    {
        cmd->buttons |= BT_ATTACK;
        sd_botstats[4 + p]++;
    }
    if (buttons & BB_USE)
        cmd->buttons |= BT_USE;
    if (weapon >= 0)
        cmd->buttons |= BT_CHANGE | (weapon << BT_WEAPONSHIFT);
}

void SD_BotTiccmd(int p, ticcmd_t *cmd)
{
    memset(cmd, 0, sizeof(*cmd));

    if (gamestate == GS_INTERMISSION)
    {
        // don't hold up the next map: after 10 s at the tally, tap fire every 2 s
        int t;
        if (inter_start < 0)
            inter_start = gametic;
        t = gametic - inter_start;
        if (t >= 10 * TICRATE && (t % (2 * TICRATE)) == 0)
            cmd->buttons = BT_ATTACK;
        return;
    }
    inter_start = -1;

    if (gamestate != GS_LEVEL || paused || (sharedoom_paused && !net_client_connected && !sd_online))
        return;
    if (!players[p].mo || !nav_ready)
        return;
    B_Think(p, cmd);
}
