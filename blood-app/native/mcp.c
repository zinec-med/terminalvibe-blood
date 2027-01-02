// What the tools server (`terminalvibe mcp-tools`) needs besides: waiting on several things at once, and asking the app.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

// Waits until one of the descriptors named in `list` ("0 7 9") has something, or `ms` have gone by (-1: no limit).
// 1: the first of them does.
int32_t tv_mcp_wait(const uint8_t *list, uint64_t len, int32_t ms) {
    struct pollfd p[64];
    int n = 0, v = -1;
    for (uint64_t i = 0; i <= len && n < 64; i++) {
        if (i < len && list[i] >= '0' && list[i] <= '9') v = (v < 0 ? 0 : v * 10) + (list[i] - '0');
        else if (v >= 0) { p[n].fd = v; p[n].events = POLLIN; p[n].revents = 0; n++; v = -1; }
    }
    if (poll(p, n, ms) <= 0) return 0;
    return n > 0 && p[0].revents ? 1 : 0;
}

// Sends a request to a server on this computer; the descriptor its answer comes on, or -1.
int32_t tv_mcp_ask(int32_t port, const uint8_t *b, uint64_t n) {
    int fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return -1;
    struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons((uint16_t)port) };
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (connect(fd, (struct sockaddr *)&a, sizeof a) != 0) { close(fd); return -1; }
    for (uint64_t at = 0; at < n;) {
        ssize_t w = send(fd, b + at, n - at, MSG_NOSIGNAL);
        if (w < 0 && errno == EINTR) continue;
        if (w <= 0) { close(fd); return -1; }
        at += (uint64_t)w;
    }
    fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
    return fd;
}

// Where this program is.
int64_t tv_mcp_exe(uint8_t *b, uint64_t n) { return readlink("/proc/self/exe", (char *)b, n); }

// A subagent that is to go, with all it started.
void tv_mcp_kill(int32_t pid) { if (pid > 1 && kill(-pid, SIGTERM) != 0) kill(pid, SIGTERM); }
