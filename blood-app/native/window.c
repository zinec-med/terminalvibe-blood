// The window, on X11 (or XWayland): made, painted into and listened to with nothing between. What it shows is sent as it
// is, and only the rows that changed, so there is no second picture of it here and no graphics card's driver in memory.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <poll.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <time.h>
#include <sys/uio.h>
#include <unistd.h>
#include <locale.h>
#include <malloc.h>
#include <xcb/xcb.h>
#include <xcb/randr.h>
#include <xcb/xcbext.h>
#define explicit explicit_
#include <xcb/xkb.h>
#undef explicit
#include <xkbcommon/xkbcommon.h>
#include <xkbcommon/xkbcommon-compose.h>
#include <xkbcommon/xkbcommon-x11.h>

enum { DOWN = 1, MOVE, UP, LEAVE, WHEEL, KEY, MODS, TEXT, FOCUS, BLUR, SIZE, CLOSE, FILES, OVER, PAGE };
typedef struct { int32_t kind, x, y, mods, a, b; char *text; } Event;

static xcb_connection_t *C;
static xcb_screen_t *S;
static xcb_window_t W;
static xcb_gcontext_t G;
static int width, height, top_w, top_h;
static float scale = 1;
static bool shown;
static uint64_t *rows; // of every row that is shown: what stands for its pixels
static int rows_n, rows_w;
static Event *events;
static size_t ev_at, ev_n, ev_cap;
static uint32_t stamp; // of the last thing the user did
static int press_button, press_count, press_x, press_y, root_x, root_y;
static uint32_t press_time;
static struct { xcb_atom_t protocols, delete, ping, state, max_v, max_h, hidden, active, moveresize, change, hints, pid, name, utf8, icon, clipboard, targets, incr, plain, text, got, attention, stamp, xrm,
    dnd_aware, dnd_enter, dnd_position, dnd_status, dnd_leave, dnd_drop, dnd_finished, dnd_selection, dnd_copy, dnd_uris, png, jpeg, bmp, gnome; } A;
static xcb_window_t typed_w; // the page that is typed in
static xcb_window_t keys_w; // it has the keyboard while the app does: from the window itself, keys would go to the page under the mouse

static int64_t now_ms(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000ll + t.tv_nsec / 1000000; }
static Event *push(int kind) {
    if (ev_at > 0 && ev_at == ev_n) ev_at = ev_n = 0;
    if (ev_n == ev_cap) {
        size_t cap = ev_cap ? ev_cap * 2 : 32;
        Event *e = realloc(events, cap * sizeof *e);
        if (!e) abort();
        events = e; ev_cap = cap;
    }
    Event *e = &events[ev_n++];
    memset(e, 0, sizeof *e);
    e->kind = kind;
    return e;
}

// ── Keys ──
static struct xkb_context *K;
static struct xkb_keymap *map;
static struct xkb_state *keys;
static struct xkb_compose_state *compose;
static bool compose_tried;
static uint8_t xkb_event;

static void new_map(void) {
    int32_t d = xkb_x11_get_core_keyboard_device_id(C);
    struct xkb_keymap *m = d < 0 ? NULL : xkb_x11_keymap_new_from_device(K, C, d, XKB_KEYMAP_COMPILE_NO_FLAGS);
    struct xkb_state *s = m ? xkb_x11_state_new_from_device(m, C, d) : NULL;
    if (!s) { xkb_keymap_unref(m); return; }
    xkb_state_unref(keys); xkb_keymap_unref(map);
    map = m; keys = s;
}
static void keyboard(void) {
    K = xkb_context_new(XKB_CONTEXT_NO_FLAGS);
    if (!K || !xkb_x11_setup_xkb_extension(C, XKB_X11_MIN_MAJOR_XKB_VERSION, XKB_X11_MIN_MINOR_XKB_VERSION, XKB_X11_SETUP_XKB_EXTENSION_NO_FLAGS, NULL, NULL, &xkb_event, NULL)) return;
    uint16_t what = XCB_XKB_EVENT_TYPE_NEW_KEYBOARD_NOTIFY | XCB_XKB_EVENT_TYPE_MAP_NOTIFY | XCB_XKB_EVENT_TYPE_STATE_NOTIFY, parts = 0xff;
    xcb_xkb_select_events(C, XCB_XKB_ID_USE_CORE_KBD, what, 0, what, parts, parts, NULL);
    new_map();
}
static int held(void) {
    if (!keys) return 0;
    int m = 0;
    if (xkb_state_mod_name_is_active(keys, XKB_MOD_NAME_CTRL, XKB_STATE_MODS_EFFECTIVE) > 0) m |= 1;
    if (xkb_state_mod_name_is_active(keys, XKB_MOD_NAME_SHIFT, XKB_STATE_MODS_EFFECTIVE) > 0) m |= 2;
    if (xkb_state_mod_name_is_active(keys, XKB_MOD_NAME_ALT, XKB_STATE_MODS_EFFECTIVE) > 0) m |= 4;
    if (xkb_state_mod_name_is_active(keys, XKB_MOD_NAME_LOGO, XKB_STATE_MODS_EFFECTIVE) > 0) m |= 8;
    return m;
}
// Above 0x110000: keys without a letter.
static int named(xkb_keysym_t s) {
    enum { N = 0x110000 };
    if (s >= XKB_KEY_F1 && s <= XKB_KEY_F24) return N + 100 + (int)(s - XKB_KEY_F1) + 1;
    switch (s) {
        case XKB_KEY_Tab: case XKB_KEY_ISO_Left_Tab: case XKB_KEY_KP_Tab: return N + 1;
        case XKB_KEY_Return: case XKB_KEY_KP_Enter: return N + 2;
        case XKB_KEY_Escape: return N + 3;
        case XKB_KEY_BackSpace: return N + 4;
        case XKB_KEY_space: case XKB_KEY_KP_Space: return N + 5;
        case XKB_KEY_Insert: case XKB_KEY_KP_Insert: return N + 6;
        case XKB_KEY_Delete: case XKB_KEY_KP_Delete: return N + 7;
        case XKB_KEY_Home: case XKB_KEY_KP_Home: return N + 8;
        case XKB_KEY_End: case XKB_KEY_KP_End: return N + 9;
        case XKB_KEY_Page_Up: case XKB_KEY_KP_Page_Up: return N + 10;
        case XKB_KEY_Page_Down: case XKB_KEY_KP_Page_Down: return N + 11;
        case XKB_KEY_Left: case XKB_KEY_KP_Left: return N + 12;
        case XKB_KEY_Right: case XKB_KEY_KP_Right: return N + 13;
        case XKB_KEY_Up: case XKB_KEY_KP_Up: return N + 14;
        case XKB_KEY_Down: case XKB_KEY_KP_Down: return N + 15;
        default: return 0;
    }
}
static uint32_t bare(xkb_keycode_t k, xkb_layout_index_t lay) {
    const xkb_keysym_t *l;
    return xkb_keymap_key_get_syms_by_level(map, k, lay, 0, &l) == 1 ? xkb_keysym_to_utf32(l[0]) : 0;
}
// The letter of a shortcut: the key's own, without Shift. Where it isn't a Latin one, that of another layout.
static uint32_t of_shortcut(xkb_keycode_t k) {
    xkb_layout_index_t lay = xkb_state_key_get_layout(keys, k);
    uint32_t c = lay == XKB_LAYOUT_INVALID ? 0 : bare(k, lay);
    if (c > 32 && c < 127) return c;
    for (xkb_layout_index_t i = 0; i < xkb_keymap_num_layouts_for_key(map, k); i++) { uint32_t o = bare(k, i); if (o > 32 && o < 127) return o; }
    static const char us[] = "\0\0" "1234567890-=\0\0qwertyuiop[]\0\0asdfghjkl;'`\0\\zxcvbnm,./";
    // (On a French keyboard the row of digits has letters with accents: those stand for the digits.)
    uint32_t o = k >= 8 && k - 8 < sizeof us - 1 ? (uint32_t)us[k - 8] : 0;
    return o ? o : c;
}
static void text(const char *t, int mods) {
    if (!t[0] || ((unsigned char)t[0] < 32 && !t[1]) || t[0] == 127) return;
    Event *e = push(TEXT); e->mods = mods; e->text = strdup(t);
}
static void key(xkb_keycode_t k) {
    if (!keys) return;
    xkb_keysym_t s = xkb_state_key_get_one_sym(keys, k);
    int mods = held();
    if (!(mods & 13)) {
        bool dead = (s >= 0xfe50 && s <= 0xfe8d) || s == XKB_KEY_Multi_key;
        if (dead && !compose_tried) { // read only once there is such a key: it is large
            compose_tried = true;
            const char *l = setlocale(LC_CTYPE, NULL);
            struct xkb_compose_table *t = NULL;
            if (l && strcmp(l, "C") && strcmp(l, "POSIX")) t = xkb_compose_table_new_from_locale(K, l, XKB_COMPOSE_COMPILE_NO_FLAGS);
            if (!t) t = xkb_compose_table_new_from_locale(K, "en_US.UTF-8", XKB_COMPOSE_COMPILE_NO_FLAGS);
            if (t) compose = xkb_compose_state_new(t, XKB_COMPOSE_STATE_NO_FLAGS);
            xkb_compose_table_unref(t);
        }
        if (compose && xkb_compose_state_feed(compose, s) == XKB_COMPOSE_FEED_ACCEPTED) {
            enum xkb_compose_status c = xkb_compose_state_get_status(compose);
            if (c == XKB_COMPOSE_COMPOSING) return;
            if (c == XKB_COMPOSE_COMPOSED) {
                char t[64];
                xkb_compose_state_get_utf8(compose, t, sizeof t);
                xkb_compose_state_reset(compose);
                text(t, mods);
                return;
            }
            if (c == XKB_COMPOSE_CANCELLED) { xkb_compose_state_reset(compose); return; }
        }
        if (dead) return;
    }
    int n = named(s);
    if (!n && (mods & 9)) n = (int)of_shortcut(k);
    else if (!n && (mods & 4)) { n = (int)xkb_state_key_get_utf32(keys, k); if (n <= 32 || n >= 127) n = (int)of_shortcut(k); }
    if (n) { Event *e = push(KEY); e->a = n; e->mods = mods; return; }
    if (mods & 13) return;
    char t[64];
    if (xkb_state_key_get_utf8(keys, k, t, sizeof t) > 0) text(t, mods);
}

