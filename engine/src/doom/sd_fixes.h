// [sharedoom] switchable vanilla fixes (Options > Game). Defined in sd_shell.c.
#ifndef SD_FIXES_H
#define SD_FIXES_H

extern int sd_fix_ouchface;   // show the ouch face on big damage (Doom's test was inverted)
extern int sd_fix_medikit;    // "medikit that you REALLY need" below 50% before healing
extern int sd_damage_flash;   // the red palette when hurt, in tenths 0..10 (berserk, pickups and radsuit stay)

#endif
