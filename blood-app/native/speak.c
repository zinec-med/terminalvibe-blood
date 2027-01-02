// Reading aloud with NeuTTS, in a process of its own: its library and the sound output are opened there and nowhere else.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define RATE 24000u
#define CHUNK (RATE / 12)
#define MOST 380 // About half a minute waits to be heard, and no more is made before some of that is gone.

static char why[512];
static int bad(const char *a, const char *b) { snprintf(why, sizeof why, "%s%s", a, b ? b : ""); return -1; }
int64_t tv_say_why(uint8_t *b, uint64_t n) { size_t l = strlen(why); if (l > n) l = n; memcpy(b, why, l); return (int64_t)l; }

// ── The loudspeaker: the sound server's own simple way, else ALSA ──
static void *pulse, *alsa;
static int (*pa_write)(void *, const void *, size_t, int *);
static int (*pa_drain)(void *, int *);
static long (*pcm_write)(void *, const void *, unsigned long);
static int (*pcm_again)(void *, int, int);
static int (*pcm_drain)(void *);

static int out_open(void) {
    void *l = dlopen("libpulse-simple.so.0", RTLD_NOW);
    if (l) {
        typedef struct { int format; uint32_t rate; uint8_t channels; } Spec;
        typedef struct { uint32_t max, target, pre, least, part; } Room;
        void *(*make)(const char *, const char *, int, const char *, const char *, const Spec *, const void *, const Room *, int *) = dlsym(l, "pa_simple_new");
        *(void **)&pa_write = dlsym(l, "pa_simple_write");
        *(void **)&pa_drain = dlsym(l, "pa_simple_drain");
        int e = 0;
        Spec s = {3, RATE, 1};
        Room r = {UINT32_MAX, RATE / 2, UINT32_MAX, UINT32_MAX, UINT32_MAX};
        if (make && pa_write && pa_drain) pulse = make(NULL, "TerminalVibe", 1, NULL, "Reading aloud", &s, NULL, &r, &e);
        if (pulse) return 0;
    }
    l = dlopen("libasound.so.2", RTLD_NOW);
    if (l) {
        int (*open)(void **, const char *, int, int) = dlsym(l, "snd_pcm_open");
        int (*set)(void *, int, int, unsigned, unsigned, int, unsigned) = dlsym(l, "snd_pcm_set_params");
        *(void **)&pcm_write = dlsym(l, "snd_pcm_writei");
        *(void **)&pcm_again = dlsym(l, "snd_pcm_recover");
        *(void **)&pcm_drain = dlsym(l, "snd_pcm_drain");
        void *p = NULL;
        if (open && set && pcm_write && pcm_again && pcm_drain && open(&p, "default", 0, 0) >= 0 && set(p, 2, 3, 1, RATE, 1, 250000) >= 0) { alsa = p; return 0; }
    }
    return -1;
}
static int out_put(const int16_t *b, size_t n) {
    if (pulse) { int e = 0; return pa_write(pulse, b, n * 2, &e) < 0 ? -1 : 0; }
    size_t at = 0;
    int wrong = 0;
    while (at < n) {
        long w = pcm_write(alsa, b + at, n - at);
        if (w > 0) { at += (size_t)w; wrong = 0; }
        else if (++wrong > 5 || (w < 0 && pcm_again(alsa, (int)w, 1) < 0)) return -1;
    }
    return 0;
}

// ── What is made waits here until it is heard ──
typedef struct Part { struct Part *next; size_t n; int16_t s[]; } Part;
static Part *first, *last;
static int held, done, deaf;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t more = PTHREAD_COND_INITIALIZER, room = PTHREAD_COND_INITIALIZER;
static pthread_t player;
static const char *lost;

