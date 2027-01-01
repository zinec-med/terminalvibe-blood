// What dictation needs from outside: the microphone, Vosk's library and ONNX Runtime. All of it is opened when somebody
// dictates, in a process of its own (hear.blood); the window never has it in memory.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/eventfd.h>
#include <sys/prctl.h>
#include <unistd.h>

enum { RATE = 16000, PART = 1024 };
static char why[600];
static int bad(const char *a, const char *b) { snprintf(why, sizeof why, "%s%s", a, b ? b : ""); return 0; }
static int64_t give(const char *s, uint8_t *b, uint64_t n) { uint64_t l = s ? strlen(s) : 0; if (l > n) l = n; if (l) memcpy(b, s, l); return (int64_t)l; }
int64_t tv_ear_why(uint8_t *b, uint64_t n) { int64_t l = give(why, b, n); why[0] = 0; return l; }

// ── The microphone: the sound server's own simple way in, else ALSA ──
typedef struct { int format; uint32_t rate; uint8_t channels; } Spec;
typedef struct { uint32_t max, target, pre, least, part; } Room;
static struct {
    void *p; int pulse;
    int (*read)(void *, void *, size_t, int *), (*flush)(void *, int *); void (*free)(void *);
    long (*readi)(void *, void *, unsigned long); int (*again)(void *, int, int), (*close)(void *);
} mic;
static int pulse(void) {
    void *l = dlopen("libpulse-simple.so.0", RTLD_NOW); if (!l) return 0;
    void *(*new)(const char *, const char *, int, const char *, const char *, const Spec *, const void *, const Room *, int *) = dlsym(l, "pa_simple_new");
    mic.read = dlsym(l, "pa_simple_read"); mic.flush = dlsym(l, "pa_simple_flush"); mic.free = dlsym(l, "pa_simple_free");
    if (!new || !mic.read || !mic.flush || !mic.free) return 0;
    Spec s = { 3, RATE, 1 }; uint32_t any = UINT32_MAX; Room r = { any, any, any, any, PART * 2 }; int e = 0;
    mic.p = new(NULL, "TerminalVibe", 2, NULL, "Dictation", &s, NULL, &r, &e); mic.pulse = 1; return mic.p != NULL;
}
static int alsa(void) {
    void *l = dlopen("libasound.so.2", RTLD_NOW); if (!l) return 0;
    int (*open)(void **, const char *, int, int) = dlsym(l, "snd_pcm_open"), (*set)(void *, int, int, unsigned, unsigned, int, unsigned) = dlsym(l, "snd_pcm_set_params");
    mic.readi = dlsym(l, "snd_pcm_readi"); mic.again = dlsym(l, "snd_pcm_recover"); mic.close = dlsym(l, "snd_pcm_close");
    if (!open || !set || !mic.readi || !mic.again || !mic.close) return 0;
    mic.pulse = 0; if (open(&mic.p, "default", 1, 0) < 0) { mic.p = NULL; return 0; }
    if (set(mic.p, 2, 3, 1, RATE, 1, 200000) < 0) { mic.close(mic.p); mic.p = NULL; return 0; }
    return 1;
}
static void mic_shut(void) { if (!mic.p) return; if (mic.pulse) mic.free(mic.p); else mic.close(mic.p); mic.p = NULL; }
int32_t tv_ear_open(void) { mic_shut(); return pulse() || alsa() ? 1 : bad("No microphone was found.", NULL); }
static int mic_read(int16_t *b) {
    if (mic.pulse) { int e = 0; return mic.read(mic.p, b, PART * 2, &e) >= 0; }
    for (int at = 0, off = 0; at < PART;) {
        long n = mic.readi(mic.p, b + at, (unsigned long)(PART - at));
        if (n > 0) { at += (int)n; off = 0; } else if (++off > 5 || (n < 0 && mic.again(mic.p, (int)n, 1) < 0)) return 0;
    }
    return 1;
}

// ── What it hears, in parts of 64 ms, for the one that understands it ──
typedef struct Bit { struct Bit *next; int on; int16_t s[PART]; } Bit;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static Bit *head, *tail; static Bit now;
static pthread_t ear; static int running, bell = -1; static volatile int stop, ended, lost; static uint32_t run_n;

