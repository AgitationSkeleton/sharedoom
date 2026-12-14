// [sharedoom] touch controls, engine side (see sd_touch.c)
#ifndef SD_TOUCH_H
#define SD_TOUCH_H

#include "d_ticcmd.h"

void SD_ApplyTouch(ticcmd_t *cmd);
int SD_TouchCycle(void);
// [sharedoom] splitscreen: one touch set per local player
void SD_ApplyTouchLocal(int local, ticcmd_t *cmd);
int SD_TouchTakeCycle(int local);
int SD_BuildingLocal(void);    // sd_local.c: the local player G_BuildTiccmd builds

// am_map.c: drag-pan (fractions of the view) and pinch-zoom (factor)
void SD_AutomapTouch(float dx, float dy, float zoom);

#endif