// ── Copied text ──
// [0]: what was copied; [1]: what was marked, for the middle button.
static struct { char *t; size_t n; bool own, png, file; } clips[2];
static char *came; static size_t came_n; static bool came_over, came_parts;
static int dnd_x, dnd_y; static xcb_window_t dnd_from; static bool dnd_files;

static xcb_atom_t selection(int p) { return p ? XCB_ATOM_PRIMARY : A.clipboard; }
// A copied file is kept as its path; others ask for it as a list of addresses.
static size_t file_address(const char *path, char *out) {
    static const char hex[] = "0123456789ABCDEF";
    size_t n = 7;
    memcpy(out, "file://", 7);
    for (const unsigned char *c = (const unsigned char *)path; *c; c++) {
        if (isalnum(*c) || strchr("/-._~", *c)) out[n++] = (char)*c;
        else { out[n++] = '%'; out[n++] = hex[*c >> 4]; out[n++] = hex[*c & 15]; }
    }
    out[n] = 0;
    return n;
}
static void serve(const xcb_selection_request_event_t *r) {
    xcb_selection_notify_event_t n = {.response_type = XCB_SELECTION_NOTIFY, .time = r->time, .requestor = r->requestor, .selection = r->selection, .target = r->target};
    int p = r->selection == XCB_ATOM_PRIMARY;
    xcb_atom_t to = r->property ? r->property : r->target;
    if (clips[p].own && clips[p].t) {
        bool words = r->target == A.utf8 || r->target == A.plain || r->target == A.text || r->target == XCB_ATOM_STRING;
        if (clips[p].file && (r->target == A.dnd_uris || r->target == A.gnome)) {
            char *o = malloc(clips[p].n * 3 + 24);
            xcb_atom_t got = XCB_ATOM_NONE;
            if (o) {
                size_t n;
                if (r->target == A.gnome) { memcpy(o, "copy\n", 5); n = 5 + file_address(clips[p].t, o + 5); }
                else { n = file_address(clips[p].t, o); o[n++] = '\r'; o[n++] = '\n'; }
                xcb_change_property(C, XCB_PROP_MODE_REPLACE, r->requestor, to, r->target, 8, (uint32_t)n, o);
                got = to;
                free(o);
            }
            n.property = got;
        } else if (clips[p].file && r->target == A.targets) {
            xcb_atom_t l[] = {A.targets, A.dnd_uris, A.gnome, A.utf8, A.plain};
            xcb_change_property(C, XCB_PROP_MODE_REPLACE, r->requestor, to, XCB_ATOM_ATOM, 32, 5, l);
            n.property = to;
        } else if (r->target == A.targets) {
            xcb_atom_t l[] = {A.targets, A.utf8, A.plain, A.text, XCB_ATOM_STRING}, pic[] = {A.targets, A.png};
            xcb_change_property(C, XCB_PROP_MODE_REPLACE, r->requestor, to, XCB_ATOM_ATOM, 32, clips[p].png ? 2 : 5, clips[p].png ? pic : l);
            n.property = to;
        } else if (clips[p].png ? r->target == A.png : words) {
            size_t most = (size_t)xcb_get_maximum_request_length(C) * 4 - 64;
            if (clips[p].n <= most) {
                xcb_change_property(C, XCB_PROP_MODE_REPLACE, r->requestor, to, r->target == A.text ? A.utf8 : r->target, 8, (uint32_t)clips[p].n, clips[p].t);
                n.property = to;
            }
        }
    }
    xcb_send_event(C, 0, r->requestor, 0, (const char *)&n);
}
static bool take_part(void) {
    xcb_get_property_reply_t *r = xcb_get_property_reply(C, xcb_get_property(C, 1, W, A.got, XCB_GET_PROPERTY_TYPE_ANY, 0, 0x1fffffff), NULL);
    if (!r) return false;
    bool more = false;
    if (r->type == A.incr) { came_parts = true; more = true; } else {
        int n = xcb_get_property_value_length(r);
        char *t = n > 0 ? realloc(came, came_n + (size_t)n + 1) : NULL;
        if (t) { came = t; memcpy(came + came_n, xcb_get_property_value(r), (size_t)n); came_n += (size_t)n; came[came_n] = 0; more = came_parts; }
    }
    free(r);
    return more;
}

