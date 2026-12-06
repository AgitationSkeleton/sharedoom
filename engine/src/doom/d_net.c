//
// Copyright(C) 1993-1996 Id Software, Inc.
// Copyright(C) 2005-2014 Simon Howard
//
// This program is free software; you can redistribute it and/or
// modify it under the terms of the GNU General Public License
// as published by the Free Software Foundation; either version 2
// of the License, or (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// DESCRIPTION:
//	DOOM Network game communication and protocol,
//	all OS independend parts.
//

#include <stdlib.h>

#include "d_main.h"
#include "m_argv.h"
#include "m_menu.h"
#include "m_misc.h"
#include "i_system.h"
#include "i_timer.h"
#include "i_video.h"
#include "g_game.h"
#include "doomdef.h"
#include "doomstat.h"
#include "w_checksum.h"
#include "w_wad.h"

#include "deh_main.h"

#include "d_loop.h"
#include "sd_local.h" // [sharedoom]
#include "sd_bots.h" // [sharedoom]

#include "sd_rules.h" // [sharedoom]
#include "sd_online.h" // [sharedoom]
#include "sd_saver.h" // [sharedoom]
#ifdef __EMSCRIPTEN__
#include <string.h>
#include <emscripten.h>
#include "net_client.h"
#include "net_server.h"
#include "net_web.h"
#endif

ticcmd_t *netcmds;

// Called when a player leaves the game

static void PlayerQuitGame(player_t *player)
{
    static char exitmsg[80];
    unsigned int player_num;

    player_num = player - players;

    // Do this the same way as Vanilla Doom does, to allow dehacked
    // replacements of this message

    M_StringCopy(exitmsg, DEH_String("Player 1 left the game"),
                 sizeof(exitmsg));

    exitmsg[7] += player_num;

    playeringame[player_num] = false;
    players[consoleplayer].message = exitmsg;
    // [crispy] don't interpolate players who left the game
    player->mo->interp = false;

    // TODO: check if it is sensible to do this:

    if (demorecording) 
    {
        G_CheckDemoStatus ();
    }
}

static void RunTic(ticcmd_t *cmds, boolean *ingame)
{
    unsigned int i;

    // Check for player quits.

    for (i = 0; i < MAXPLAYERS; ++i)
    {
        if (!demoplayback && playeringame[i] && !ingame[i] && !sd_isbot[i]) // [sharedoom] bots have no node
        {
            PlayerQuitGame(&players[i]);
        }
    }

    netcmds = cmds;

    // check that there are players in the game.  if not, we cannot
    // run a tic.

    if (advancedemo)
        D_DoAdvanceDemo ();

    G_Ticker ();
}

static loop_interface_t doom_loop_interface = {
    D_ProcessEvents,
    G_BuildTiccmd,
    RunTic,
    M_Ticker
};


// Load game settings from the specified structure and
// set global variables.

static void LoadGameSettings(net_gamesettings_t *settings)
{
    unsigned int i;

    deathmatch = settings->deathmatch;
    startepisode = settings->episode;
    startmap = settings->map;
    startskill = settings->skill;
    startloadgame = settings->loadgame;
    lowres_turn = settings->lowres_turn;
    nomonsters = settings->nomonsters;
    fastparm = settings->fast_monsters;
    respawnparm = settings->respawn_monsters;
    timelimit = settings->timelimit;
    consoleplayer = settings->consoleplayer;

#ifdef __EMSCRIPTEN__
    // [sharedoom] every node plays by the host's rules
    if (netgame)
    {
        SD_RulesUnpack(settings->sdrules, settings->sdrules_len);
    }
#endif

    if (lowres_turn)
    {
        printf("NOTE: Turning resolution is reduced; this is probably "
               "because there is a client recording a Vanilla demo.\n");
    }

    for (i = 0; i < MAXPLAYERS; ++i)
    {
        playeringame[i] = i < settings->num_players;
    }

    // [sharedoom] a Chocolate server numbers us: our one local player is that player
    // (the shell's player status, the scoreboard and the sounds read sd_local)
    if (sd_local.count == 1 && M_CheckParm("-sdchoco") > 0 && consoleplayer >= 0)
    {
        sd_local.player[0] = consoleplayer;
    }

    SD_BotsAssign(settings->num_players); // [sharedoom] bots fill the free slots (sd_rules.bots)
#ifdef __EMSCRIPTEN__
    SD_SaverAssign(); // [sharedoom] screensaver: player 1 is a bot too
    SD_OnlineSettings(); // [sharedoom] online: the room's slots (sd_online.c)
#endif
}

