//
// [sharedoom] Screensaver mode (-sdsaver [cap seconds]): the shell's
// main-menu Screensaver plays one level per engine start, watched from a
// bot. See sd_saver.c; the shell side is src/shell/saver.js.
//
// Hooks (each one line, marked [sharedoom]):
//   SD_SaverFromArgs()   d_main.c, after SD_RulesFromArgs
//   SD_SaverAssign()     d_net.c, after SD_BotsAssign: player 1 is a bot too
//   SD_SaverCmd(p, cmd)  g_game.c G_Ticker, after a bot's ticcmd
//   SD_SaverCompleted()  g_game.c G_DoCompleted: no intermission, the level is over
//   SD_SaverTicker()     p_tick.c, end of P_Ticker: time cap, death, spectating
//

#ifndef SD_SAVER_H
#define SD_SAVER_H

#include "doomtype.h"
#include "d_ticcmd.h"

extern boolean sd_saver;

void    SD_SaverFromArgs(void);
void    SD_SaverAssign(void);
void    SD_SaverCmd(int player, ticcmd_t *cmd);
boolean SD_SaverCompleted(void);
void    SD_SaverTicker(void);

#endif
