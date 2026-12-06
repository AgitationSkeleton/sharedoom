// [sharedoom] see sd_action.c
#ifndef SD_ACTION_H
#define SD_ACTION_H

#include "d_think.h"
#include "d_player.h"
#include "p_mobj.h"

boolean SD_IsPspAction(actionf_t action);
void SD_CallAction(actionf_t action, mobj_t *mo, player_t *player, pspdef_t *psp);

#endif