static void *play(void *x) {
    (void)x;
    int open = 0;
    for (;;) {
        pthread_mutex_lock(&lock);
        while (!first && !done) pthread_cond_wait(&more, &lock);
        Part *p = first;
        if (p) { first = p->next; if (!first) last = NULL; held--; pthread_cond_signal(&room); }
        pthread_mutex_unlock(&lock);
        if (!p) break;
        if (!open) {
            if (out_open()) { lost = "No loudspeaker was found."; free(p); break; }
            open = 1;
            // A loudspeaker that wakes up may swallow the first moment: that is of silence.
            static const int16_t still[CHUNK];
            for (int i = 0; i < 2; i++) out_put(still, CHUNK);
        }
        int r = out_put(p->s, p->n);
        free(p);
        if (r) { lost = "The sound output went away."; break; }
    }
    if (open && !lost) {
        if (pulse) { int e = 0; pa_drain(pulse, &e); } else pcm_drain(alsa);
    }
    pthread_mutex_lock(&lock);
    deaf = 1;
    pthread_cond_signal(&room);
    pthread_mutex_unlock(&lock);
    return NULL;
}
// Some more of it is made. 0: no more, nobody hears it.
static int made(const float *s, size_t n, void *x) {
    (void)x;
    for (size_t at = 0; at < n; at += CHUNK) {
        size_t k = n - at < CHUNK ? n - at : CHUNK;
        Part *p = malloc(sizeof *p + k * 2);
        if (!p) return 0;
        p->next = NULL; p->n = k;
        for (size_t i = 0; i < k; i++) { float v = s[at + i]; v = v > 1 ? 1 : v < -1 ? -1 : v; p->s[i] = (int16_t)(v * 32767.0f); }
        pthread_mutex_lock(&lock);
        while (held >= MOST && !deaf) pthread_cond_wait(&room, &lock);
        if (deaf) { pthread_mutex_unlock(&lock); free(p); return 0; }
        if (last) last->next = p; else first = p;
        last = p; held++;
        pthread_cond_signal(&more);
        pthread_mutex_unlock(&lock);
    }
    return 1;
}

// ── The engine, as in its neutts.h ──
typedef struct { int threads; const char *data; int neural; int telemetry; int later[4]; } Options;
static const char *(*last_error)(void);
static int (*synthesize)(void *, void *, const char *, const char *, uint64_t, int (*)(const float *, size_t, void *), void *, void **);
static void *model, *who;
static char tongue[8];

static int ok(int s) {
    if (!s) return 0;
    const char *p = last_error ? last_error() : NULL;
    if (p) return bad(p, NULL);
    return bad("The voice engine failed.", NULL);
}
// `words`: the folder, the voice's file, what is said in it, the language, the two parts of the model; each ended by a zero.
int32_t tv_say_open(const uint8_t *words, uint64_t n) {
    const char *w[6];
    int k = 0;
    for (uint64_t i = 0; i < n && k < 6; i += strlen((const char *)words + i) + 1) w[k++] = (const char *)words + i;
    if (k < 6) return bad("That voice isn't here.", NULL);
    // Before its library is there, and with no other thread yet: it counts how it is used, and that is nobody's business.
    setenv("NEUTTS_TELEMETRY", "0", 1);
    setenv("DO_NOT_TRACK", "1", 1);
    // It gets names inside its own folder only.
    if (chdir(w[0])) return bad("That voice isn't here.", NULL);
    void *l = dlopen("./libneutts.so", RTLD_NOW);
    if (!l) return bad("The voice engine failed to load: ", dlerror());
    Options (*standard)(void) = dlsym(l, "neutts_options_default");
    int (*open)(const char *, const char *, const Options *, void **) = dlsym(l, "neutts_model_open");
    int (*voiced)(void *, const char *, const char *, const char *, void **) = dlsym(l, "neutts_voice_open");
    *(void **)&synthesize = dlsym(l, "neutts_synthesize_stream");
    *(void **)&last_error = dlsym(l, "neutts_last_error");
    if (!standard || !open || !voiced || !synthesize) return bad("The voice engine failed to load: ", "it isn't the one expected.");
    Options o = standard();
    o.data = "neutts-data";
    o.telemetry = 0;
    snprintf(tongue, sizeof tongue, "%s", w[3]);
    if (ok(open(w[4], w[5], &o, &model)) || ok(voiced(model, w[1], w[2], tongue, &who))) return -1;
    if (pthread_create(&player, NULL, play, NULL)) return bad("The voice engine failed.", NULL);
    return 0;
}
int32_t tv_say_piece(const uint8_t *t, uint64_t n) {
    char *s = strndup((const char *)t, n);
    if (!s) return bad("The voice engine failed.", NULL);
    int r = ok(synthesize(model, who, s, tongue, 0, made, NULL, NULL));
    free(s);
    return r;
}
// Waits until all is heard. (Closing the model takes a while, and the end of this process does it as well.)
int32_t tv_say_close(void) {
    pthread_mutex_lock(&lock);
    done = 1;
    pthread_cond_signal(&more);
    pthread_mutex_unlock(&lock);
    pthread_join(player, NULL);
    return lost ? bad(lost, NULL) : 0;
}
