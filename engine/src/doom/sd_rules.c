//
// [sharedoom] Game rules: defaults, -sdrules parsing, net packing.
// Enforcement lives with the game code (rules+bots work); see sd_rules.h.
//

#include <stdlib.h>
#include <string.h>

#include "m_argv.h"
#include "m_misc.h"
#include "sd_rules.h"

sd_rules_t sd_rules;

void SD_RulesDefaults(void)
{
    memset(&sd_rules, 0, sizeof(sd_rules));
    sd_rules.weaponstay = SD_RULE_BOTH; // vanilla: every netgame (altdeath never; see sd_game.c)
    sd_rules.itemrespawntime = 30;
    sd_rules.friendlyfire = 1;
    sd_rules.dmexit = 1;
    sd_rules.suicidefrags = 1;
    sd_rules.botskill = 1;
    sd_rules.team[1] = sd_rules.team[3] = 1; // red, blue, red, blue (only read in team games)
}

static void SetRule(const char *key, const char *value)
{
    int v = atoi(value);

#define RULE(name) if (!strcmp(key, #name)) { sd_rules.name = v; return; }
    RULE(fraglimit) RULE(timelimit) RULE(weaponstay) RULE(itemrespawn)
    RULE(itemrespawntime) RULE(powerupsrespawn) RULE(friendlyfire) RULE(dmexit)
    RULE(suicidefrags) RULE(spawnfarthest) RULE(spawnprotect) RULE(keepkeys)
    RULE(bots) RULE(botskill) RULE(maploop)
    RULE(teamplay) RULE(ctf) RULE(capturelimit) RULE(mutators) RULE(seed)
#undef RULE

    // team=0/1/0/1 : each slot's team, '/'-separated
    if (!strcmp(key, "team"))
    {
        int n = 0;
        const char *p = value;
        while (*p && n < 4)
        {
            sd_rules.team[n++] = atoi(p) & 3;
            while (*p && *p != '/') p++;
            if (*p == '/') p++;
        }
        return;
    }

    // mapset=1/2/3/31 : the rotation, '/'-separated
    if (!strcmp(key, "mapset"))
    {
        int n = 0;
        const char *p = value;
        while (*p && n < (int) (sizeof(sd_rules.mapset) / sizeof(int)) - 1)
        {
            sd_rules.mapset[n++] = atoi(p);
            while (*p && *p != '/') p++;
            if (*p == '/') p++;
        }
        sd_rules.mapset[n] = 0;
    }
}

void SD_RulesFromArgs(void)
{
    int i;

    SD_RulesDefaults();

    i = M_CheckParmWithArgs("-sdrules", 1);
    if (i > 0)
    {
        char *copy = M_StringDuplicate(myargv[i + 1]);
        char *item = copy;

        while (item && *item)
        {
            char *next = strchr(item, ',');
            char *eq;
            if (next) *next++ = '\0';
            eq = strchr(item, '=');
            if (eq)
            {
                *eq = '\0';
                SetRule(item, eq + 1);
            }
            item = next;
        }
        free(copy);
    }

    // a Chocolate Doom server's game: its own rules only (vanilla: the defaults are vanilla's),
    // never teams, CTF, mutators or any room rule, so its clients all play the same game
    if (M_CheckParm("-sdchoco") > 0)
    {
        SD_RulesDefaults();
    }
}

int SD_RulesPack(byte *buf, int max)
{
    int n = (int) sizeof(sd_rules);
    if (n > max) return 0;
    memcpy(buf, &sd_rules, n);   // all nodes run the same wasm build: same layout
    return n;
}

void SD_RulesUnpack(const byte *buf, int len)
{
    if (len == (int) sizeof(sd_rules))
    {
        memcpy(&sd_rules, buf, len);
    }
}