// ── What happens ──
static void client(const char *type, xcb_atom_t t, xcb_window_t to, uint32_t a, uint32_t b, uint32_t c, uint32_t d, uint32_t f) {
    (void)type;
    xcb_client_message_event_t e = {.response_type = XCB_CLIENT_MESSAGE, .format = 32, .window = to == S->root ? W : to, .type = t};
    uint32_t v[5] = {a, b, c, d, f};
    memcpy(e.data.data32, v, sizeof v);
    xcb_send_event(C, 0, to, to == S->root ? XCB_EVENT_MASK_SUBSTRUCTURE_NOTIFY | XCB_EVENT_MASK_SUBSTRUCTURE_REDIRECT : 0, (const char *)&e);
    xcb_flush(C);
}
static void message(const xcb_client_message_event_t *m) {
    const uint32_t *d = m->data.data32;
    if (m->type == A.protocols && d[0] == A.delete) push(CLOSE);
    else if (m->type == A.protocols && d[0] == A.ping) {
        xcb_client_message_event_t e = *m;
        e.window = S->root;
        xcb_send_event(C, 0, S->root, XCB_EVENT_MASK_SUBSTRUCTURE_NOTIFY | XCB_EVENT_MASK_SUBSTRUCTURE_REDIRECT, (const char *)&e);
    } else if (m->type == A.dnd_enter) {
        dnd_from = d[0]; dnd_files = d[2] == A.dnd_uris || d[3] == A.dnd_uris || d[4] == A.dnd_uris;
        if (!dnd_files && d[1] & 1) {
            xcb_atom_t l = 0;
            xcb_intern_atom_reply_t *i = xcb_intern_atom_reply(C, xcb_intern_atom(C, 0, 12, "XdndTypeList"), NULL);
            if (i) l = i->atom;
            free(i);
            xcb_get_property_reply_t *r = xcb_get_property_reply(C, xcb_get_property(C, 0, dnd_from, l, XCB_ATOM_ATOM, 0, 256), NULL);
            if (r) for (int j = 0; j < xcb_get_property_value_length(r) / 4; j++) dnd_files |= ((xcb_atom_t *)xcb_get_property_value(r))[j] == A.dnd_uris;
            free(r);
        }
    } else if (m->type == A.dnd_position) {
        xcb_translate_coordinates_reply_t *t = xcb_translate_coordinates_reply(C, xcb_translate_coordinates(C, S->root, W, (int16_t)(d[2] >> 16), (int16_t)(d[2] & 0xffff)), NULL);
        if (t) { dnd_x = t->dst_x; dnd_y = t->dst_y; }
        free(t);
        client("", A.dnd_status, d[0], W, dnd_files, 0, 0, dnd_files ? A.dnd_copy : 0);
        if (dnd_files) { Event *e = push(OVER); e->a = 1; e->x = dnd_x; e->y = dnd_y; }
    } else if (m->type == A.dnd_leave) push(OVER);
    else if (m->type == A.dnd_drop) {
        if (dnd_files) xcb_convert_selection(C, W, A.dnd_selection, A.dnd_uris, A.got, d[2]);
        else client("", A.dnd_finished, d[0], W, 0, 0, 0, 0);
    }
}
static int hexed(char c) { return c >= '0' && c <= '9' ? c - '0' : (c | 32) >= 'a' && (c | 32) <= 'f' ? (c | 32) - 'a' + 10 : -1; }
// The paths of a list of addresses, a line each; `out` has room for as much as came. Where they end.
static char *paths(char *list, char *o) {
    for (char *l = strtok(list, "\r\n"); l; l = strtok(NULL, "\r\n")) {
        if (strncmp(l, "file://", 7)) continue;
        l = strchr(l + 7, '/');
        if (!l) continue;
        for (; *l; l++) { if (*l == '%' && hexed(l[1]) >= 0 && hexed(l[2]) >= 0) { *o++ = (char)(hexed(l[1]) << 4 | hexed(l[2])); l += 2; } else *o++ = *l; }
        *o++ = '\n';
    }
    *o = 0;
    return o;
}
// The list of files that were let go here: their paths, a line each.
static void files(void) {
    came_n = 0; came_parts = false;
    if (take_part() || !came_n) { client("", A.dnd_finished, dnd_from, W, 0, 0, 0, 0); push(OVER); return; }
    char *out = malloc(came_n + 2);
    if (!out) return;
    paths(came, out);
    free(came); came = NULL; came_n = 0;
    client("", A.dnd_finished, dnd_from, W, 1, A.dnd_copy, 0, 0);
    push(OVER);
    Event *e = push(FILES); e->text = out; e->x = dnd_x; e->y = dnd_y;
}
static void sized(int w, int h) {
    if (w == width && h == height) return;
    width = w; height = h;
    for (size_t i = ev_at; i < ev_n; i++) if (events[i].kind == SIZE) { events[i].a = w; events[i].b = h; return; }
    Event *e = push(SIZE); e->a = w; e->b = h;
}
static void forget_rows(int y, int h) { for (int i = y < 0 ? 0 : y; i < y + h && i < rows_n; i++) rows[i] = 0; }
static bool stale; // some of what was sent is gone: to be sent again
// ── A browser's windows ──
// Chromium draws its pages in windows of its own, as in any browser: as soon as it makes one, and before anybody sees it, it goes
// into a hidden one of ours, and from there into the page's place. Nothing is copied. Which window shows which page it only tells by
// their sizes, so each one that waits has a width no other has.
typedef struct { xcb_window_t w; int wide; int64_t at; bool small; } Guest;
static Guest guests[64];
static int guests_n;
static xcb_window_t park;
static uint32_t web_pid, wides;
static xcb_atom_t full_screen;
static xcb_extension_t SHAPE = {"SHAPE", 0}, RES = {"X-Resource", 0};
static unsigned raw(xcb_extension_t *x, uint8_t op, bool quiet, void *head, size_t hn, const void *more, size_t mn) {
    xcb_protocol_request_t q = {2, x, op, quiet};
    struct iovec v[4] = {{0}, {0}, {head, hn}, {(void *)more, mn}};
    return xcb_send_request(C, quiet ? 0 : XCB_REQUEST_CHECKED, v + 2, &q);
}
static bool key_waits;
static uint32_t key_time;
// The key that was typed in a page is the app's (or, without this, the page's).
static void key_done(bool mine) { if (key_waits) { xcb_allow_events(C, mine ? XCB_ALLOW_ASYNC_KEYBOARD : XCB_ALLOW_REPLAY_KEYBOARD, key_time); key_waits = false; xcb_flush(C); } }
void tv_win_mine(void) { key_done(true); }
static bool comes_from(uint32_t p, uint32_t of) {
    for (int i = 0; i < 8 && p > 1; i++) {
        if (p == of) return true;
        char n[40], t[512];
        snprintf(n, sizeof n, "/proc/%u/stat", p);
        FILE *f = fopen(n, "r");
        if (!f) return false;
        size_t k = fread(t, 1, sizeof t - 1, f);
        fclose(f);
        t[k] = 0;
        char *e = strrchr(t, ')');
        if (!e || sscanf(e + 1, " %*c %u", &p) != 1) return false;
    }
    return false;
}
static uint32_t whose(xcb_window_t w) {
    struct { uint8_t a, b; uint16_t len; uint32_t n, client, mask; } q = {0, 0, 0, 1, w, 2};
    xcb_generic_reply_t *r = xcb_wait_for_reply(C, raw(&RES, 4, false, &q, sizeof q, NULL, 0), NULL);
    uint32_t p = 0, *v = (void *)r;
    if (r && r->length >= 4 && v[2] > 0 && v[10] >= 4) p = v[11];
    free(r);
    return p;
}
static void fit(xcb_window_t w, int x, int y, int wide, int high) {
    uint32_t v[] = {(uint32_t)x, (uint32_t)y, (uint32_t)(wide < 1 ? 1 : wide), (uint32_t)(high < 1 ? 1 : high)};
    xcb_configure_window(C, w, XCB_CONFIG_WINDOW_X | XCB_CONFIG_WINDOW_Y | XCB_CONFIG_WINDOW_WIDTH | XCB_CONFIG_WINDOW_HEIGHT, v);
}
static void take_in(Guest *g) {
    // Not a window of its own any more: no window manager is asked when it is shown.
    xcb_reparent_window(C, g->w, park, 0, 0);
    g->small = false; g->at = now_ms(); g->wide = 520 + (int)(wides++ % 40) * 14;
    push(PAGE);
}
static void web_made(const xcb_create_notify_event_t *e) {
    if (!web_pid || e->parent != S->root || e->override_redirect || (e->width <= 60 && e->x <= -5000) || guests_n == 64 || !comes_from(whose(e->window), web_pid)) return;
    uint32_t v[] = {1, XCB_EVENT_MASK_STRUCTURE_NOTIFY};
    xcb_change_window_attributes(C, e->window, XCB_CW_OVERRIDE_REDIRECT | XCB_CW_EVENT_MASK, v);
    Guest *g = &guests[guests_n++];
    *g = (Guest){e->window, 0, 0, true};
    // Some are tiny at first, and some stay so and are never seen.
    if (e->width > 60 && e->height > 40) take_in(g);
}
static void web_sized(const xcb_configure_notify_event_t *e) {
    if (e->width > 60 && e->height > 40) for (int i = 0; i < guests_n; i++) if (guests[i].w == e->window && guests[i].small) take_in(&guests[i]);
}
static void web_gone(xcb_window_t w) { for (int i = 0; i < guests_n; i++) if (guests[i].w == w) guests[i--] = guests[--guests_n]; }
// A click in a page is the browser's, but the app must hear of it: it passes by here first. The window manager gives the keyboard to
// the whole window on a click; the page has it back before the click reaches it.
static void page_press(const xcb_button_press_event_t *e) {
    xcb_window_t w = e->event;
    for (int i = 0; i < 5; i++) {
        xcb_query_tree_reply_t *r = xcb_query_tree_reply(C, xcb_query_tree(C, w), NULL);
        int n = r ? xcb_query_tree_children_length(r) : 0;
        if (n) w = xcb_query_tree_children(r)[n - 1];
        free(r);
        if (!n) break;
    }
    if (w != e->event) xcb_set_input_focus(C, XCB_INPUT_FOCUS_PARENT, w, e->time);
    xcb_allow_events(C, XCB_ALLOW_REPLAY_POINTER, e->time);
    xcb_flush(C);
    Event *p = push(PAGE); p->a = (int32_t)e->event; p->b = e->detail;
}
// From now on windows of this program are caught; 0: no more.
void tv_win_web(int32_t pid) {
    web_pid = (uint32_t)pid; guests_n = 0;
    if (!pid || park) return;
    static const char n[] = "_NET_WM_STATE_FULLSCREEN";
    xcb_intern_atom_reply_t *r = xcb_intern_atom_reply(C, xcb_intern_atom(C, 0, sizeof n - 1, n), NULL);
    if (r) full_screen = r->atom;
    free(r);
    uint32_t one = 1, sub = XCB_EVENT_MASK_SUBSTRUCTURE_NOTIFY, typed = XCB_EVENT_MASK_KEY_PRESS | XCB_EVENT_MASK_KEY_RELEASE;
    park = xcb_generate_id(C);
    xcb_create_window(C, XCB_COPY_FROM_PARENT, park, S->root, -100, -100, 10, 10, 0, XCB_WINDOW_CLASS_INPUT_OUTPUT, XCB_COPY_FROM_PARENT, XCB_CW_OVERRIDE_REDIRECT, &one);
    xcb_change_window_attributes(C, S->root, XCB_CW_EVENT_MASK, &sub);
    keys_w = xcb_generate_id(C);
    xcb_create_window(C, XCB_COPY_FROM_PARENT, keys_w, W, -2, -2, 1, 1, 0, XCB_WINDOW_CLASS_INPUT_OUTPUT, XCB_COPY_FROM_PARENT, XCB_CW_EVENT_MASK, &typed);
    xcb_map_window(C, keys_w);
    xcb_get_input_focus_reply_t *f = xcb_get_input_focus_reply(C, xcb_get_input_focus(C), NULL);
    if (f && f->focus == W) xcb_set_input_focus(C, XCB_INPUT_FOCUS_PARENT, keys_w, XCB_CURRENT_TIME);
    free(f);
    xcb_flush(C);
}
// Those that wait to be claimed: each window and the width it was given.
int32_t tv_win_caught(int32_t *out, uint64_t n) {
    int k = 0;
    for (int i = 0; i < guests_n; i++) if (!guests[i].small && (uint64_t)k * 2 + 1 < n) {
        out[k * 2] = (int32_t)guests[i].w; out[k * 2 + 1] = guests[i].wide; k++;
        fit(guests[i].w, 0, 0, guests[i].wide, 300);
    }
    xcb_flush(C);
    return k;
}
// One that a page was not found for (a window to print, say) is the user's to see.
int32_t tv_win_others(void) {
    int left = 0;
    for (int i = 0; i < guests_n; i++) {
        if (guests[i].small) continue;
        if (now_ms() - guests[i].at < 900) { left++; continue; }
        xcb_window_t w = guests[i].w; uint32_t no = 0;
        xcb_get_window_attributes_reply_t *a = xcb_get_window_attributes_reply(C, xcb_get_window_attributes(C, w), NULL);
        xcb_unmap_window(C, w); xcb_reparent_window(C, w, S->root, 200, 120);
        xcb_change_window_attributes(C, w, XCB_CW_OVERRIDE_REDIRECT, &no);
        if (a && a->map_state != XCB_MAP_STATE_UNMAPPED) xcb_map_window(C, w);
        free(a);
        guests[i--] = guests[--guests_n];
    }
    xcb_flush(C);
    return left;
}
// A place for a page in the window.
int32_t tv_win_slot(void) {
    xcb_window_t w = xcb_generate_id(C);
    // What was there stays to be seen until the page has drawn: no background.
    uint32_t v = XCB_GRAVITY_NORTH_WEST;
    xcb_create_window(C, XCB_COPY_FROM_PARENT, w, W, 0, 0, 800, 600, 0, XCB_WINDOW_CLASS_INPUT_OUTPUT, XCB_COPY_FROM_PARENT, XCB_CW_BIT_GRAVITY, &v);
    static const uint8_t b[] = {1, 2, 3, 8, 9};
    for (int i = 0; i < 5; i++) xcb_grab_button(C, 1, w, XCB_EVENT_MASK_BUTTON_PRESS, XCB_GRAB_MODE_SYNC, XCB_GRAB_MODE_ASYNC, 0, 0, b[i], XCB_MOD_MASK_ANY);
    // Keys with Ctrl, Alt or the system key, and those with an F: they may be the app's.
    for (int m = 0; m < 64; m++) {
        int held = (m & 1 ? XCB_MOD_MASK_CONTROL : 0) | (m & 2 ? XCB_MOD_MASK_1 : 0) | (m & 4 ? XCB_MOD_MASK_4 : 0);
        if (held) xcb_grab_key(C, 1, w, (uint16_t)(held | (m & 8 ? XCB_MOD_MASK_SHIFT : 0) | (m & 16 ? XCB_MOD_MASK_LOCK : 0) | (m & 32 ? XCB_MOD_MASK_2 : 0)), XCB_GRAB_ANY, XCB_GRAB_MODE_ASYNC, XCB_GRAB_MODE_SYNC);
    }
    for (xcb_keycode_t k = 67; k < 97; k++) if (k < 77 || k > 94) xcb_grab_key(C, 1, w, XCB_MOD_MASK_ANY, k, XCB_GRAB_MODE_ASYNC, XCB_GRAB_MODE_SYNC);
    return (int32_t)w;
}
// Where the mouse is now, whoever's window it is over.
void tv_win_mouse(int32_t *x, int32_t *y) { xcb_query_pointer_reply_t *r = xcb_query_pointer_reply(C, xcb_query_pointer(C, W), NULL); if (r) { *x = r->win_x; *y = r->win_y; } free(r); }
// Chromium draws nothing in a window that says it is hidden.
static void awake(xcb_window_t w, bool on) { xcb_atom_t l[] = {full_screen, A.hidden}; xcb_change_property(C, XCB_PROP_MODE_REPLACE, w, A.state, XCB_ATOM_ATOM, 32, on ? 1 : 2, l); }
// The browser's window is this page's from now on.
void tv_win_adopt(int32_t slot, int32_t child, int32_t w, int32_t h, int32_t on) {
    web_gone((xcb_window_t)child);
    xcb_reparent_window(C, (xcb_window_t)child, (xcb_window_t)slot, 0, 0);
    awake((xcb_window_t)child, on); fit((xcb_window_t)child, 0, 0, w, h);
    xcb_flush(C);
}
// Where it is, and whether it is seen. `deaf`: the mouse there is the app's.
void tv_win_place(int32_t slot, int32_t child, int32_t x, int32_t y, int32_t w, int32_t h, int32_t on) {
    if (on) {
        uint32_t top = XCB_STACK_MODE_ABOVE;
        fit((xcb_window_t)slot, x, y, w, h);
        if (child) { fit((xcb_window_t)child, 0, 0, w, h); awake((xcb_window_t)child, true); }
        xcb_configure_window(C, (xcb_window_t)slot, XCB_CONFIG_WINDOW_STACK_MODE, &top);
        xcb_map_window(C, (xcb_window_t)slot);
    } else {
        xcb_unmap_window(C, (xcb_window_t)slot);
        if (child) awake((xcb_window_t)child, false);
    }
    xcb_flush(C);
}
// What of it is not its own: `holes` are x, y, width, height and how round, each. One sees what is painted beneath there.
void tv_win_cut(int32_t slot, int32_t w, int32_t h, const int32_t *holes, uint64_t n, int32_t deaf) {
    struct { uint8_t a, b; uint16_t len; uint8_t op, kind, order, none; uint32_t to; int16_t x, y; } q = {0, 0, 0, 0, 0, 0, 0, (uint32_t)slot, 0, 0};
    struct { uint8_t a, b; uint16_t len; uint8_t op, kind; uint16_t none; uint32_t to; int16_t x, y; uint32_t from; } m = {0, 0, 0, 0, 0, 0, (uint32_t)slot, 0, 0, 0};
    if (n < 5) raw(&SHAPE, 2, true, &m, sizeof m, NULL, 0);
    else {
        // Row by row what is left, and rows that are alike as one.
        xcb_rectangle_t l[2048], row[32]; int k = 0, same = 0, last = 0;
        for (int y = 0; y < h && k < 2000; y++) {
            int rn = 0, x = 0;
            while (x < w && rn < 32) {
                int stop = w, next = w;
                for (uint64_t i = 0; i + 4 < n; i += 5) {
                    const int32_t *o = holes + i;
                    int d = y - o[1], r = o[4];
                    if (d < 0 || d >= o[3]) continue;
                    int e = d < r ? r - d : d >= o[3] - r ? d - (o[3] - r) + 1 : 0, in = 0; // a row in the round part begins later
                    while (e && in < r && (r - in) * (r - in) + (e - 1) * (e - 1) > r * r) in++;
                    int a = o[0] + in, b = o[0] + o[2] - in;
                    if (a <= x && b > x) { stop = x; next = b; break; }
                    if (a > x && a < stop) { stop = a; next = b; }
                }
                if (stop > x) row[rn++] = (xcb_rectangle_t){(int16_t)x, (int16_t)y, (uint16_t)(stop - x), 1};
                x = next;
            }
            bool alike = y > 0 && rn == last;
            for (int i = 0; alike && i < rn; i++) alike = l[same + i].x == row[i].x && l[same + i].width == row[i].width;
            if (alike) { for (int i = 0; i < rn; i++) l[same + i].height++; continue; }
            same = k; last = rn;
            for (int i = 0; i < rn; i++) l[k++] = row[i];
        }
        raw(&SHAPE, 1, true, &q, sizeof q, l, (size_t)k * sizeof *l);
    }
    q.kind = m.kind = 2;
    if (deaf) raw(&SHAPE, 1, true, &q, sizeof q, NULL, 0); else raw(&SHAPE, 2, true, &m, sizeof m, NULL, 0);
    xcb_flush(C);
}
// What one sees there now.
int32_t tv_win_grab(int32_t slot, int32_t w, int32_t h, uint32_t *px, uint64_t n) {
    if (w < 1 || h < 1 || n < (uint64_t)w * (uint64_t)h) return 0;
    xcb_get_image_reply_t *r = xcb_get_image_reply(C, xcb_get_image(C, XCB_IMAGE_FORMAT_Z_PIXMAP, (xcb_window_t)slot, 0, 0, (uint16_t)w, (uint16_t)h, ~0u), NULL);
    size_t size = (size_t)w * (size_t)h * 4;
    bool ok = r && (size_t)xcb_get_image_data_length(r) >= size;
    if (ok) { memcpy(px, xcb_get_image_data(r), size); for (size_t i = 0; i < size / 4; i++) px[i] &= 0xffffff; }
    free(r);
    return ok;
}
// The place goes, and the browser's window out of it before that, so that it isn't gone with it.
void tv_win_end(int32_t slot, int32_t child) {
    if (child) xcb_reparent_window(C, (xcb_window_t)child, park, 0, 0);
    xcb_destroy_window(C, (xcb_window_t)slot);
    xcb_flush(C);
}
// The keyboard goes to a page's window, or comes back (0).
void tv_win_type(int32_t child) { typed_w = (xcb_window_t)child; if (keys_w) xcb_set_input_focus(C, XCB_INPUT_FOCUS_PARENT, child ? (xcb_window_t)child : keys_w, XCB_CURRENT_TIME); xcb_flush(C); }
static void handle(xcb_generic_event_t *g) {
    uint8_t t = g->response_type & 0x7f;
    if (xkb_event && t == xkb_event) {
        uint8_t k = ((xcb_xkb_state_notify_event_t *)g)->xkbType;
        if (k == XCB_XKB_STATE_NOTIFY && keys) {
            xcb_xkb_state_notify_event_t *s = (void *)g;
            int was = held();
            xkb_state_update_mask(keys, s->baseMods, s->latchedMods, s->lockedMods, (xkb_layout_index_t)s->baseGroup, (xkb_layout_index_t)s->latchedGroup, s->lockedGroup);
            if (held() != was) push(MODS)->mods = held();
        } else if (k == XCB_XKB_MAP_NOTIFY || k == XCB_XKB_NEW_KEYBOARD_NOTIFY) new_map();
        return;
    }
    switch (t) {
        case XCB_KEY_PRESS: {
            xcb_key_press_event_t *e = (void *)g;
            stamp = e->time;
            bool page = e->event != W && e->event != keys_w;
            if (ev_at == ev_n) ev_at = ev_n = 0;
            size_t from = ev_n;
            key(e->detail);
            // One that was typed in a page: the page gets it when nobody here wants it.
            if (page) {
                if (ev_n == from + 1 && events[from].kind == KEY) { events[from].b = 1; key_waits = true; key_time = e->time; }
                else { while (ev_n > from) free(events[--ev_n].text); xcb_allow_events(C, XCB_ALLOW_REPLAY_KEYBOARD, e->time); }
            }
            break;
        }
        case XCB_BUTTON_PRESS: {
            xcb_button_press_event_t *e = (void *)g;
            stamp = e->time;
            if (e->event != W) { page_press(e); break; }
            if (e->detail >= 4 && e->detail <= 7) {
                Event *w = push(WHEEL); w->x = e->event_x; w->y = e->event_y; w->mods = held();
                if (e->detail < 6) w->a = e->detail == 4 ? -120 : 120; else w->b = e->detail == 6 ? -120 : 120;
                break;
            }
            if (e->detail > 3) break;
            bool again = e->detail == press_button && e->time - press_time < 400 && abs(e->event_x - press_x) <= 4 * scale && abs(e->event_y - press_y) <= 4 * scale;
            press_count = again ? press_count + 1 : 1;
            press_button = e->detail; press_time = e->time; press_x = e->event_x; press_y = e->event_y; root_x = e->root_x; root_y = e->root_y;
            Event *d = push(DOWN); d->x = e->event_x; d->y = e->event_y; d->mods = held(); d->a = e->detail; d->b = press_count;
            break;
        }
        case XCB_BUTTON_RELEASE: {
            xcb_button_release_event_t *e = (void *)g;
            stamp = e->time;
            if (e->detail > 3) break;
            Event *u = push(UP); u->x = e->event_x; u->y = e->event_y; u->mods = held(); u->a = e->detail;
            break;
        }
        case XCB_MOTION_NOTIFY: {
            xcb_motion_notify_event_t *e = (void *)g;
            Event *m = ev_n > ev_at && events[ev_n - 1].kind == MOVE ? &events[ev_n - 1] : push(MOVE);
            m->x = e->event_x; m->y = e->event_y; m->mods = held();
            break;
        }
        case XCB_ENTER_NOTIFY: { xcb_enter_notify_event_t *e = (void *)g; Event *m = push(MOVE); m->x = e->event_x; m->y = e->event_y; m->mods = held(); break; }
        case XCB_LEAVE_NOTIFY: if (((xcb_leave_notify_event_t *)g)->mode == XCB_NOTIFY_MODE_NORMAL) push(LEAVE); break;
        case XCB_FOCUS_IN: case XCB_FOCUS_OUT: {
            xcb_focus_in_event_t *e = (void *)g;
            if (e->mode == XCB_NOTIFY_MODE_GRAB || e->mode == XCB_NOTIFY_MODE_UNGRAB || e->detail == XCB_NOTIFY_DETAIL_POINTER) break;
            if (compose) xkb_compose_state_reset(compose);
            if (e->event == W && e->detail != XCB_NOTIFY_DETAIL_INFERIOR) push(t == XCB_FOCUS_IN ? FOCUS : BLUR);
            if (e->event == W && t == XCB_FOCUS_IN && keys_w && e->detail != XCB_NOTIFY_DETAIL_VIRTUAL && e->detail != XCB_NOTIFY_DETAIL_NONLINEAR_VIRTUAL) {
                // A click makes the window manager give the keyboard to the window: back to the page that had it.
                if (e->detail != XCB_NOTIFY_DETAIL_INFERIOR) typed_w = 0;
                xcb_set_input_focus(C, XCB_INPUT_FOCUS_PARENT, typed_w ? typed_w : keys_w, XCB_CURRENT_TIME);
            }
            break;
        }
        case XCB_CONFIGURE_NOTIFY: { xcb_configure_notify_event_t *e = (void *)g; if (e->window == W) sized(e->width, e->height); else web_sized(e); break; }
        case XCB_CREATE_NOTIFY: web_made((void *)g); break;
        case XCB_DESTROY_NOTIFY: web_gone(((xcb_destroy_notify_event_t *)g)->window); break;
        case XCB_EXPOSE: { xcb_expose_event_t *e = (void *)g; forget_rows(e->y, e->height); stale = true; break; }
        case XCB_MAP_NOTIFY: if (((xcb_map_notify_event_t *)g)->window == W) shown = true; break;
        case XCB_UNMAP_NOTIFY: if (((xcb_unmap_notify_event_t *)g)->window == W) shown = false; break;
        case XCB_CLIENT_MESSAGE: message((void *)g); break;
        case XCB_SELECTION_REQUEST: serve((void *)g); break;
        case XCB_SELECTION_CLEAR: {
            int p = ((xcb_selection_clear_event_t *)g)->selection == XCB_ATOM_PRIMARY;
            free(clips[p].t); clips[p].t = NULL; clips[p].n = 0; clips[p].own = false;
            break;
        }
        case XCB_SELECTION_NOTIFY: {
            xcb_selection_notify_event_t *e = (void *)g;
            if (e->selection == A.dnd_selection) files();
            else if (!e->property || !take_part()) came_over = true;
            break;
        }
        case XCB_PROPERTY_NOTIFY: { xcb_property_notify_event_t *e = (void *)g; if (came_parts && !came_over && e->window == W && e->atom == A.got && e->state == XCB_PROPERTY_NEW_VALUE && !take_part()) came_over = true; break; }
        default: break;
    }
}
static void pump(void) {
    xcb_generic_event_t *g;
    while ((g = xcb_poll_for_event(C))) { handle(g); free(g); }
    if (xcb_connection_has_error(C)) _exit(1); // the screen is gone
    xcb_flush(C);
}