// Save the game settings from global variables to the specified
// game settings structure.

static void SaveGameSettings(net_gamesettings_t *settings)
{
    // Fill in game settings structure with appropriate parameters
    // for the new game

    settings->deathmatch = deathmatch;
    settings->episode = startepisode;
    settings->map = startmap;
    settings->skill = startskill;
    settings->loadgame = startloadgame;
    settings->gameversion = gameversion;
    settings->nomonsters = nomonsters;
    settings->fast_monsters = fastparm;
    settings->respawn_monsters = respawnparm;
    settings->timelimit = timelimit;

    settings->lowres_turn = (M_ParmExists("-record")
                         && !M_ParmExists("-longtics"))
                          || M_ParmExists("-shorttics");

#ifdef __EMSCRIPTEN__
    // [sharedoom] the rules go with the settings (the host's win)
    settings->sdrules_len = SD_RulesPack(settings->sdrules, NET_SDRULES_MAX);
#endif
}

static void InitConnectData(net_connect_data_t *connect_data)
{
    boolean shorttics;

    connect_data->max_players = MAXPLAYERS;
    connect_data->drone = false;

    //!
    // @category net
    //
    // Run as the left screen in three screen mode.
    //

    if (M_CheckParm("-left") > 0)
    {
        viewangleoffset = ANG90;
        connect_data->drone = true;
    }

    //! 
    // @category net
    //
    // Run as the right screen in three screen mode.
    //

    if (M_CheckParm("-right") > 0)
    {
        viewangleoffset = ANG270;
        connect_data->drone = true;
    }

    //
    // Connect data
    //

    // Game type fields:

    connect_data->gamemode = gamemode;
    connect_data->gamemission = gamemission;

    //!
    // @category demo
    //
    // Play with low turning resolution to emulate demo recording.
    //

    shorttics = M_ParmExists("-shorttics");

    // Are we recording a demo? Possibly set lowres turn mode

    connect_data->lowres_turn = (M_ParmExists("-record")
                             && !M_ParmExists("-longtics"))
                              || shorttics;

    // Read checksums of our WAD directory and dehacked information

    W_Checksum(connect_data->wad_sha1sum);
    DEH_Checksum(connect_data->deh_sha1sum);

    // Are we playing with the Freedoom IWAD?

    connect_data->is_freedoom = W_CheckNumForName("FREEDOOM") >= 0;
}

void D_ConnectNetGame(void)
{
    net_connect_data_t connect_data;

#ifdef __EMSCRIPTEN__
    // [sharedoom] an online game through the shell's room runs its own
    // lockstep (sd_online.c), not Chocolate's net client and server
    if (M_CheckParm("-sdnet") > 0)
    {
        SD_LocalFromArgs();
        SD_OnlineFromArgs();
        netgame = true;
        return;
    }
#endif

    InitConnectData(&connect_data);
    netgame = D_InitNetGame(&connect_data);

    // [sharedoom] splitscreen: several local players make a netgame
    SD_LocalFromArgs();
    if (sd_local.count > 1)
    {
        netgame = true;
    }

    //!
    // @category net
    //
    // Start the game playing as though in a netgame with a single
    // player.  This can also be used to play back single player netgame
    // demos.
    //

    if (M_CheckParm("-solo-net") > 0)
    {
        netgame = true;
    }
}

#ifdef __EMSCRIPTEN__
//
// [sharedoom] Netgame startup in the browser, one step per frame (Chocolate
// Doom blocks in NET_CL_Connect, NET_WaitForLaunch and BlockUntilStart).
// The web shell's lobby already gathered the players, so there is no launch
// screen: the host's node launches as soon as every player the room expects
// has connected (-sdplayers), and each node then sends its start request.
// When the game start arrives, `resume` carries on with D_DoomMain.
//

#define HOST_WAIT_MS    30000   // the host launches with whoever came by then
#define CLIENT_WAIT_MS  60000   // a joiner gives up waiting for the launch

static void (*net_resume)(void);
static int net_phase;           // 0 connecting, 1 connected, 2 start sent
static boolean net_host, net_launched;
static int net_expected, net_t0;

