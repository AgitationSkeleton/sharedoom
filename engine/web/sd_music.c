//
// [sharedoom] General MIDI music: songs go to the shell's SoundFont synthesizer
// (src/engine/music.js, SpessaSynth), which plays them in the page.
//
// Chosen with snd_musicdevice 8 (General MIDI), Options > Sound > Music synth.
// MUS lumps are converted to MIDI here, with Chocolate Doom's mus2mid, so the
// shell only ever sees standard MIDI files. Everything else (looping, pause,
// volume) is passed on as it comes from the sound code.
//

#include <stdlib.h>
#include <string.h>
#include <emscripten.h>

#include "doomtype.h"
#include "i_sound.h"
#include "memio.h"
#include "mus2mid.h"

enum
{
    MUS_INIT = 0,       // -> 1 if the shell's synthesizer is ready
    MUS_SHUTDOWN = 1,
    MUS_VOLUME = 2,     // arg: 0..127
    MUS_PAUSE = 3,
    MUS_RESUME = 4,
    MUS_PLAY = 5,       // data: a MIDI file, arg: looping
    MUS_STOP = 6,
    MUS_PLAYING = 7,    // -> 1 while a song plays
};

typedef struct
{
    byte *data;
    int len;
} web_song_t;

// Module.onMusic(cmd, bytes | null, arg) is set by src/engine/engine.js.
EM_JS(int, SD_MusicCall, (int cmd, const void *data, int len, int arg), {
    var f = Module.onMusic;
    if (!f) return 0;
    try {
        return f(cmd, data ? HEAPU8.slice(data, data + len) : null, arg) | 0;
    } catch (e) {
        console.warn("music:", e);
        return 0;
    }
});

static boolean WEB_Init(void)
{
    return SD_MusicCall(MUS_INIT, NULL, 0, 0) != 0;
}

static void WEB_Shutdown(void)
{
    SD_MusicCall(MUS_SHUTDOWN, NULL, 0, 0);
}

static void WEB_SetMusicVolume(int volume)
{
    SD_MusicCall(MUS_VOLUME, NULL, 0, volume);
}

static void WEB_PauseMusic(void)
{
    SD_MusicCall(MUS_PAUSE, NULL, 0, 0);
}

static void WEB_ResumeMusic(void)
{
    SD_MusicCall(MUS_RESUME, NULL, 0, 0);
}

static void *WEB_RegisterSong(void *data, int len)
{
    web_song_t *song;
    void *buf = NULL;
    size_t buf_len = 0;
    MEMFILE *in = NULL, *out = NULL;

    if (IsMid(data, len))
    {
        buf = data;
        buf_len = len;
    }
    else if (IsMus(data, len))
    {
        in = mem_fopen_read(data, len);
        out = mem_fopen_write();
        if (mus2mid(in, out))
        {
            mem_fclose(in);
            mem_fclose(out);
            return NULL;
        }
        mem_get_buf(out, &buf, &buf_len);
    }
    else
    {
        return NULL;
    }

    song = malloc(sizeof(*song));
    song->data = malloc(buf_len);
    song->len = (int) buf_len;
    memcpy(song->data, buf, buf_len);

    if (in != NULL)
    {
        mem_fclose(in);
        mem_fclose(out);
    }
    return song;
}

static void WEB_UnRegisterSong(void *handle)
{
    web_song_t *song = handle;

    if (song != NULL)
    {
        free(song->data);
        free(song);
    }
}

static void WEB_PlaySong(void *handle, boolean looping)
{
    web_song_t *song = handle;

    if (song != NULL)
    {
        SD_MusicCall(MUS_PLAY, song->data, song->len, looping ? 1 : 0);
    }
}

static void WEB_StopSong(void)
{
    SD_MusicCall(MUS_STOP, NULL, 0, 0);
}

static boolean WEB_MusicIsPlaying(void)
{
    return SD_MusicCall(MUS_PLAYING, NULL, 0, 0) != 0;
}

static const snddevice_t music_web_devices[] =
{
    SNDDEVICE_GENMIDI,
};

const music_module_t music_web_module =
{
    music_web_devices,
    arrlen(music_web_devices),
    WEB_Init,
    WEB_Shutdown,
    WEB_SetMusicVolume,
    WEB_PauseMusic,
    WEB_ResumeMusic,
    WEB_RegisterSong,
    WEB_UnRegisterSong,
    WEB_PlaySong,
    WEB_StopSong,
    WEB_MusicIsPlaying,
    NULL,  // Poll
};
