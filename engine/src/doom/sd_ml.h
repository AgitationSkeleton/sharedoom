//
// [sharedoom] The Master Levels for Doom II, from the PWAD the shell builds out of the
// player's own files (src/wads/masterlevels.js): found by its SDMASTER lump, followed by a
// UMAPINFO lump with each map's music, sky, next and secret maps, and how the game ends
// (sd_end "return": back to the shell's menu after the intermission, with no "Entering"
// screen; "finale": the Master Levels' ending text, then the cast). Only that PWAD's maps
// change: any other game plays as before.
//

#ifndef SD_ML_H
#define SD_ML_H

#include "doomtype.h"

boolean     SD_ML_Active(void);
const char *SD_ML_Sky(int map);                   // G_DoLoadLevel: the map's sky texture, or NULL
int         SD_ML_MusicNum(int map);              // S_Start: the map's S_music index, or -1
boolean     SD_ML_MusicOk(int musicnum);          // S_ChangeMusic: a Doom 1 track the PWAD brings
boolean     SD_ML_Completed(boolean secret, int *next); // G_DoCompleted: wminfo.next (0-based)
boolean     SD_ML_Ending(void);                   // this intermission ends the game: no "Entering"
boolean     SD_ML_WorldDone(void);                // G_WorldDone: true when handled here
const char *SD_ML_FinaleText(void);               // F_StartFinale: the ending's text, or NULL
boolean     SD_ML_Cast(void);                     // F_Ticker: the ending goes on to the cast
int         SD_ML_Tag666(void);                   // P_CheckMapTag666: -1, or whether this map has it
const char *SD_ML_TextName(int map0);             // WI: the level's name when the PWAD has no picture
void        SD_ML_DrawText(int y, const char *text); // WI: a line of text, centered

#endif