// [sharedoom] -sdchoco: a client of a Chocolate Doom server. There is no
// textscreen wait dialog (net_gui.c): the shell draws its own lobby from
// sharedoom_choco_wait() and, on the controller, asks for the launch with
// sharedoom_choco_launch(). The server's own rules apply: it may keep a
// lobby open for as long as it likes, and the controller decides when.
static boolean net_choco, net_choco_launch;
static boolean net_choco_hold;  // the shell holds our start until our WADs match
static int net_start_time;       // when our GAMESTART arrived (Chocolate client)
#define CHOCO_START_DELAY_MS 500
static int choco_status[24];
static char choco_hex[3][41];

static void Hex(char *out, const sha1_digest_t d)
{
    int i;
    for (i = 0; i < 20; i++)
    {
        M_snprintf(out + 2 * i, 3, "%02x", d[i]);
    }
}

// The waiting data, for the shell's lobby. Int32 fields:
//  0 a Chocolate client (-sdchoco)   1 phase: 0 connecting, 1 connected,
//  2 launched, 3 started             2 wait data received
//  3 num_players  4 num_drones  5 ready_players  6 max_players
//  7 is_controller  8 consoleplayer  9 waiting for launch (not launched)
// 10 WAD SHA-1 matches the controller's  11 DEH SHA-1 matches
// 12 server is_freedoom  13 our is_freedoom  14 still connected
EMSCRIPTEN_KEEPALIVE int *sharedoom_choco_wait(void)
{
    net_waitdata_t *w = &net_client_wait_data;

    memset(choco_status, 0, sizeof(choco_status));
    choco_status[0] = net_choco;
    choco_status[1] = net_phase;
    choco_status[2] = net_client_received_wait_data;
    if (net_client_received_wait_data)
    {
        choco_status[3] = w->num_players;
        choco_status[4] = w->num_drones;
        choco_status[5] = w->ready_players;
        choco_status[6] = w->max_players;
        choco_status[7] = w->is_controller;
        choco_status[8] = w->consoleplayer;
        choco_status[10] = !memcmp(w->wad_sha1sum, net_local_wad_sha1sum, sizeof(sha1_digest_t));
        choco_status[11] = !memcmp(w->deh_sha1sum, net_local_deh_sha1sum, sizeof(sha1_digest_t));
        choco_status[12] = w->is_freedoom;
    }
    choco_status[9] = net_waiting_for_launch;
    choco_status[13] = net_local_is_freedoom;
    choco_status[14] = net_client_connected;
    return choco_status;
}

// A player's name (what 0) or address text (what 1) from the waiting data.
EMSCRIPTEN_KEEPALIVE const char *sharedoom_choco_player(int i, int what)
{
    if (!net_client_received_wait_data || i < 0 || i >= net_client_wait_data.num_players
     || i >= NET_MAXPLAYERS)
    {
        return "";
    }
    return what ? net_client_wait_data.player_addrs[i] : net_client_wait_data.player_names[i];
}

// SHA-1 sums as hex: 0 our WADs, 1 the controller's WADs, 2 our DEH.
EMSCRIPTEN_KEEPALIVE const char *sharedoom_choco_sha1(int which)
{
    if (which == 0) Hex(choco_hex[0], net_local_wad_sha1sum);
    else if (which == 1) Hex(choco_hex[1], net_client_wait_data.wad_sha1sum);
    else Hex(choco_hex[2], net_local_deh_sha1sum);
    return choco_hex[which < 0 || which > 2 ? 2 : which];
}

// The controller starts the game (the server checks it is the controller).
EMSCRIPTEN_KEEPALIVE void sharedoom_choco_launch(void)
{
    net_choco_launch = true;
}

// Hold (1) or allow (0) our game start. A joiner whose WADs differ from the
// controller's must never start: the game would desync at once and crash
// every other node with a consistency failure. Held, we never send our
// GAMESTART, so the server waits for us or goes on without us.
EMSCRIPTEN_KEEPALIVE void sharedoom_choco_hold(int on)
{
    net_choco_hold = on != 0;
}

static void NetStartFailed(const char *why)
{
    if (why == NULL || !*why)
    {
        why = net_choco ? "No answer from the server."
                        : "Could not connect to the host's game.";
    }
    if (!strncmp(why, "SDWAD:", 6))
    {
        NET_WEB_Event("wadmismatch", why + 6);
        I_Error("%s", why + 6);
    }
    NET_WEB_Event("failed", why);
    I_Error("%s", why);
}