// ── Making it ──
static void atoms(void) {
    static const char *const names[] = {"WM_PROTOCOLS", "WM_DELETE_WINDOW", "_NET_WM_PING", "_NET_WM_STATE", "_NET_WM_STATE_MAXIMIZED_VERT", "_NET_WM_STATE_MAXIMIZED_HORZ", "_NET_WM_STATE_HIDDEN", "_NET_ACTIVE_WINDOW", "_NET_WM_MOVERESIZE",
        "WM_CHANGE_STATE", "_MOTIF_WM_HINTS", "_NET_WM_PID", "_NET_WM_NAME", "UTF8_STRING", "_NET_WM_ICON", "CLIPBOARD", "TARGETS", "INCR", "text/plain;charset=utf-8", "TEXT", "TV_CAME", "_NET_WM_STATE_DEMANDS_ATTENTION", "TIMESTAMP", "RESOURCE_MANAGER",
        "XdndAware", "XdndEnter", "XdndPosition", "XdndStatus", "XdndLeave", "XdndDrop", "XdndFinished", "XdndSelection", "XdndActionCopy", "text/uri-list", "image/png", "image/jpeg", "image/bmp", "x-special/gnome-copied-files"};
    enum { N = sizeof names / sizeof *names };
    _Static_assert(sizeof A == N * sizeof(xcb_atom_t), "a name for each");
    xcb_intern_atom_cookie_t c[N];
    for (int i = 0; i < N; i++) c[i] = xcb_intern_atom(C, 0, (uint16_t)strlen(names[i]), names[i]);
    for (int i = 0; i < N; i++) {
        xcb_intern_atom_reply_t *r = xcb_intern_atom_reply(C, c[i], NULL);
        ((xcb_atom_t *)&A)[i] = r ? r->atom : 0;
        free(r);
    }
}
static float how_large(void) {
    float k = 0;
    xcb_get_property_reply_t *r = xcb_get_property_reply(C, xcb_get_property(C, 0, S->root, A.xrm, XCB_ATOM_STRING, 0, 65536), NULL);
    if (r) {
        int n = xcb_get_property_value_length(r);
        char *t = strndup(xcb_get_property_value(r), (size_t)n), *at = t ? strstr(t, "Xft.dpi:") : NULL;
        if (at) k = strtof(at + 8, NULL) / 96;
        free(t);
    }
    free(r);
    if (!(k > 0)) { const char *e = getenv("GDK_SCALE"); k = e ? strtof(e, NULL) : 1; }
    return k >= 0.5f && k <= 8 ? k : 1;
}
static void middle(int *x, int *y, int *w, int *h) {
    *x = *y = 0; *w = S->width_in_pixels; *h = S->height_in_pixels;
    const xcb_query_extension_reply_t *q = xcb_get_extension_data(C, &xcb_randr_id);
    if (!q || !q->present) return;
    xcb_randr_get_output_primary_reply_t *p = xcb_randr_get_output_primary_reply(C, xcb_randr_get_output_primary(C, S->root), NULL);
    xcb_randr_get_output_info_reply_t *o = p && p->output ? xcb_randr_get_output_info_reply(C, xcb_randr_get_output_info(C, p->output, 0), NULL) : NULL;
    xcb_randr_get_crtc_info_reply_t *c = o && o->crtc ? xcb_randr_get_crtc_info_reply(C, xcb_randr_get_crtc_info(C, o->crtc, 0), NULL) : NULL;
    if (c && c->width && c->height) { *x = c->x; *y = c->y; *w = c->width; *h = c->height; }
    free(p); free(o); free(c);
}
// 1: it is there. 0: there is no X server. Its size and how large things are drawn come back.
int32_t tv_win_open(int32_t w, int32_t h, int32_t least_w, int32_t least_h, int32_t *out_w, int32_t *out_h, float *out_scale) {
    setlocale(LC_CTYPE, "");
    // Freed memory goes back to the system, and large pieces never come from the heap.
    mallopt(M_TRIM_THRESHOLD, 256 * 1024); mallopt(M_MMAP_THRESHOLD, 128 * 1024); mallopt(M_ARENA_MAX, 2);
    int n = 0;
    C = xcb_connect(NULL, &n);
    if (xcb_connection_has_error(C)) { xcb_disconnect(C); C = NULL; return 0; }
    xcb_screen_iterator_t i = xcb_setup_roots_iterator(xcb_get_setup(C));
    while (n-- > 0 && i.rem > 1) xcb_screen_next(&i);
    S = i.data;
    if (S->root_depth < 24) return 0;
    atoms();
    scale = how_large();
    int mx, my, mw, mh;
    middle(&mx, &my, &mw, &mh);
    width = (int)(w * scale + 0.5f); height = (int)(h * scale + 0.5f);
    if (width > mw) width = mw;
    if (height > mh) height = mh;
    top_w = width; top_h = height;
    int x = mx + (mw - width) / 2, y = my + (mh - height) / 2;
    W = xcb_generate_id(C);
    // No background, and what it shows stays at the top left while its size changes.
    uint32_t v[] = {XCB_BACK_PIXMAP_NONE, XCB_GRAVITY_NORTH_WEST, XCB_EVENT_MASK_KEY_PRESS | XCB_EVENT_MASK_BUTTON_PRESS | XCB_EVENT_MASK_BUTTON_RELEASE | XCB_EVENT_MASK_POINTER_MOTION | XCB_EVENT_MASK_ENTER_WINDOW | XCB_EVENT_MASK_LEAVE_WINDOW | XCB_EVENT_MASK_FOCUS_CHANGE | XCB_EVENT_MASK_STRUCTURE_NOTIFY | XCB_EVENT_MASK_EXPOSURE | XCB_EVENT_MASK_PROPERTY_CHANGE};
    xcb_create_window(C, XCB_COPY_FROM_PARENT, W, S->root, (int16_t)x, (int16_t)y, (uint16_t)width, (uint16_t)height, 0, XCB_WINDOW_CLASS_INPUT_OUTPUT, S->root_visual, XCB_CW_BACK_PIXMAP | XCB_CW_BIT_GRAVITY | XCB_CW_EVENT_MASK, v);
    G = xcb_generate_id(C);
    uint32_t quiet = 0;
    xcb_create_gc(C, G, W, XCB_GC_GRAPHICS_EXPOSURES, &quiet);
    uint32_t plain[5] = {2, 0, 0, 0, 0}, pid = (uint32_t)getpid(), dnd = 5; // the title bar is the app's own
    xcb_change_property(C, XCB_PROP_MODE_REPLACE, W, A.hints, A.hints, 32, 5, plain);
    xcb_change_property(C, XCB_PROP_MODE_REPLACE, W, A.pid, XCB_ATOM_CARDINAL, 32, 1, &pid);
    xcb_change_property(C, XCB_PROP_MODE_REPLACE, W, A.dnd_aware, XCB_ATOM_ATOM, 32, 1, &dnd);
    xcb_change_property(C, XCB_PROP_MODE_REPLACE, W, A.protocols, XCB_ATOM_ATOM, 32, 2, (xcb_atom_t[]){A.delete, A.ping});
    xcb_change_property(C, XCB_PROP_MODE_REPLACE, W, A.name, A.utf8, 8, 12, "TerminalVibe");
    xcb_change_property(C, XCB_PROP_MODE_REPLACE, W, XCB_ATOM_WM_NAME, XCB_ATOM_STRING, 8, 12, "TerminalVibe");
    static const char class[] = "terminalvibe-blood\0terminalvibe-blood";
    xcb_change_property(C, XCB_PROP_MODE_REPLACE, W, XCB_ATOM_WM_CLASS, XCB_ATOM_STRING, 8, sizeof class, class);
    uint32_t size[18] = {1 << 2 | 1 << 3 | 1 << 4, (uint32_t)x, (uint32_t)y, (uint32_t)width, (uint32_t)height, (uint32_t)(least_w * scale), (uint32_t)(least_h * scale)};
    xcb_change_property(C, XCB_PROP_MODE_REPLACE, W, XCB_ATOM_WM_NORMAL_HINTS, XCB_ATOM_WM_SIZE_HINTS, 32, 18, size);
    keyboard();
    xcb_map_window(C, W);
    xcb_flush(C);
    *out_w = width; *out_h = height; *out_scale = scale;
    return 1;
}
// Waits for something to happen: in the window, on one of `fds`, or nothing for `ms`.
void tv_win_wait(const int32_t *fds, uint64_t n, int32_t ms) {
    pump();
    if (ev_at < ev_n || stale) return;
    struct pollfd p[256];
    nfds_t k = 1;
    p[0] = (struct pollfd){xcb_get_file_descriptor(C), POLLIN, 0};
    for (uint64_t i = 0; i < n && k < 256; i++) p[k++] = (struct pollfd){fds[i], POLLIN, 0};
    poll(p, k, ms);
    pump();
}
// The next thing that happened: 0 when there is none. `what`: x, y, held keys, and two more. `said` takes the text, which
// has `size` bytes; where it has no room for them, it is called again with more.
int32_t tv_win_next(int32_t *what, uint64_t what_n, uint8_t *said, uint64_t said_n, uint64_t *size) {
    *size = 0;
    if (ev_at == ev_n || what_n < 5) { key_done(false); return 0; }
    Event *e = &events[ev_at];
    what[0] = e->x; what[1] = e->y; what[2] = e->mods; what[3] = e->a; what[4] = e->b;
    if (e->text) {
        *size = strlen(e->text);
        if (*size > said_n) return e->kind;
        memcpy(said, e->text, *size);
        free(e->text);
    }
    ev_at++;
    return e->kind;
}
static uint32_t mix(uint32_t a, uint32_t b, uint32_t t) {
    uint32_t i = 256 - t;
    return (((a & 0xff00ff) * i + (b & 0xff00ff) * t) >> 8 & 0xff00ff) | (((a & 0xff00) * i + (b & 0xff00) * t) >> 8 & 0xff00);
}
static uint64_t of_row(const uint32_t *p, int w) {
    uint64_t a = 0x9e3779b97f4a7c15ull, b = 0xc2b2ae3d27d4eb4full;
    int x = 0;
    for (; x + 4 <= w; x += 4) {
        uint64_t u, v;
        memcpy(&u, p + x, 8); memcpy(&v, p + x + 2, 8);
        a = (a ^ u) * 0xff51afd7ed558ccdull; a ^= a >> 32;
        b = (b ^ v) * 0xc4ceb9fe1a85ec53ull; b ^= b >> 32;
    }
    for (; x < w; x++) { a = (a ^ p[x]) * 0xff51afd7ed558ccdull; a ^= a >> 32; }
    return (a ^ (b << 1 | b >> 63)) | 1; // never 0, which stands for a row that isn't there
}
// How many rows go in one piece; 0: none can.
static int ready(uint64_t n, int w, int h) {
    stale = false;
    if (w <= 0 || h <= 0 || n < (uint64_t)w * (uint64_t)h) return 0;
    if (rows_n != h || rows_w != w) {
        uint64_t *r = calloc((size_t)h, sizeof *r);
        if (!r) return 0;
        free(rows); rows = r; rows_n = h; rows_w = w;
    }
    uint64_t most = (xcb_get_maximum_request_length(C) * 4ull - 64) / ((uint64_t)w * 4);
    return most > 256 ? 256 : (int)most;
}
static void put(const uint32_t *px, int w, int y, int h) {
    xcb_put_image(C, XCB_IMAGE_FORMAT_Z_PIXMAP, W, G, (uint16_t)w, (uint16_t)h, 0, (int16_t)y, 0, S->root_depth, (uint32_t)h * (uint32_t)w * 4, (const uint8_t *)px);
}
// Shows a picture of the whole window: the rows that are not those already there. 0: it can't.
int32_t tv_win_show(const uint32_t *px, uint64_t n, int32_t w, int32_t h) {
    int most = ready(n, w, h), from = -1;
    if (!most) return 0;
    for (int y = 0; y <= h; y++) {
        bool other = false;
        if (y < h) { uint64_t k = of_row(px + (size_t)y * (size_t)w, w); other = k != rows[y]; rows[y] = k; }
        if (from >= 0 && (!other || y - from >= most)) { put(px + (size_t)from * (size_t)w, w, from, y - from); from = -1; }
        if (other && from < 0) from = y;
    }
    xcb_flush(C);
    return 1;
}
// The same on the way from one picture to another, `f` of 256 parts there. The window at `gx`, `gy` in it is `s` as large
// as it will be (`opens`), or as it was. It is made piece by piece: there is never a third picture.
void tv_win_blend(const uint32_t *old, uint64_t old_n, const uint32_t *px, uint64_t n, int32_t w, int32_t h, int32_t f, int32_t gx, int32_t gy, int32_t gw, int32_t gh, float s, int32_t opens) {
    enum { PART = 32 };
    int most = ready(n < old_n ? n : old_n, w, h);
    if (!most || w < 2 || h < 2) return;
    if (most > PART) most = PART;
    uint32_t *out = malloc((size_t)most * (size_t)w * 4);
    if (!out) return;
    uint32_t t = f < 0 ? 0 : f > 256 ? 256 : (uint32_t)f;
    const uint32_t *big = opens ? px : old, *flat = opens ? old : px;
    uint32_t g = opens ? t : 256 - t;
    float cx = (float)gx + (float)gw / 2, cy = (float)gy + (float)gh / 2;
    int x0 = gx - 2 < 0 ? 0 : gx - 2, x1 = gx + gw + 2 > w ? w : gx + gw + 2, y0 = gy - 2, y1 = gy + gh + 2;
    int from = 0, k = 0;
    for (int y = 0; y <= h; y++) {
        if (k && (y == h || k == most || from + k != y)) { put(out, w, from, k); k = 0; }
        if (y == h) break;
        const uint32_t *a = old + (size_t)y * (size_t)w, *b = px + (size_t)y * (size_t)w;
        uint32_t *o = out + (size_t)k * (size_t)w;
        if (!memcmp(a, b, (size_t)w * 4) && !(gw > 0 && y >= y0 && y < y1)) memcpy(o, a, (size_t)w * 4);
        else for (int x = 0; x < w; x++) o[x] = mix(a[x], b[x], t);
        if (gw > 0 && y >= y0 && y < y1) {
            float vy = ((float)y + 0.5f - cy) / s + cy - 0.5f;
            vy = vy < 0 ? 0 : vy > (float)(h - 2) ? (float)(h - 2) : vy;
            int64_t v = (int64_t)(vy * 256);
            const uint32_t *l = big + (size_t)(v >> 8) * (size_t)w, *m = l + w, *fl = flat + (size_t)y * (size_t)w;
            uint32_t fy = (uint32_t)(v & 255);
            int64_t u = (int64_t)((((float)x0 + 0.5f - cx) / s + cx - 0.5f) * 65536), step = (int64_t)(65536 / s), end = (int64_t)(w - 2) << 16;
            for (int x = x0; x < x1; x++, u += step) {
                int64_t q = u < 0 ? 0 : u > end ? end : u;
                size_t i = (size_t)(q >> 16);
                uint32_t fx = (uint32_t)(q >> 8 & 255);
                o[x] = mix(fl[x], mix(mix(l[i], l[i + 1], fx), mix(m[i], m[i + 1], fx), fy), g);
            }
        }
        uint64_t r = of_row(o, w);
        if (r != rows[y]) { rows[y] = r; if (!k) from = y; k++; }
    }
    free(out);
    xcb_flush(C);
}
// Whether some of it has to be sent again, though nothing changed.
int32_t tv_win_stale(void) { return stale; }
int32_t tv_win_hidden(void) { return !shown; }
// What a flood of output needed goes back to the system.
void tv_win_rest(void) { malloc_trim(0); }