static float root(float v) { float x = v > 1 ? v : 1; if (v <= 0) return 0; for (int i = 0; i < 24; i++) x = (x + v / x) / 2; return x; }
static void *listen_(void *none) {
    (void)none;
    // How loud a quiet microphone would be if it were a good one: by what is spoken, never by the noise between.
    float by = 1, floor_ = 0.01f; if (mic.pulse) { int e = 0; mic.flush(mic.p, &e); }
    while (!stop) {
        Bit *b = malloc(sizeof *b); if (!b || !mic_read(b->s)) { free(b); lost = 1; break; }
        float sum = 0; for (int i = 0; i < PART; i++) { float v = b->s[i] / 32768.0f; sum += v * v; }
        float r = root(sum / PART);
        floor_ = r < floor_ ? (r > 0.0013f ? r : 0.0013f) : floor_ * 1.002f;
        if (r > floor_ * 3) { float want = 0.12f / r; want = want < 1 ? 1 : want > 12 ? 12 : want; by += (want - by) * (want < by ? 0.5f : 0.06f); }
        float v = r * by * 3.2f; char l[96]; int n = snprintf(l, sizeof l, "{\"is\":\"level\",\"n\":%u,\"v\":%.3f}\n", run_n, (double)(v > 1 ? 1 : v));
        if (write(1, l, (size_t)n) < 0) break;
        b->on = r > floor_ * 3; b->next = NULL; uint64_t one = 1;
        pthread_mutex_lock(&lock); if (tail) tail->next = b; else head = b; tail = b; pthread_mutex_unlock(&lock);
        if (write(bell, &one, 8) < 0) break;
    }
    ended = 1; uint64_t one = 1; if (write(bell, &one, 8) < 0) {} return NULL;
}
/// It never outlives the app.
void tv_ear_begin(void) { prctl(PR_SET_PDEATHSIG, SIGKILL); signal(SIGPIPE, SIG_DFL); bell = eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC); }
void tv_ear_go(uint32_t n) { run_n = n; stop = ended = lost = 0; running = pthread_create(&ear, NULL, listen_, NULL) == 0; if (!running) ended = 1; }
void tv_ear_stop(void) { stop = 1; }
/// Ends it, and forgets what nobody took.
void tv_ear_end(void) {
    stop = 1; if (running) { pthread_join(ear, NULL); running = 0; } mic_shut();
    while (head) { Bit *b = head; head = b->next; free(b); } tail = NULL; ended = lost = 0;
}
/// 1: words came in. 2: sound did, or its end.
int32_t tv_ear_wait(int32_t ms) {
    struct pollfd p[2] = { { 0, POLLIN, 0 }, { bell, POLLIN, 0 } }; poll(p, 2, head || (ended && running) ? 0 : ms);
    uint64_t n; if (p[1].revents) { if (read(bell, &n, 8) < 0) {} }
    return (p[0].revents ? 1 : 0) | (head || (ended && running) ? 2 : 0);
}
int64_t tv_ear_words(uint8_t *b, uint64_t n) { return read(0, b, n); }
/// The next part. 0: there is none; 1: nobody speaks in it; 2: somebody does; 3: that was all; 4: the microphone is gone.
int32_t tv_ear_take(float *f, uint64_t n) {
    pthread_mutex_lock(&lock); Bit *b = head; if (b) { head = b->next; if (!head) tail = NULL; } pthread_mutex_unlock(&lock);
    if (!b) return ended ? (lost ? 4 : 3) : 0;
    now = *b; free(b); for (uint64_t i = 0; i < n && i < PART; i++) f[i] = now.s[i] / 32768.0f;
    return now.on ? 2 : 1;
}

