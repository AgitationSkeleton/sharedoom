// ShareDoom web shell API (engine side). See sd_web.c.
#ifndef SD_WEB_H
#define SD_WEB_H

#ifdef __EMSCRIPTEN__
extern int sharedoom_paused;
extern int sharedoom_crt;        // the CRT filter is on (i_video.c, src/engine/crt.js)
void sharedoom_exit(int code, const char *message);
#else
#define sharedoom_paused 0
#endif

#endif