static void NetWaitFrame(void)
{
    net_gamesettings_t settings;
    int now = I_GetTimeMS();
    int r;

    NET_CL_Run();
    NET_SV_Run();

    if (net_phase == 0)
    {
        r = NET_CL_ConnectPoll();
        if (r < 0)
        {
            NetStartFailed(net_client_reject_reason);
        }
        if (r == 0)
        {
            return;
        }
        net_phase = 1;
        net_t0 = now;
        NET_WEB_Event("connected", NULL);
    }

    if (!net_client_connected)
    {
        NetStartFailed(net_choco ? "Lost the connection to the server."
                                 : "Lost the connection to the host.");
    }

    if (net_host && !net_launched && net_waiting_for_launch
     && (NET_SV_SD_NumPlayers() >= net_expected || now - net_t0 > HOST_WAIT_MS))
    {
        NET_CL_LaunchGame();
        net_launched = true;
    }

    // [sharedoom] a Chocolate server: the controller launches when the shell says
    if (net_choco && net_choco_launch && !net_launched && net_waiting_for_launch
     && net_client_received_wait_data && net_client_wait_data.is_controller)
    {
        NET_CL_LaunchGame();
        net_launched = true;
    }

    if (net_phase == 1 && NET_CL_WaitingStart() && !(net_choco && net_choco_hold))
    {
        memset(&settings, 0, sizeof(settings));
        SaveGameSettings(&settings);
        D_InitNetGameSettings(&settings);
        NET_CL_StartGame(&settings);
        net_phase = 2;
        NET_WEB_Event("launched", NULL);
    }
    else if (net_phase == 1 && !net_host && !net_choco && now - net_t0 > CLIENT_WAIT_MS)
    {
        NetStartFailed("The host's game did not start.");
    }

    if (NET_CL_GetSettings(&settings))
    {
        // [sharedoom] A Chocolate client sets its localplayer only after its
        // own wait loop (it polls every 100 ms); a tic from player 0 arriving
        // in the same batch as its GAMESTART makes it drop player 0 from the
        // game for good (d_net.c RunTic: "player 1 left") and every later shot
        // of ours desyncs it. Native clients are never that fast; a browser is.
        // So, as a Chocolate client, wait half a second before our first tic.
        if (net_choco)
        {
            if (!net_start_time)
            {
                net_start_time = now ? now : 1;
            }
            if (now - net_start_time < CHOCO_START_DELAY_MS)
            {
                return;
            }
        }
        net_phase = 3;
        emscripten_cancel_main_loop();
        NET_WEB_Event("started", NULL);
        net_resume();   // (sets the game's own main loop)
    }
}

void D_NetWaitForStart(void (*resume)(void))
{
    int i;

    net_resume = resume;
    net_phase = 0;
    net_launched = false;
    net_choco = M_CheckParm("-sdchoco") > 0;
    net_choco_launch = false;
    net_start_time = 0;
    net_choco_hold = M_CheckParm("-sdchocohold") > 0;
    net_t0 = I_GetTimeMS();
    i = M_CheckParmWithArgs("-sdnet", 1);
    net_host = i > 0 && !strcmp(myargv[i + 1], "host");
    i = M_CheckParmWithArgs("-sdplayers", 1);
    net_expected = i > 0 ? atoi(myargv[i + 1]) : 1;
    // TODO(splitscreen): several local players per node need the connect
    // data to carry a player count, and the server to give such a node
    // several player numbers; the room already counts players, not nodes.
    emscripten_set_main_loop(NetWaitFrame, 0, 1);
}
#endif

//
// D_CheckNetGame
// Works out player numbers among the net participants
//
void D_CheckNetGame (void)
{
    net_gamesettings_t settings;

    if (netgame)
    {
        autostart = true;
    }

    D_RegisterLoopCallbacks(&doom_loop_interface);

    SaveGameSettings(&settings);
    D_StartNetGame(&settings, NULL);
    LoadGameSettings(&settings);

    DEH_printf("startskill %i  deathmatch: %i  startmap: %i  startepisode: %i\n",
               startskill, deathmatch, startmap, startepisode);

    DEH_printf("player %i of %i (%i nodes)\n",
               consoleplayer+1, settings.num_players, settings.num_players);

    // Show players here; the server might have specified a time limit

    if (timelimit > 0 && deathmatch)
    {
        // Gross hack to work like Vanilla:

        if (timelimit == 20 && M_CheckParm("-avg"))
        {
            DEH_printf("Austin Virtual Gaming: Levels will end "
                           "after 20 minutes\n");
        }
        else
        {
            DEH_printf("Levels will end after %d minute", timelimit);
            if (timelimit > 1)
                printf("s");
            printf(".\n");
        }
    }
}