// ── Vosk ──
static struct {
    void *lib, *model, *rec; char name[300];
    void *(*model_new)(const char *), *(*rec_new)(void *, float); void (*model_free)(void *), (*rec_free)(void *);
    int (*take)(void *, const int16_t *, int); const char *(*result)(void *), *(*partial)(void *), *(*last)(void *);
} vosk;
void tv_ear_vosk_free(void) { if (vosk.rec) vosk.rec_free(vosk.rec); if (vosk.model) vosk.model_free(vosk.model); vosk.rec = vosk.model = NULL; vosk.name[0] = 0; }
/// `words`: the library, the folder the model is in and its name there, each ended by a 0.
int32_t tv_ear_vosk(const uint8_t *words, uint64_t n) {
    (void)n; const char *at = (const char *)words, *dir = at + strlen(at) + 1, *name = dir + strlen(dir) + 1;
    if (!vosk.lib) {
        vosk.lib = dlopen(at, RTLD_NOW); if (!vosk.lib) return bad("The speech engine failed to load: ", dlerror());
        void (*quiet)(int) = dlsym(vosk.lib, "vosk_set_log_level"); if (quiet) quiet(-1);
        vosk.model_new = dlsym(vosk.lib, "vosk_model_new"); vosk.model_free = dlsym(vosk.lib, "vosk_model_free"); vosk.rec_new = dlsym(vosk.lib, "vosk_recognizer_new"); vosk.rec_free = dlsym(vosk.lib, "vosk_recognizer_free");
        vosk.take = dlsym(vosk.lib, "vosk_recognizer_accept_waveform_s"); vosk.result = dlsym(vosk.lib, "vosk_recognizer_result"); vosk.partial = dlsym(vosk.lib, "vosk_recognizer_partial_result"); vosk.last = dlsym(vosk.lib, "vosk_recognizer_final_result");
        if (!vosk.model_new || !vosk.model_free || !vosk.rec_new || !vosk.rec_free || !vosk.take || !vosk.result || !vosk.partial || !vosk.last) { dlclose(vosk.lib); vosk.lib = NULL; return bad("The speech engine failed to load.", NULL); }
    }
    if (vosk.rec) { vosk.rec_free(vosk.rec); vosk.rec = NULL; }
    if (!vosk.model || strcmp(vosk.name, name)) {
        tv_ear_vosk_free();
        // It opens files by names of one byte a letter: from inside their folder there is no "é" of a user's name in them.
        if (chdir(dir) || !(vosk.model = vosk.model_new(name))) return 0;
        snprintf(vosk.name, sizeof vosk.name, "%s", name);
    }
    vosk.rec = vosk.rec_new(vosk.model, (float)RATE); return vosk.rec ? 1 : bad("The speech engine failed to start.", NULL);
}
/// Hears the part that was taken last. 1: something was said to its end.
int32_t tv_ear_vosk_take(void) { return vosk.rec ? vosk.take(vosk.rec, now.s, PART) : 0; }
/// Its words, as JSON. 0: what was said to its end, 1: what is being said, 2: the rest.
int64_t tv_ear_vosk_said(int32_t what, uint8_t *b, uint64_t n) { return vosk.rec ? give(what == 0 ? vosk.result(vosk.rec) : what == 1 ? vosk.partial(vosk.rec) : vosk.last(vosk.rec), b, n) : 0; }