// ── Copied text, from outside ──
void tv_win_copy(const uint8_t *t, uint64_t n, int32_t marked) {
    int p = marked != 0;
    char *own = malloc(n + 1);
    if (!own) return;
    memcpy(own, t, n); own[n] = 0;
    free(clips[p].t);
    clips[p].t = own; clips[p].n = n; clips[p].own = true; clips[p].png = false; clips[p].file = false;
    xcb_set_selection_owner(C, W, selection(p), stamp);
    xcb_flush(C);
}
// A picture, as a PNG file's bytes.
void tv_win_copy_png(const uint8_t *t, uint64_t n) {
    tv_win_copy(t, n, 0);
    clips[0].png = true;
}
// A file or folder, by its path: file managers paste the thing itself.
void tv_win_copy_file(const uint8_t *path, uint64_t n) {
    tv_win_copy(path, n, 0);
    clips[0].file = true;
}
// What was copied, in one of its forms.
static void fetch(int p, xcb_atom_t form) {
    free(came); came = NULL; came_n = 0; came_over = came_parts = false;
    xcb_convert_selection(C, W, selection(p), form, A.got, stamp);
    xcb_flush(C);
    int64_t end = now_ms() + 1500;
    while (!came_over) {
        pump();
        int64_t left = end - now_ms();
        if (came_over || left <= 0) break;
        struct pollfd f = {xcb_get_file_descriptor(C), POLLIN, 0};
        poll(&f, 1, (int)left);
    }
    came_over = true;
}
// Which forms there are: files 1, PNG 2, JPEG 4, BMP 8.
int32_t tv_win_holds(void) {
    if (clips[0].own && clips[0].t) return clips[0].png ? 2 : 0;
    fetch(0, A.targets);
    int32_t on = 0;
    for (size_t i = 0; i + 4 <= came_n; i += 4) {
        xcb_atom_t a;
        memcpy(&a, came + i, 4);
        on |= a == A.dnd_uris ? 1 : a == A.png ? 2 : a == A.jpeg ? 4 : a == A.bmp ? 8 : 0;
    }
    free(came); came = NULL; came_n = 0;
    return on;
}
// How long it is; then tv_win_pasted has it. 0: the text that was copied, 1: that is marked, 2: paths of files, 3, 4, 5: a picture.
uint64_t tv_win_paste(int32_t kind) {
    int p = kind == 1;
    if (kind < 2 && clips[p].own && clips[p].t && !clips[p].png) { free(came); came_n = 0; came = malloc(clips[p].n + 1); if (came) { memcpy(came, clips[p].t, clips[p].n + 1); came_n = clips[p].n; } return came_n; }
    fetch(p, kind == 2 ? A.dnd_uris : kind == 3 ? A.png : kind == 4 ? A.jpeg : kind == 5 ? A.bmp : A.utf8);
    if (kind == 2 && came_n) {
        char *out = malloc(came_n + 2);
        if (out) { char *o = paths(came, out); free(came); came = out; came_n = (size_t)(o - out); }
    }
    return came_n;
}
void tv_win_pasted(uint8_t *out, uint64_t n) { if (came && n <= came_n) memcpy(out, came, n); free(came); came = NULL; came_n = 0; }

