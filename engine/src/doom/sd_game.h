//
// [sharedoom] Enforcement of the game rules (sd_rules.h) in the game code.
// Each function is called from one spot in the vanilla code, marked
// [sharedoom] there. With default rules every one of them reproduces
// vanilla behaviour, so demos stay in sync.
//

#ifndef SD_GAME_H
#define SD_GAME_H

#include "d_player.h"
#include "p_mobj.h"
#include "wi_stuff.h"

boolean SD_WeaponStay(void);                    // P_GiveWeapon: placed weapons stay
boolean SD_ItemRespawn(void);                   // P_RespawnSpecials: picked-up items come back ...
int     SD_ItemRespawnTics(void);               // ... after this long ...
boolean SD_ItemMayRespawn(mapthing_t *mthing);  // ... if this one may (powerups)
boolean SD_DamageAllowed(mobj_t *target, mobj_t *inflictor, mobj_t *source, int damage); // friendly fire
boolean SD_CountFrag(player_t *killer, player_t *victim);   // P_KillMobj: suicides
void    SD_BarrelBlame(mobj_t *barrel, mobj_t *source);     // P_DamageMobj: who set a barrel off
void    SD_ShareCard(player_t *player, int card);   // P_TouchSpecialThing: co-op keys are everyone's
boolean SD_ExitAllowed(int special);            // exit lines in deathmatch
boolean SD_SpawnFarthest(int playernum);        // G_DeathMatchSpawnPlayer
void    SD_SpawnProtect(player_t *p);           // P_SpawnPlayer
void    SD_SpawnProtectEnd(player_t *p);        // P_FireWeapon
boolean SD_KeepKeys(void);                      // G_PlayerReborn (co-op)
boolean SD_LocalPause(void);                    // P_Ticker: the shell's pause stops a game run on this machine
void    SD_LevelStart(void);                    // end of P_SetupLevel
void    SD_RulesTicker(void);                   // end of P_Ticker: frag and time limits
void    SD_Rotation(wbstartstruct_t *wm);       // G_DoCompleted: next map of the rotation
boolean SD_Rotating(void);                      // G_WorldDone: no finales within a rotation
void    SD_RotationWorldDone(void);             // G_DoWorldDone: episode of the next map
void    SD_PlayerDied(player_t *p);             // P_KillMobj: the scoreboard's deaths (read-only stat)
int     SD_GameSave(byte *buf, int max);        // online snapshot (sd_online.c)
int     SD_GameLoad(const byte *buf, int len);

#endif