// ── ONNX Runtime, by the places its functions have in the table of them (that only ever grows) ──
enum { MESSAGE = 2, ENV = 3, SESSION = 7, RUN = 9, OPTIONS = 10, NO_PATTERN = 17, NO_ARENA = 19, LEVEL = 23, THREADS = 24, INPUTS = 30, OUTPUTS = 31, IN_TYPE = 33, IN_NAME = 36, OUT_NAME = 37, TENSOR = 49, DATA = 51, AS_TENSOR = 55, KIND = 60, RANK = 61, DIMS = 62, SHAPE = 65, CPU = 69, ALLOC = 78, FREE_STATUS = 93, FREE_SESSION = 95, FREE_VALUE = 96, FREE_TYPE = 98, FREE_SHAPE = 99 };
typedef struct { const void *(*api)(uint32_t); const char *(*version)(void); } Base;
static void *const *ort; static void *env, *cpu, *alloc;
static int no(void *st) { if (!st) return 0; bad("", ((const char *(*)(void *))ort[MESSAGE])(st)); ((void (*)(void *))ort[FREE_STATUS])(st); return 1; }
#define MOST 300
typedef struct { void *s; size_t ins, outs; char *in[MOST], *out[MOST]; int kind[MOST]; int64_t dims[MOST][4]; } Net;
static Net nets[2]; static void *heard, *kept[MOST]; static int have;
static void drop(void **v) { if (*v) ((void (*)(void *))ort[FREE_VALUE])(*v); *v = NULL; }
static void forget(void) { for (int i = 0; i < MOST; i++) if (kept[i]) drop(&kept[i]); have = 0; }
void tv_ear_net_free(void) {
    if (!ort) return;
    forget(); drop(&heard);
    for (int w = 0; w < 2; w++) { Net *t = &nets[w]; if (t->s) ((void (*)(void *))ort[FREE_SESSION])(t->s); for (size_t i = 0; i < t->ins; i++) free(t->in[i]); for (size_t i = 0; i < t->outs; i++) free(t->out[i]); memset(t, 0, sizeof *t); }
}
int32_t tv_ear_ort(const uint8_t *path, uint64_t n) {
    (void)n; if (ort) return 1;
    void *l = dlopen((const char *)path, RTLD_NOW); if (!l) return bad("The speech engine failed to load: ", dlerror());
    const Base *(*base)(void) = dlsym(l, "OrtGetApiBase"); const void *a = base ? base()->api(20) : NULL; if (!a) return bad("The speech engine is of another version.", NULL);
    ort = a;
    if (no(((void *(*)(int, const char *, void **))ort[ENV])(3, "tv", &env)) || no(((void *(*)(int, int, void **))ort[CPU])(1, 0, &cpu)) || no(((void *(*)(void **))ort[ALLOC])(&alloc))) { ort = NULL; return 0; }
    return 1;
}
/// Loads the half that listens (0) or the half that speaks (1).
int32_t tv_ear_net(int32_t which, const uint8_t *path, uint64_t n) {
    (void)n; Net *t = &nets[which & 1]; void *o = NULL; long cores = sysconf(_SC_NPROCESSORS_ONLN) / 2; int many = cores < 1 ? 1 : cores > 4 ? 4 : (int)cores;
    if (no(((void *(*)(void **))ort[OPTIONS])(&o))) return 0;
    // What it takes in memory matters more than the last few milliseconds.
    if (no(((void *(*)(void *, int))ort[THREADS])(o, many)) || no(((void *(*)(void *, int))ort[LEVEL])(o, 99)) || no(((void *(*)(void *))ort[NO_ARENA])(o)) || no(((void *(*)(void *))ort[NO_PATTERN])(o))) return 0;
    if (no(((void *(*)(void *, const char *, void *, void **))ort[SESSION])(env, (const char *)path, o, &t->s))) return 0;
    size_t ins = 0, outs = 0; if (no(((void *(*)(void *, size_t *))ort[INPUTS])(t->s, &ins)) || no(((void *(*)(void *, size_t *))ort[OUTPUTS])(t->s, &outs))) return 0;
    if (ins > MOST || outs > MOST) return bad("It has too many parts.", NULL);
    for (size_t i = 0; i < ins; i++) {
        char *s = NULL; if (no(((void *(*)(void *, size_t, void *, char **))ort[IN_NAME])(t->s, i, alloc, &s))) return 0; t->in[i] = strdup(s); t->ins = i + 1;
        void *ty = NULL; const void *in = NULL; size_t rank = 0; if (no(((void *(*)(void *, size_t, void **))ort[IN_TYPE])(t->s, i, &ty)) || no(((void *(*)(void *, const void **))ort[AS_TENSOR])(ty, &in))) return 0;
        if (in) { ((void *(*)(const void *, int *))ort[KIND])(in, &t->kind[i]); ((void *(*)(const void *, size_t *))ort[RANK])(in, &rank); if (rank == 4) ((void *(*)(const void *, int64_t *, size_t))ort[DIMS])(in, t->dims[i], 4); }
        ((void (*)(void *))ort[FREE_TYPE])(ty);
    }
    for (size_t i = 0; i < outs; i++) { char *s = NULL; if (no(((void *(*)(void *, size_t, void *, char **))ort[OUT_NAME])(t->s, i, alloc, &s))) return 0; t->out[i] = strdup(s); t->outs = i + 1; }
    if (which) { int pasts = 0; for (size_t i = 0; i < t->ins; i++) pasts += !strncmp(t->in[i], "past_key_values.", 16); if (!pasts) return bad("its decoder keeps nothing of what it said", NULL); }
    return 1;
}
static uint16_t half(float f) { uint32_t x; memcpy(&x, &f, 4); uint32_t s = x >> 16 & 0x8000; int e = (int)(x >> 23 & 255) - 112; uint32_t m = x & 0x7fffff; if (e <= 0) return (uint16_t)s; if (e > 30) return (uint16_t)(s | 0x7c00); return (uint16_t)(s | (uint32_t)e << 10 | m >> 13); }
static float whole(uint16_t h) { uint32_t s = (uint32_t)(h & 0x8000) << 16, e = h >> 10 & 31, m = h & 1023, x; if (!e) { float f = (float)m / 16777216.0f; return s ? -f : f; } x = s | (e == 31 ? 255u : e + 112) << 23 | m << 13; float f; memcpy(&f, &x, 4); return f; }
static void *tensor(void *data, size_t bytes, const int64_t *dims, size_t rank, int kind) { void *v = NULL; static char none[8]; if (no(((void *(*)(void *, void *, size_t, const int64_t *, size_t, int, void **))ort[TENSOR])(cpu, bytes ? data : none, bytes, dims, rank, kind, &v))) return NULL; return v; }
static int run(Net *t, void **in, void **out) { return !no(((void *(*)(void *, void *, const char *const *, void *const *, size_t, const char *const *, size_t, void **))ort[RUN])(t->s, NULL, (const char *const *)t->in, in, t->ins, (const char *const *)t->out, t->outs, out)); }
/// Hears the picture of a sound.
int32_t tv_ear_hear(const float *mel, uint64_t n, int32_t bands, int32_t frames) {
    Net *t = &nets[0]; if (!t->s || t->ins < 1) return bad("nothing is loaded", NULL);
    forget(); drop(&heard); int64_t d[3] = { 1, bands, frames }; uint16_t *h = NULL; void *v;
    if (t->kind[0] == 10) { h = malloc(n * 2); if (!h) return bad("out of memory", NULL); for (uint64_t i = 0; i < n; i++) h[i] = half(mel[i]); v = tensor(h, n * 2, d, 3, 10); } else v = tensor((void *)mel, n * 4, d, 3, 1);
    void *out[MOST] = { 0 }; int ok = 0; if (v) { void *in[MOST] = { v }; t->ins = 1; ok = run(t, in, out); drop(&v); } free(h);
    heard = out[0]; for (size_t i = 1; i < t->outs; i++) drop(&out[i]);
    return ok;
}
/// One step: these words in, how likely each of all words is next out. `heads`, `wide`: of what it keeps, where the model doesn't say. How many words there are, or -1.
int64_t tv_ear_step(const int32_t *ids, uint64_t n, int32_t fresh, int32_t heads, int32_t wide, float *to, uint64_t room) {
    Net *t = &nets[1]; if (!t->s || !heard) { bad("nothing is loaded", NULL); return -1; }
    if (fresh) forget();
    int64_t words[64], d[2] = { 1, (int64_t)(n > 64 ? 64 : n) }, one = 1; for (int64_t i = 0; i < d[1]; i++) words[i] = ids[i];
    uint8_t flag = have != 0; void *in[MOST] = { 0 }, *out[MOST] = { 0 }; int mine[MOST] = { 0 }; int64_t got = -1; int ok = 1;
    for (size_t i = 0; i < t->ins && ok; i++) {
        const char *w = t->in[i];
        if (!strcmp(w, "input_ids")) { in[i] = tensor(words, (size_t)d[1] * 8, d, 2, 7); mine[i] = 1; }
        else if (!strcmp(w, "encoder_hidden_states")) in[i] = heard;
        else if (!strcmp(w, "use_cache_branch")) { in[i] = tensor(&flag, 1, &one, 1, 9); mine[i] = 1; }
        else if (kept[i]) in[i] = kept[i];
        else if (!strncmp(w, "past_key_values.", 16)) { int64_t z[4] = { 1, t->dims[i][1] > 0 ? t->dims[i][1] : heads, 0, t->dims[i][3] > 0 ? t->dims[i][3] : wide }; in[i] = tensor(NULL, 0, z, 4, t->kind[i] ? t->kind[i] : 1); mine[i] = 1; }
        else { bad("it asks for ", w); ok = 0; }
        ok = ok && in[i];
    }
    ok = ok && run(t, in, out); for (size_t i = 0; i < t->ins; i++) if (mine[i]) drop(&in[i]);
    for (size_t o = 0; ok && o < t->outs; o++) {
        if (!strcmp(t->out[o], "logits")) {
            void *sh = NULL, *data = NULL; int kind = 1; size_t rank = 0; int64_t dims[4] = { 1, 1, 1, 1 };
            if (no(((void *(*)(void *, void **))ort[SHAPE])(out[o], &sh))) break;
            ((void *(*)(const void *, int *))ort[KIND])(sh, &kind); ((void *(*)(const void *, size_t *))ort[RANK])(sh, &rank);
            if (rank == 3) ((void *(*)(const void *, int64_t *, size_t))ort[DIMS])(sh, dims, rank);
            ((void (*)(void *))ort[FREE_SHAPE])(sh);
            if (rank != 3 || no(((void *(*)(void *, void **))ort[DATA])(out[o], &data))) break;
            int64_t all = dims[2], from = (dims[1] - 1) * all; for (int64_t i = 0; i < all && (uint64_t)i < room; i++) to[i] = kind == 10 ? whole(((uint16_t *)data)[from + i]) : ((float *)data)[from + i]; got = all;
        } else if (!strncmp(t->out[o], "present.", 8)) for (size_t i = 0; i < t->ins; i++) if (!strncmp(t->in[i], "past_key_values.", 16) && !strcmp(t->in[i] + 16, t->out[o] + 8)) {
            // What it heard stays as it was the first time: later steps don't give that again.
            if (!kept[i] || !strstr(t->in[i], "encoder")) { drop(&kept[i]); kept[i] = out[o]; out[o] = NULL; } break;
        }
    }
    for (size_t o = 0; o < t->outs; o++) drop(&out[o]);
    if (got >= 0) have = 1;
    return got;
}