// ── The frame ──
static bool grabbed;
int32_t tv_frame_maximized(void) {
    if (!C) return 0;
    xcb_get_property_reply_t *p = xcb_get_property_reply(C, xcb_get_property(C, 0, W, A.state, XCB_ATOM_ATOM, 0, 64), NULL);
    int32_t on = 0;
    if (p) for (int i = 0; i < xcb_get_property_value_length(p) / 4; i++) on |= ((xcb_atom_t *)xcb_get_property_value(p))[i] == A.max_v;
    free(p);
    return on;
}
void tv_frame_maximize(void) { if (C) client("", A.state, S->root, 2, A.max_v, A.max_h, 1, 0); }
// Over the whole screen, and back.
void tv_win_full(int32_t on) { if (C) client("", A.state, S->root, on ? 1 : 0, full_screen, 0, 1, 0); }
void tv_frame_minimize(void) { if (C) client("", A.change, S->root, 3, 0, 0, 0, 0); }
void tv_frame_raise(void) { if (C) { xcb_map_window(C, W); client("", A.active, S->root, 2, stamp, 0, 0, 0); } }
void tv_frame_attention(void) { if (C) client("", A.state, S->root, 1, A.attention, 0, 1, 0); }
void tv_frame_hold(void) { grabbed = true; }
// From here on the system moves it, or pulls its edge: 1 left, 2 right, 4 top, 8 bottom. So it snaps as others do.
void tv_frame_pull(int32_t edge) {
    if (!C || !grabbed) return;
    grabbed = false;
    static const uint8_t way[16] = {8, 7, 3, 8, 1, 0, 2, 1, 5, 6, 4, 5, 8, 7, 3, 8};
    xcb_query_pointer_reply_t *p = xcb_query_pointer_reply(C, xcb_query_pointer(C, S->root), NULL);
    if (p && p->mask & XCB_BUTTON_MASK_1) {
        xcb_ungrab_pointer(C, XCB_CURRENT_TIME);
        client("", A.moveresize, S->root, (uint32_t)root_x, (uint32_t)root_y, way[edge & 15], 1, 1);
        // The button's end is the system's to hear.
        Event *u = push(UP); u->a = 1; u->x = u->y = -1; u->b = 1;
    }
    free(p);
}
void tv_frame_icon(const uint32_t *px, uint64_t n) { if (C) xcb_change_property(C, XCB_PROP_MODE_REPLACE, W, A.icon, XCB_ATOM_CARDINAL, 32, (uint32_t)n, px); }

