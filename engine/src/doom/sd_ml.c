//
// [sharedoom] The Master Levels for Doom II (sd_ml.h): the shell's PWAD says, per map, its
// music, sky, next and secret maps and how the game ends; this file applies it where Doom II's
// own rules (by map number) would otherwise decide.
//

#include <ctype.h>
#include <stdlib.h>
#include <string.h>

#include "doomdef.h"
#include "doomstat.h"
#include "d_englsh.h"
#include "d_main.h"
#include "f_finale.h"
#include "g_game.h"
#include "hu_stuff.h"
#include "i_swap.h"
#include "i_video.h"
#include "m_misc.h"
#include "sounds.h"
#include "v_video.h"
#include "w_wad.h"
#include "z_zone.h"
#include "sd_ml.h"

#define ML_MAPS 33

typedef struct
{
    boolean known;
    char name[64];
    char sky[9];
    char music[9];
    int next, secret;       // 1-based map numbers, 0: none
    int end;                // 0, ML_RETURN, ML_FINALE
    int text;               // the ending's text: 1 M1TEXT, 2 M2TEXT, 3 by the secret exit
    boolean tag666;
} mlmap_t;

enum { ML_RETURN = 1, ML_FINALE = 2 };

static int state = -1;            // -1 not read yet, 0 no Master Levels PWAD, 1 active
static int marker = -1;           // the SDMASTER lump
static mlmap_t maps[ML_MAPS + 1];
static int ending;                // the exit just taken ends the game (ML_RETURN / ML_FINALE)
static int ending_text;
static boolean in_finale;

// ---- the UMAPINFO lump (only the keys the shell writes) --------------------------------------

static const char *Token(const char **pp, char *tok, int max)
{
    const char *p = *pp;
    int n = 0;

    for (;;)
    {
        while (*p && (unsigned char) *p <= ' ')
            p++;
        if (p[0] == '/' && p[1] == '/')
            while (*p && *p != '\n') p++;
        else
            break;
    }
    if (!*p)
        return NULL;
    if (*p == '"')
    {
        for (p++; *p && *p != '"'; p++)
            if (n < max - 1) tok[n++] = *p;
        if (*p) p++;
    }
    else if (*p == '{' || *p == '}' || *p == '=' || *p == ',')
        tok[n++] = *p++;
    else
        while (*p && (unsigned char) *p > ' ' && !strchr("{}=\",", *p))
        {
            if (n < max - 1) tok[n++] = *p;
            p++;
        }
    tok[n] = '\0';
    *pp = p;
    return tok;
}

static int MapNum(const char *s)
{
    if (strncasecmp(s, "MAP", 3) || !isdigit((unsigned char) s[3]))
        return 0;
    return atoi(s + 3);
}

static void Parse(const char *text)
{
    char tok[96], key[32];
    const char *p = text;

    while (Token(&p, tok, sizeof(tok)))
    {
        mlmap_t *m;
        int n;

        if (strcasecmp(tok, "map") || !Token(&p, tok, sizeof(tok)))
            continue;
        n = MapNum(tok);
        if (n < 1 || n > ML_MAPS || !Token(&p, tok, sizeof(tok)) || tok[0] != '{')
            continue;
        m = &maps[n];
        memset(m, 0, sizeof(*m));
        m->known = true;
        while (Token(&p, key, sizeof(key)) && key[0] != '}')
        {
            if (!Token(&p, tok, sizeof(tok)) || tok[0] != '=' || !Token(&p, tok, sizeof(tok)))
                break;
            if (!strcasecmp(key, "levelname"))
                M_StringCopy(m->name, tok, sizeof(m->name));
            else if (!strcasecmp(key, "skytexture"))
                M_StringCopy(m->sky, tok, sizeof(m->sky));
            else if (!strcasecmp(key, "music"))
                M_StringCopy(m->music, tok, sizeof(m->music));
            else if (!strcasecmp(key, "next"))
                m->next = MapNum(tok);
            else if (!strcasecmp(key, "nextsecret"))
                m->secret = MapNum(tok);
            else if (!strcasecmp(key, "sd_end"))
                m->end = !strcasecmp(tok, "return") ? ML_RETURN : !strcasecmp(tok, "finale") ? ML_FINALE : 0;
            else if (!strcasecmp(key, "sd_text"))
                m->text = atoi(tok);
            else if (!strcasecmp(key, "sd_tag666"))
                m->tag666 = !strcasecmp(tok, "true");
        }
    }
}

boolean SD_ML_Active(void)
{
    if (state < 0)
    {
        state = 0;
        marker = W_CheckNumForName("SDMASTER");
        if (marker >= 0 && marker + 1 < (int) numlumps && !strncasecmp(lumpinfo[marker + 1]->name, "UMAPINFO", 8))
        {
            const int len = W_LumpLength(marker + 1);
            char *text = malloc(len + 1);

            W_ReadLump(marker + 1, text);
            text[len] = '\0';
            Parse(text);
            free(text);
            state = 1;
        }
    }
    return state == 1;
}

