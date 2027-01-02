// Terminals that go on while the app is closed. When it closes it hands each to a small process of its own, which
// holds it and what it prints, and gives it back to the next start. While the app runs there is no such process.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

enum { GIVE = 1, TAKE, IDS, END, MOST = 4 << 20, HELD = 256 };
typedef struct { uint32_t op; int32_t pid, cols, rows, state; uint32_t len; char id[64]; } Msg;
typedef struct { Msg m; int fd; uint8_t *text; size_t n, cap; } Held;

static uint8_t *taken;
static size_t taken_n;

static void word(char *to, size_t cap, const uint8_t *b, uint64_t n) { size_t l = n < cap - 1 ? n : cap - 1; memcpy(to, b, l); to[l] = 0; }
static int all_out(int s, const void *b, size_t n) {
    const uint8_t *p = b;
    while (n) { ssize_t w = send(s, p, n, MSG_NOSIGNAL); if (w < 0 && errno == EINTR) continue; if (w <= 0) return 0; p += w; n -= w; }
    return 1;
}
static int all_in(int s, void *b, size_t n) {
    uint8_t *p = b;
    while (n) { ssize_t r = recv(s, p, n, 0); if (r < 0 && errno == EINTR) continue; if (r <= 0) return 0; p += r; n -= r; }
    return 1;
}
// A message, and with it a copy of a descriptor.
static int put(int s, const Msg *m, int fd) {
    struct iovec v = { (void *)m, sizeof *m };
    union { char b[CMSG_SPACE(sizeof(int))]; struct cmsghdr h; } c;
    struct msghdr h = { .msg_iov = &v, .msg_iovlen = 1 };
    if (fd >= 0) {
        memset(&c, 0, sizeof c); h.msg_control = c.b; h.msg_controllen = sizeof c.b;
        struct cmsghdr *x = CMSG_FIRSTHDR(&h); x->cmsg_level = SOL_SOCKET; x->cmsg_type = SCM_RIGHTS; x->cmsg_len = CMSG_LEN(sizeof(int)); memcpy(CMSG_DATA(x), &fd, sizeof fd);
    }
    ssize_t w; do w = sendmsg(s, &h, MSG_NOSIGNAL); while (w < 0 && errno == EINTR);
    return w == (ssize_t)sizeof *m;
}
static int got(int s, Msg *m, int *fd) {
    struct iovec v = { m, sizeof *m };
    union { char b[CMSG_SPACE(sizeof(int))]; struct cmsghdr h; } c;
    struct msghdr h = { .msg_iov = &v, .msg_iovlen = 1, .msg_control = c.b, .msg_controllen = sizeof c.b };
    *fd = -1;
    ssize_t r; do r = recvmsg(s, &h, MSG_CMSG_CLOEXEC | MSG_WAITALL); while (r < 0 && errno == EINTR);
    if (r < 0) return 0;
    for (struct cmsghdr *x = CMSG_FIRSTHDR(&h); x; x = CMSG_NXTHDR(&h, x)) if (x->cmsg_level == SOL_SOCKET && x->cmsg_type == SCM_RIGHTS) memcpy(fd, CMSG_DATA(x), sizeof *fd);
    m->id[sizeof m->id - 1] = 0;
    return r == (ssize_t)sizeof *m;
}
static int address(struct sockaddr_un *a, const char *path) {
    memset(a, 0, sizeof *a); a->sun_family = AF_UNIX;
    if (strlen(path) >= sizeof a->sun_path) return 0;
    strcpy(a->sun_path, path);
    return 1;
}
static int call(const char *path) {
    struct sockaddr_un a; if (!address(&a, path)) return -1;
    int s = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0); if (s < 0) return -1;
    if (connect(s, (struct sockaddr *)&a, sizeof a)) { close(s); return -1; }
    struct timeval t = { 5, 0 }; setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &t, sizeof t); setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, &t, sizeof t);
    return s;
}
static void nap(long ms) { struct timespec t = { ms / 1000, ms % 1000 * 1000000 }; nanosleep(&t, 0); }

// ── The keeper ──

// The oldest goes when it is too much, up to the end of a line.
static void heard(Held *h, const uint8_t *b, size_t n) {
    if (h->n + n > MOST) {
        size_t cut = h->n + n - MOST / 2; if (cut > h->n) cut = h->n;
        uint8_t *nl = memchr(h->text + cut, '\n', h->n - cut); if (nl) cut = nl - h->text + 1;
        memmove(h->text, h->text + cut, h->n - cut); h->n -= cut;
    }
    if (h->n + n > h->cap) { size_t cap = (h->n + n) * 2; uint8_t *t = realloc(h->text, cap); if (!t) return; h->text = t; h->cap = cap; }
    memcpy(h->text + h->n, b, n); h->n += n;
}
static void drop(Held *l, int *n, int i) { if (l[i].fd >= 0) close(l[i].fd); free(l[i].text); l[i] = l[--*n]; }
// Hang up, as closing a terminal window does.
static void hang(int pid) { if (pid > 1) { kill(-pid, SIGHUP); kill(pid, SIGHUP); } }