// ── The mouse's look ──
static const struct { const char *name; uint16_t glyph; } looks[] = {{"default", 68}, {"pointer", 60}, {"text", 152}, {"col-resize", 108}, {"row-resize", 116}, {"grab", 58}, {"grabbing", 52}, {"ns-resize", 116}, {"ew-resize", 108}, {"nesw-resize", 12}, {"nwse-resize", 14}, {"crosshair", 34},
    {"w-resize", 70}, {"e-resize", 96}, {"n-resize", 138}, {"nw-resize", 134}, {"ne-resize", 136}, {"s-resize", 16}, {"sw-resize", 12}, {"se-resize", 14}};
void tv_frame_cursor(int32_t n) {
    enum { N = sizeof looks / sizeof *looks };
    static xcb_cursor_t made[N]; static int is = -1; static void *ctx; static bool tried;
    static xcb_cursor_t (*load)(void *, const char *);
    if (!C || n < 0 || n >= N || n == is) return;
    is = n;
    if (!tried) {
        tried = true;
        void *l = dlopen("libxcb-cursor.so.0", RTLD_LAZY);
        int (*make)(xcb_connection_t *, xcb_screen_t *, void **) = l ? (int (*)(xcb_connection_t *, xcb_screen_t *, void **))dlsym(l, "xcb_cursor_context_new") : NULL;
        load = l ? (xcb_cursor_t (*)(void *, const char *))dlsym(l, "xcb_cursor_load_cursor") : NULL;
        if (!make || !load || make(C, S, &ctx) < 0) load = NULL;
    }
    if (!made[n]) {
        if (load) made[n] = load(ctx, looks[n].name);
        if (!made[n]) {
            xcb_font_t f = xcb_generate_id(C);
            xcb_open_font(C, f, 6, "cursor");
            made[n] = xcb_generate_id(C);
            xcb_create_glyph_cursor(C, made[n], f, f, looks[n].glyph, looks[n].glyph + 1, 0, 0, 0, 65535, 65535, 65535);
            xcb_close_font(C, f);
        }
    }
    xcb_change_window_attributes(C, W, XCB_CW_CURSOR, &made[n]);
    xcb_flush(C);
}

