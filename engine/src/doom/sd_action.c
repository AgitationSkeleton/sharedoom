//
// [sharedoom] Calling state action functions with their real signature.
//
// Crispy calls every action through a 3-argument pointer (mobj, player, psp)
// so that weapon actions can run from mobj states and vice versa. Native C
// tolerates calling a 1-argument function that way; WebAssembly does not (it
// traps with "function signature mismatch"). So we call each action with the
// signature it is actually defined with. DEHACKED may put any action on any
// state, which is why this is decided per function, not per state table.
//

#include "doomdef.h"
#include "p_local.h"
#include "sd_action.h"

typedef void (*psp_action_t)(mobj_t *, player_t *, pspdef_t *);

// Every action defined as (mobj_t *, player_t *, pspdef_t *); all others take
// (mobj_t *) only. Keep in step with p_pspr.c and p_bexptr.c.
#define PSP(name) extern void name(mobj_t *, player_t *, pspdef_t *);
#define PSP_ACTIONS \
    PSP(A_BFGsound) PSP(A_CheckReload) PSP(A_CloseShotgun2) PSP(A_FireBFG) \
    PSP(A_FireCGun) PSP(A_FireMissile) PSP(A_FireOldBFG) PSP(A_FirePistol) \
    PSP(A_FirePlasma) PSP(A_FireShotgun) PSP(A_FireShotgun2) PSP(A_GunFlash) \
    PSP(A_Light0) PSP(A_Light1) PSP(A_Light2) PSP(A_LoadShotgun2) PSP(A_Lower) \
    PSP(A_OpenShotgun2) PSP(A_Punch) PSP(A_Raise) PSP(A_RandomJump) \
    PSP(A_ReFire) PSP(A_Saw) PSP(A_WeaponReady)
PSP_ACTIONS
#undef PSP

#define PSP(name) (psp_action_t) name,
static const psp_action_t psp_actions[] = { PSP_ACTIONS };
#undef PSP

boolean SD_IsPspAction(actionf_t action)
{
    size_t i;

    for (i = 0; i < arrlen(psp_actions); ++i)
    {
        if ((psp_action_t) action.acp3 == psp_actions[i])
        {
            return true;
        }
    }
    return false;
}

void SD_CallAction(actionf_t action, mobj_t *mo, player_t *player, pspdef_t *psp)
{
    if (SD_IsPspAction(action))
    {
        action.acp3(mo, player, psp);
    }
    else
    {
        action.acp1(mo);
    }
}