void tv_keep_run(const uint8_t *p, uint64_t pn) {
    char path[200]; word(path, sizeof path, p, pn);
    // Nothing of the app that started it stays open here.
    if (syscall(SYS_close_range, 3u, ~0u, 0u)) for (int i = 3; i < 4096; i++) close(i);
    signal(SIGHUP, SIG_IGN); signal(SIGPIPE, SIG_IGN); signal(SIGINT, SIG_IGN);
    struct sockaddr_un a; if (!address(&a, path)) return;
    int door = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0); if (door < 0) return;
    unlink(path); umask(077);
    if (bind(door, (struct sockaddr *)&a, sizeof a) || listen(door, 16)) return;
    static Held l[HELD]; int n = 0; time_t until = time(0) + 10;
    for (;;) {
        struct pollfd f[HELD + 1]; f[0] = (struct pollfd){ door, POLLIN, 0 };
        for (int i = 0; i < n; i++) f[i + 1] = (struct pollfd){ l[i].m.state ? -1 : l[i].fd, POLLIN, 0 };
        int k = n;
        if (poll(f, k + 1, n ? -1 : 1000) < 0) continue;
        for (int i = 0; i < k; i++) if (f[i + 1].revents) {
            uint8_t b[1 << 16]; ssize_t r = read(l[i].fd, b, sizeof b);
            if (r > 0) heard(&l[i], b, r); else if (!(r < 0 && (errno == EAGAIN || errno == EINTR))) l[i].m.state = 1;
        }
        if (f[0].revents & POLLIN) {
            int s = accept4(door, 0, 0, SOCK_CLOEXEC); if (s < 0) continue;
            struct timeval t = { 5, 0 }; setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &t, sizeof t); setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, &t, sizeof t);
            Msg m; int fd;
            if (got(s, &m, &fd)) {
                int at = -1; for (int i = 0; i < n; i++) if (!strcmp(l[i].m.id, m.id)) at = i;
                if (m.op == GIVE && fd >= 0 && m.len <= (1u << 30)) {
                    uint8_t *text = malloc(m.len ? m.len : 1);
                    if (text && all_in(s, text, m.len) && (at >= 0 || n < HELD)) {
                        if (at >= 0) drop(l, &n, at);
                        l[n] = (Held){ m, fd, text, m.len, m.len ? m.len : 1 }; l[n].m.state = 0; n++; fd = -1; text = 0;
                        Msg ok = { .op = GIVE }; put(s, &ok, -1);
                    }
                    free(text);
                } else if (m.op == TAKE) {
                    Msg o = { .op = TAKE, .state = -1 };
                    if (at >= 0) { o = l[at].m; o.op = TAKE; o.len = l[at].n; }
                    if (put(s, &o, at >= 0 && !o.state ? l[at].fd : -1) && at >= 0 && all_out(s, l[at].text, l[at].n)) drop(l, &n, at);
                } else if (m.op == IDS) {
                    Msg o = { .op = IDS }; for (int i = 0; i < n; i++) o.len += strlen(l[i].m.id) + 1;
                    if (put(s, &o, -1)) for (int i = 0; i < n; i++) { all_out(s, l[i].m.id, strlen(l[i].m.id)); all_out(s, "\n", 1); }
                } else if (m.op == END) {
                    if (at >= 0) { if (!l[at].m.state) hang(l[at].m.pid); drop(l, &n, at); }
                    Msg ok = { .op = END }; put(s, &ok, -1);
                }
            }
            if (fd >= 0) close(fd);
            close(s); until = time(0) + 2;
        }
        if (!n && time(0) > until) break;
    }
    unlink(path);
}

// ── The app's side ──

