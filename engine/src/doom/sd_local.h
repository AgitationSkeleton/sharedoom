//
// [sharedoom] Several local players on one node (splitscreen), and per-player
// gamepad input. See sd_local.c; the views are drawn by sd_split.c.
//

#ifndef SD_LOCAL_H
#define SD_LOCAL_H

#include "doomtype.h"
#include "d_loop.h"
#include "d_event.h"
#include "d_player.h"
#include "d_ticcmd.h"

// Local player index (0 .. sd_local.count-1) -> game player number.
// Offline the local players are players 0..count-1.
#define SD_PLAYER(local) (sd_local.player[local])

void SD_LocalFromArgs(void);       // -sdlocal N (2..4); call before D_CheckNetGame
boolean SD_LocalGame(void);        // several local players and no network
int SD_LocalIndex(int playernum);  // local index of a game player, -1 if remote
// [sharedoom] a player whose own (non-positional) sounds this machine plays: any local
// splitscreen player (vanilla: only the console/display player; sound only, no game state).
#ifdef __EMSCRIPTEN__
#define SD_HEARS(p) (SD_LocalGame() && SD_LocalIndex((int) ((p) - players)) >= 0)
#else
#define SD_HEARS(p) (false)
#endif
int SD_Frags(int playernum);       // frags as the status bar counts them

// Ticcmds
void SD_BuildLocalTiccmd(int local, ticcmd_t *cmd, int maketic);  // d_loop.c hook
void SD_ApplyPad(ticcmd_t *cmd);   // G_BuildTiccmd: merge the gamepad of the player being built

// G_Responder (GS_LEVEL): splitscreen eats the automap and chat keys.
boolean SD_LocalResponder(event_t *ev);

// G_Ticker, before HU_Ticker: per-view messages.
void SD_LocalTicker(void);

// s_sound.c: whose ears hear a sound (the nearest local player).
player_t *SD_SoundPlayer(mobj_t *origin);

// sd_touch.c: the touch automap button in splitscreen (true = handled)
boolean SD_TouchAutomap(int on);

// Per-local-player state the views need (sd_split.c).
#define SD_MSGLEN 80
typedef struct
{
    boolean automap;           // this player's automap is up (splitscreen)
    fixed_t amscale;           // its zoom (0 = not set yet)
    char message[SD_MSGLEN];   // last message for this player
    char brief[SD_MSGLEN];     // its short form for narrow views (obituaries), or ""
    int msgtics;               // tics left to show it
    int msgprio;               // its priority (sd_obit.c)
    char name[17];             // player name from the shell
} sd_view_t;

extern sd_view_t sd_views[4];
extern int sd_split_side;      // 2 players: 1 = side by side, 0 = top/bottom

// sd_split.c
int SD_SplitViews(void);       // number of views drawn (1 = normal drawing)
void SD_SplitDrawer(void);     // D_Display: draw every local view
extern int sd_viewgen;         // r_main.c: bumped whenever R_ExecuteSetViewSize recomputes the view tables

// st_stuff.c
void SD_ST_DrawView(int view);  // view's classic status bar into the framebuffer's bottom rows
void SD_ST_Reset(void);        // forget every view's face

#endif
