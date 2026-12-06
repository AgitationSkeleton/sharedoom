//
// ShareDoom: the engine's small C API for the web shell (src/engine/).
// Everything here is exported to JavaScript or called by [sharedoom] hooks.
//

#include <stdio.h>
#include <emscripten.h>
#include "SDL.h"

#include "sd_web.h"

// Set by the shell while its pause panel is open. P_Ticker treats it like the
// menu: single-player time stops; netgames keep running.
int sharedoom_paused = 0;
// Frames still to draw while paused (D_RunFrame holds the last frame after these):
// set whenever something on screen may change (pause, resize, live settings).
int sharedoom_redraw = 4;

EMSCRIPTEN_KEEPALIVE void sharedoom_set_paused(int paused)
{
    sharedoom_paused = paused != 0;
    sharedoom_redraw = 35;
}

// The CRT filter (src/engine/crt.js): on, I_FinishUpdate hands the frame to
// Module.sdCrtDraw instead of SDL's own copy. Off costs nothing.
int sharedoom_crt = 0;

EMSCRIPTEN_KEEPALIVE void sharedoom_set_crt(int on)
{
    sharedoom_crt = on != 0;
    sharedoom_redraw = 35;       // (a held paused frame shows the change)
}

// The engine is done (Quit Game, an error, or the shell asked it to stop).
// Tell the shell, release audio and video, and unwind without exiting the
// page. The shell drops this instance and makes a fresh one for the next game.
void sharedoom_exit(int code, const char *message)
{
    static int exiting = 0;
    if (exiting)
    {
        emscripten_exit_with_live_runtime();
    }
    exiting = 1;

    EM_ASM({
        if (Module.onEngineExit) Module.onEngineExit($0, $1 ? UTF8ToString($1) : "");
    }, code, message);

    emscripten_cancel_main_loop();
    SDL_Quit();
    emscripten_exit_with_live_runtime();
}

EMSCRIPTEN_KEEPALIVE void sharedoom_stop(void)
{
    sharedoom_exit(0, "stopped");
}