// The keeper that is there, or a new one.
static int keeper(const char *path) {
    int s = call(path); if (s >= 0) return s;
    unlink(path);
    extern char **environ;
    char *argv[] = { "terminalvibe", "pty-keep", (char *)path, 0 };
    posix_spawn_file_actions_t f; posix_spawnattr_t at; posix_spawn_file_actions_init(&f); posix_spawnattr_init(&at);
    posix_spawn_file_actions_addopen(&f, 0, "/dev/null", O_RDWR, 0); posix_spawn_file_actions_adddup2(&f, 0, 1); posix_spawn_file_actions_adddup2(&f, 0, 2);
    sigset_t none; sigemptyset(&none); posix_spawnattr_setsigmask(&at, &none);
    posix_spawnattr_setflags(&at, POSIX_SPAWN_SETSID | POSIX_SPAWN_SETSIGMASK);
    char own[4096]; ssize_t k = readlink("/proc/self/exe", own, sizeof own - 1); if (k <= 0) return -1; own[k] = 0;
    pid_t pid; int bad = posix_spawn(&pid, "/proc/self/exe", &f, &at, argv, environ);
    posix_spawn_file_actions_destroy(&f); posix_spawnattr_destroy(&at);
    if (bad) return -1;
    for (int i = 0; i < 500; i++) { nap(10); s = call(path); if (s >= 0) return s; }
    return -1;
}
int32_t tv_keep_give(const uint8_t *p, uint64_t pn, const uint8_t *id, uint64_t in, int32_t fd, int32_t pid, int32_t cols, int32_t rows, const uint8_t *text, uint64_t n) {
    char path[200]; word(path, sizeof path, p, pn);
    int s = keeper(path); if (s < 0) return 0;
    Msg m = { .op = GIVE, .pid = pid, .cols = cols, .rows = rows, .len = n }; word(m.id, sizeof m.id, id, in);
    Msg o; int none; int ok = put(s, &m, fd) && all_out(s, text, n) && got(s, &o, &none);
    close(s);
    return ok;
}
// The descriptor of one that goes on; -2: it ended meanwhile; -1: not held. What it showed and said since is then there.
int32_t tv_keep_take(const uint8_t *p, uint64_t pn, const uint8_t *id, uint64_t in, int32_t *pid, int32_t *cols, int32_t *rows, int32_t *len) {
    char path[200]; word(path, sizeof path, p, pn);
    *len = 0;
    int s = call(path); if (s < 0) return -1;
    Msg m = { .op = TAKE }; word(m.id, sizeof m.id, id, in);
    Msg o; int fd = -1; int out = -1;
    if (put(s, &m, -1) && got(s, &o, &fd) && o.state >= 0) {
        free(taken); taken = malloc(o.len ? o.len : 1); taken_n = 0;
        if (taken && all_in(s, taken, o.len)) { taken_n = o.len; *pid = o.pid; *cols = o.cols; *rows = o.rows; *len = o.len; out = o.state || fd < 0 ? -2 : fd; }
    }
    if (out < 0 && fd >= 0) close(fd);
    if (out >= 0) fcntl(out, F_SETFL, fcntl(out, F_GETFL) | O_NONBLOCK);
    close(s);
    return out;
}
void tv_keep_text(uint8_t *b, uint64_t n) { if (taken) memcpy(b, taken, n < taken_n ? n : taken_n); free(taken); taken = 0; taken_n = 0; }
// The ids of what is held, a line each.
int32_t tv_keep_ids(const uint8_t *p, uint64_t pn, uint8_t *b, uint64_t n) {
    char path[200]; word(path, sizeof path, p, pn);
    int s = call(path); if (s < 0) return 0;
    Msg m = { .op = IDS }, o; int fd; int out = 0;
    if (put(s, &m, -1) && got(s, &o, &fd) && o.len <= n && all_in(s, b, o.len)) out = o.len;
    close(s);
    return out;
}
void tv_keep_forget(const uint8_t *p, uint64_t pn, const uint8_t *id, uint64_t in) {
    char path[200]; word(path, sizeof path, p, pn);
    int s = call(path); if (s < 0) return;
    Msg m = { .op = END }, o; word(m.id, sizeof m.id, id, in); int fd;
    if (put(s, &m, -1)) got(s, &o, &fd);
    close(s);
}
// One that was taken back: how much was read, 0 nothing, -1 it has ended.
int32_t tv_keep_read(int32_t fd, uint8_t *b, uint64_t n) {
    ssize_t r = read(fd, b, n);
    if (r > 0) return r;
    return r < 0 && (errno == EAGAIN || errno == EINTR) ? 0 : -1;
}
void tv_keep_write(int32_t fd, const uint8_t *b, uint64_t n) {
    while (n) {
        ssize_t w = write(fd, b, n);
        if (w > 0) { b += w; n -= w; continue; }
        if (w < 0 && errno == EINTR) continue;
        struct pollfd f = { fd, POLLOUT, 0 };
        if (w < 0 && errno == EAGAIN && poll(&f, 1, 2000) > 0) continue;
        return;
    }
}
// `again`: a program that fills the screen draws it anew when its size changes.
void tv_keep_size(int32_t fd, int32_t cols, int32_t rows, int32_t again) {
    struct winsize z = { .ws_row = rows, .ws_col = cols };
    if (again && rows > 2) { z.ws_row = rows - 1; ioctl(fd, TIOCSWINSZ, &z); nap(80); z.ws_row = rows; }
    ioctl(fd, TIOCSWINSZ, &z);
}
void tv_keep_kill(int32_t fd, int32_t pid) { hang(pid); close(fd); if (pid > 1) { nap(30); kill(-pid, SIGKILL); } }
// The app ends without closing the terminals it handed on.
void tv_keep_exit(void) { _exit(0); }