static const mlmap_t *Map(int map)
{
    if (!SD_ML_Active() || map < 1 || map > ML_MAPS || !maps[map].known)
        return NULL;
    return &maps[map];
}

const char *SD_ML_Sky(int map)
{
    const mlmap_t *m = Map(map);

    return m && m->sky[0] ? m->sky : NULL;
}

int SD_ML_MusicNum(int map)
{
    const mlmap_t *m = Map(map);
    int i, lump;

    if (!m || strncasecmp(m->music, "D_", 2) || (lump = W_CheckNumForName(m->music)) < 0)
        return -1;
    for (i = mus_None + 1; i < NUMMUSIC; i++)
    {
        if (S_music[i].name && !strcasecmp(S_music[i].name, m->music + 2))
        {
            S_music[i].lumpnum = lump;
            return i;
        }
    }
    return -1;
}

boolean SD_ML_MusicOk(int musicnum)
{
    return SD_ML_Active() && musicnum > mus_None && musicnum < NUMMUSIC && S_music[musicnum].lumpnum > 0;
}

boolean SD_ML_Completed(boolean secret, int *next)
{
    const mlmap_t *m = Map(gamemap);

    ending = 0;
    in_finale = false;
    if (!m)
        return false;
    if (secret && m->secret)
        *next = m->secret - 1;
    else if (m->next)
        *next = m->next - 1;
    else
    {
        // no next map: the game ends after this intermission (one level: back to the menu)
        ending = m->end ? m->end : ML_RETURN;
        ending_text = m->text;
        *next = gamemap - 1;
    }
    return true;
}

boolean SD_ML_Ending(void)
{
    return SD_ML_Active() && ending != 0;
}

boolean SD_ML_WorldDone(void)
{
    if (!SD_ML_Active() || !Map(gamemap))
        return false;
    if (ending == ML_RETURN && !netgame)
    {
        ending = 0;
        D_StartTitle();         // (the shell sees the title loop and opens its menu again)
        return true;
    }
    if (ending)
    {
        in_finale = true;
        F_StartFinale();
    }
    // (otherwise on to the next map: none of Doom II's text screens by map number)
    return true;
}

const char *SD_ML_FinaleText(void)
{
    if (!in_finale)
        return NULL;
    if (ending_text == 2 || (ending_text == 3 && players[consoleplayer].didsecret))
        return M2TEXT;
    return M1TEXT;
}

boolean SD_ML_Cast(void)
{
    return in_finale && SD_ML_Active();
}

int SD_ML_Tag666(void)
{
    const mlmap_t *m;

    if (!SD_ML_Active())
        return -1;
    m = Map(gamemap);
    return m && m->tag666;
}

const char *SD_ML_TextName(int map0)
{
    const mlmap_t *m = Map(map0 + 1);
    char pic[9];
    int lump;

    if (!m || !m->name[0])
        return NULL;
    M_snprintf(pic, sizeof(pic), "CWILV%2.2d", map0);
    lump = W_CheckNumForName(pic);
    if (lump >= 0 && lumpinfo[lump]->wad_file == lumpinfo[marker]->wad_file)
        return NULL;        // (the PWAD's own picture)
    return m->name;
}

void SD_ML_DrawText(int y, const char *text)
{
    const char *s;
    int w = 0, x;

    for (s = text; *s; s++)
    {
        const int c = toupper((unsigned char) *s) - HU_FONTSTART;
        w += (c < 0 || c >= HU_FONTSIZE) ? 4 : SHORT(hu_font[c]->width);
    }
    x = (ORIGWIDTH - w) / 2;
    for (s = text; *s; s++)
    {
        const int c = toupper((unsigned char) *s) - HU_FONTSTART;

        if (c < 0 || c >= HU_FONTSIZE)
        {
            x += 4;
            continue;
        }
        V_DrawPatch(x, y, hu_font[c]);
        x += SHORT(hu_font[c]->width);
    }
}

// ---- tests ---------------------------------------------------------------------------------------

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#include "r_data.h"
#include "r_sky.h"

extern int S_SD_PlayingLump(void);

// "<active> <gamestate> <gamemap> <sky texture number> <music lump> <ending> <finale>"
EMSCRIPTEN_KEEPALIVE const char *sharedoom_ml_status(void)
{
    static char out[96];
    const int lump = S_SD_PlayingLump();
    char mus[9] = "-";

    if (lump >= 0 && lump < (int) numlumps)
        M_StringCopy(mus, lumpinfo[lump]->name, sizeof(mus));
    M_snprintf(out, sizeof(out), "%d %d %d %d %.8s %d %d", SD_ML_Active(), gamestate, gamemap, skytexture, mus, ending, in_finale);
    return out;
}

// Tests only: a texture's number (-1 if none), to compare with the sky's.
EMSCRIPTEN_KEEPALIVE int sharedoom_ml_texnum(const char *name)
{
    return R_CheckTextureNumForName(name);
}

// Tests only: leave the level by its secret exit.
EMSCRIPTEN_KEEPALIVE int sharedoom_test_secret_exit(void)
{
    if (gamestate != GS_LEVEL || demoplayback)
        return 0;
    G_SecretExitLevel();
    return 1;
}
#endif