/* Year, month, day, hour, minute, second and day of the week of a time, where the computer is. */
void tv_win_local(int64_t at, int32_t *out, uint64_t n) {
    time_t t = (time_t)at; struct tm m;
    if (n < 7 || !localtime_r(&t, &m)) return;
    out[0] = m.tm_year + 1900; out[1] = m.tm_mon + 1; out[2] = m.tm_mday; out[3] = m.tm_hour; out[4] = m.tm_min; out[5] = m.tm_sec; out[6] = m.tm_wday;
}

// ── Programs the app talks to ──
#include <fcntl.h>
#include <signal.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/wait.h>
// A named pipe that is read as long as the app runs: opened for writing too, so that it never ends.
int32_t tv_win_fifo(const uint8_t *path, uint64_t n) {
    char p[4096];
    struct stat st;
    if (n >= sizeof p) return -1;
    memcpy(p, path, n); p[n] = 0;
    if (mkfifo(p, 0600) && errno != EEXIST) return -1;
    int fd = open(p, O_RDWR | O_NONBLOCK | O_CLOEXEC);
    if (fd >= 0 && (fstat(fd, &st) || !S_ISFIFO(st.st_mode))) { close(fd); return -1; }
    return fd;
}
// Starts a program with pipes both ways. `words`: its arguments, each ended by a zero. Its two ends come back.
int32_t tv_kid_start(const uint8_t *words, uint64_t n, int32_t *to, int32_t *from) {
    char *argv[256];
    int k = 0, in[2], out[2];
    for (uint64_t i = 0; i < n && k < 255; i += strlen((const char *)words + i) + 1) argv[k++] = (char *)words + i;
    argv[k] = NULL;
    if (!k || pipe2(in, O_CLOEXEC)) return -1;
    if (pipe2(out, O_CLOEXEC)) { close(in[0]); close(in[1]); return -1; }
    pid_t p = fork();
    if (p == 0) {
        prctl(PR_SET_PDEATHSIG, SIGTERM); // An agent does not outlive the app.
        setpgid(0, 0);
        dup2(in[0], 0); dup2(out[1], 1);
        int z = open("/dev/null", O_WRONLY);
        if (z >= 0) dup2(z, 2);
        for (int s = 1; s < 32; s++) signal(s, SIG_DFL);
        sigset_t none; sigemptyset(&none); sigprocmask(SIG_SETMASK, &none, NULL);
        for (int f = 3; f < 1024; f++) close(f);
        execvp(argv[0], argv);
        _exit(127);
    }
    close(in[0]); close(out[1]);
    if (p < 0) { close(in[1]); close(out[0]); return -1; }
    setpgid(p, p);
    fcntl(in[1], F_SETFL, O_NONBLOCK); fcntl(out[0], F_SETFL, O_NONBLOCK);
    signal(SIGPIPE, SIG_IGN);
    *to = in[1]; *from = out[0];
    return p;
}
// How much was read or written; 0: nothing now, -1: that end is gone.
int64_t tv_kid_read(int32_t fd, uint8_t *b, uint64_t n) { ssize_t r = read(fd, b, n); return r > 0 ? r : r == 0 ? -1 : errno == EAGAIN || errno == EINTR ? 0 : -1; }
int64_t tv_kid_write(int32_t fd, const uint8_t *b, uint64_t n) { ssize_t r = write(fd, b, n); return r >= 0 ? r : errno == EAGAIN || errno == EINTR ? 0 : -1; }
// Ends it and all it started; `kind` 0 only closes what it reads, 1 asks, 2 makes it.
void tv_kid_end(int32_t pid, int32_t fd, int32_t kind) { if (fd >= 0) close(fd); if (kind && pid > 1) kill(-pid, kind == 1 ? SIGTERM : kind == 3 ? SIGINT : SIGKILL); }
// Its exit code once it has ended, -1 until then.
int32_t tv_kid_over(int32_t pid) { int s; pid_t r = waitpid(pid, &s, WNOHANG); return r == 0 ? -1 : r < 0 ? 0 : WIFEXITED(s) ? WEXITSTATUS(s) : 128 + WTERMSIG(s); }
// A piece of a file from a place on; -1 without one. How long the whole is comes back too.
int64_t tv_part(const uint8_t *path, uint64_t pn, uint64_t at, uint8_t *b, uint64_t n, uint64_t *whole) {
    char p[4096];
    struct stat st;
    *whole = 0;
    if (pn >= sizeof p) return -1;
    memcpy(p, path, pn); p[pn] = 0;
    int fd = open(p, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return -1;
    if (fstat(fd, &st) == 0) *whole = st.st_size;
    ssize_t r = at < *whole ? pread(fd, b, n, at) : 0;
    close(fd);
    return r;
}
