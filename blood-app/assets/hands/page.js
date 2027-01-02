// Trusted mouse and keyboard input, pictures, frames, logs and scripts for a web page, over the DevTools protocol.
// It runs in the hidden page that is there while an agent uses a page: the browser does it, the app is not in the way.
const tvPages = (() => {
  // ── The protocol ──
  const asked = new Map(), bySession = new Map();
  let count = 0;
  const cdp = (session, method, params = {}) => new Promise((ok, no) => {
    const id = ++count;
    asked.set(id, { ok, no, session });
    window.cdp.send(JSON.stringify(session ? { id, method, params, sessionId: session } : { id, method, params }));
  });
  window.cdp.onmessage = t => {
    const v = JSON.parse(t);
    if (v.id !== undefined) {
      const a = asked.get(v.id);
      asked.delete(v.id);
      if (a) v.error ? a.no(new Error(v.error.message || 'The page refused')) : a.ok(v.result || {});
      return;
    }
    if (v.method === 'Target.detachedFromTarget') {
      for (const [id, a] of asked) if (a.session === v.params.sessionId) { asked.delete(id); a.no(new Error('Browser page was closed')); }
    }
    const p = bySession.get(v.sessionId);
    if (p) p.heard(v.sessionId, v.method, v.params || {});
  };
  const now = () => Date.now();
  const sleep = ms => ms > 0 ? new Promise(r => setTimeout(r, ms)) : Promise.resolve();
  const LATE = Symbol('late');
  const within = (p, ms) => { let t; return Promise.race([p, new Promise(r => { t = setTimeout(r, ms, LATE); })]).finally(() => clearTimeout(t)); };
  const value = r => {
    const e = r.exceptionDetails;
    if (e) throw new Error(String(e.exception?.description || e.exception?.value || e.text || 'Script failed to execute'));
    return r.result?.value ?? null;
  };
  const num = v => typeof v === 'number' && Number.isFinite(v) ? v : null;
  const loose = v => { const n = typeof v === 'string' ? Number(v.trim() || NaN) : typeof v === 'number' || typeof v === 'boolean' ? Number(v) : 0; return Number.isFinite(n) ? n : 0; };
  const held = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const round = n => Math.floor(n + 0.5);
  const whole = (v, max) => { const n = round(loose(v)); return n === 0 ? 1 : held(n, 1, max); };

  // ── Keys ──
  const SHIFT = 8, CTRL = 2, ALT = 1, META = 4;
  const MODS = [[CTRL, 'Control'], [SHIFT, 'Shift'], [ALT, 'Alt'], [META, 'Meta']];
  const MOD_NAMES = { ctrl: CTRL, control: CTRL, ctl: CTRL, shift: SHIFT, alt: ALT, option: ALT, opt: ALT, meta: META, cmd: META, command: META, super: META, win: META, os: META, mod: CTRL, cmdorctrl: CTRL, commandorcontrol: CTRL };
  const modifier = raw => MOD_NAMES[String(raw).trim().toLowerCase()] ?? null;
  const SPECIAL = { enter: 'Return', return: 'Return', esc: 'Escape', escape: 'Escape', tab: 'Tab', backspace: 'Backspace', bksp: 'Backspace', delete: 'Delete', del: 'Delete', insert: 'Insert', ins: 'Insert', space: 'Space', spacebar: 'Space', ' ': 'Space',
    arrowup: 'Up', up: 'Up', arrowdown: 'Down', down: 'Down', arrowleft: 'Left', left: 'Left', arrowright: 'Right', right: 'Right', home: 'Home', end: 'End', pageup: 'PageUp', pgup: 'PageUp', pagedown: 'PageDown', pgdn: 'PageDown', capslock: 'CapsLock', numlock: 'NumLock',
    scrolllock: 'ScrollLock', printscreen: 'PrintScreen', pause: 'Pause', contextmenu: 'ContextMenu', control: 'Control', ctrl: 'Control', shift: 'Shift', alt: 'Alt', option: 'Alt', meta: 'Meta', cmd: 'Meta', command: 'Meta', super: 'Meta', plus: '+', minus: '-' };
  const PAIRS = { '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0', _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`' };
  const UP = Object.fromEntries(Object.entries(PAIRS).map(([a, b]) => [b, a]));
  const shifted = c => UP[c] ?? c.toUpperCase();
  const own = (o, k) => Object.hasOwn(o, k) ? o[k] : undefined;
  function resolve(raw) {
    const c = /^(?:Key([A-Z])|Digit(\d))$/.exec(raw);
    const k = c ? (c[1] ? c[1].toLowerCase() : c[2]) : raw, low = k.toLowerCase(), code = own(SPECIAL, low);
    if (code) return { code, text: code === 'Space' ? ' ' : code === 'Return' ? 'Return' : null, modifier: MODS.find(m => m[1] === code)?.[0] ?? null };
    if (/^f([1-9]|1\d|2[0-4])$/.test(low)) return { code: low.toUpperCase(), text: null, modifier: null };
    const l = [...k];
    if (l.length !== 1) return { code: k, text: null, modifier: null };
    if (/[A-Z]/.test(k)) return { code: low, text: k, shifted: true, modifier: null };
    if (own(PAIRS, k)) return { code: PAIRS[k], text: k, shifted: true, modifier: null };
    return { code: k, text: k, unicode: !/^[ -~]$/.test(k), modifier: null };
  }
  const holdable = (raw, place) => { const low = raw.toLowerCase(); if (/^([ -~]|f([1-9]|1\d|2[0-4]))$/.test(low) || own(SPECIAL, low)) return resolve(raw); throw new Error(`Unknown key "${raw}" in ${place}`); };
  const split = l => { let m = 0; const h = []; for (const k of Array.isArray(l) ? l : []) { const t = String(k ?? ''), x = modifier(t); if (x !== null) m |= x; else h.push(holdable(t, 'modifiers')); } return [m, h]; };
  function parse(s, extra) {
    if (!s) throw new Error('key is required');
    if (s.endsWith('+') && s !== '+' && !s.endsWith('++')) throw new Error(`Invalid trailing "+" in key "${s}" — use "${s}+" or "Plus"`);
    const parts = s === '+' ? ['+'] : s.endsWith('++') ? [...s.slice(0, -2).split('+').filter(Boolean), '+'] : s.split('+').map(p => p === ' ' ? p : p.trim()).filter(Boolean);
    const main = parts.pop();
    if (main === undefined) throw new Error('key is required');
    let [mods, hold] = split(extra);
    for (const p of parts) { const m = modifier(p); if (m !== null) mods |= m; else hold.push(holdable(p, `key "${s}"`)); }
    let key = resolve(main);
    // Sent anyway, an unknown name presses nothing and still looks like a success.
    if (key.text === null && key.modifier === null && !Object.values(SPECIAL).some(x => x.toLowerCase() === key.code.toLowerCase()) && !/^(F\d+|num(\d|add|sub|mult|div|dec)|volume(up|down|mute)|media\w+)$/i.test(key.code))
      throw new Error(`Unknown key "${main}" (use names like Enter, ArrowLeft, Space, F2, or the character itself)`);
    if (key.modifier !== null && hold.length) { mods |= key.modifier; key = hold.pop(); } // "w+Shift" is "Shift+w"
    return { key, mods, held: hold };
  }
  const DOM = { Return: ['Enter', 'Enter', 13], Escape: ['Escape', 'Escape', 27], Tab: ['Tab', 'Tab', 9], Backspace: ['Backspace', 'Backspace', 8], Delete: ['Delete', 'Delete', 46], Insert: ['Insert', 'Insert', 45], Space: [' ', 'Space', 32], Up: ['ArrowUp', 'ArrowUp', 38], Down: ['ArrowDown', 'ArrowDown', 40], Left: ['ArrowLeft', 'ArrowLeft', 37], Right: ['ArrowRight', 'ArrowRight', 39],
    Home: ['Home', 'Home', 36], End: ['End', 'End', 35], PageUp: ['PageUp', 'PageUp', 33], PageDown: ['PageDown', 'PageDown', 34], Control: ['Control', 'ControlLeft', 17], Shift: ['Shift', 'ShiftLeft', 16], Alt: ['Alt', 'AltLeft', 18], Meta: ['Meta', 'MetaLeft', 91], CapsLock: ['CapsLock', 'CapsLock', 20], NumLock: ['NumLock', 'NumLock', 144], ScrollLock: ['ScrollLock', 'ScrollLock', 145], PrintScreen: ['PrintScreen', 'PrintScreen', 44], Pause: ['Pause', 'Pause', 19], ContextMenu: ['ContextMenu', 'ContextMenu', 93] };
  const PLACES = { '-': ['Minus', 189], '=': ['Equal', 187], '[': ['BracketLeft', 219], ']': ['BracketRight', 221], '\\': ['Backslash', 220], ';': ['Semicolon', 186], "'": ['Quote', 222], ',': ['Comma', 188], '.': ['Period', 190], '/': ['Slash', 191], '`': ['Backquote', 192] };
  function dom(k, shift) {
    if (own(DOM, k)) return DOM[k];
    if ([...k].length === 1) {
      const key = shift ? shifted(k) : k.toLowerCase(), up = k.toUpperCase();
      if (/[a-z]/i.test(k)) return [key, 'Key' + up, up.charCodeAt(0)];
      if (/\d/.test(k)) return [key, 'Digit' + k, k.charCodeAt(0)];
      const p = own(PLACES, k);
      return p ? [key, ...p] : [k, '', 0];
    }
    const f = /^F(\d+)$/.exec(k);
    return f ? [k, k, 111 + Number(f[1])] : [k, '', 0];
  }

  // ── Strokes of a drag, as a hand draws them ──
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  function chain(p, eps) {
    const n = p.length;
    if (n <= 2) return p.slice();
    const keep = Array(n).fill(false), stack = [[0, n - 1]];
    keep[0] = keep[n - 1] = true;
    while (stack.length) {
      const [s, e] = stack.pop();
      if (e <= s + 1) continue;
      const a = p[s], dx = p[e][0] - a[0], dy = p[e][1] - a[1], len = Math.hypot(dx, dy) || 1e-9;
      let max = -1, at = s;
      for (let i = s + 1; i < e; i++) { const d = Math.abs((p[i][0] - a[0]) * dy - (p[i][1] - a[1]) * dx) / len; if (d > max) { max = d; at = i; } }
      if (max > eps) { keep[at] = true; stack.push([s, at], [at, e]); }
    }
    return p.filter((_, i) => keep[i]);
  }
  function simplify(p, eps) {
    const n = p.length;
    if (n <= 2) return p.slice();
    if (dist(p[0], p[n - 1]) > 0.75) return chain(p, eps);
    let far = 0, max = -1;
    for (let i = 1; i < n; i++) { const d = dist(p[0], p[i]); if (d > max) { max = d; far = i; } }
    return far === 0 ? p.slice() : [...chain(p.slice(0, far + 1), eps), ...chain(p.slice(far), eps).slice(1)];
  }
  function resample(p, spacing, even) {
    const out = [p[0]];
    for (let w = 1; w < p.length; w++) {
      const a = p[w - 1], b = p[w], len = dist(a, b);
      if (len < 1e-9) continue;
      const ramp = [];
      let mid = len, s = spacing;
      while (!even && s < spacing * 4 && mid > s * 4) { ramp.push(s); mid -= s * 2; s *= 2; }
      const steps = Math.max(1, Math.round(mid / (spacing * 2 ** ramp.length))), gaps = [...ramp, ...Array(steps).fill(mid / steps), ...ramp.slice().reverse()];
      let at = 0;
      gaps.forEach((g, k) => { at += g; const t = at / len; out.push(k + 1 === gaps.length ? b : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); });
    }
    return out;
  }
  function stroke(raw, even) {
    const p = [];
    for (const q of raw) if (Number.isFinite(q[0]) && Number.isFinite(q[1]) && (!p.length || dist(p[p.length - 1], q) >= 0.75)) p.push(q);
    if (p.length < 2) return { simplified: p.length, points: p, ms: 0, spacing: 0, closed: false };
    const length = l => l.slice(1).reduce((n, q, i) => n + dist(l[i], q), 0);
    let closed = false;
    if (p.length >= 4 && dist(p[0], p[p.length - 1]) <= Math.min(12, Math.max(2, length(p) * 0.03))) { p[p.length - 1] = p[0]; closed = true; }
    const s = simplify(p, 1.5);
    let spacing = held(length(s) / 300, 4, 6.5), points = resample(s, spacing, even);
    while (points.length > 420) { spacing *= 1.25; points = resample(s, spacing, even); }
    return { ms: held(points.length * 8, 90, 4500), points, spacing, simplified: s.length, closed };
  }

  // ── A page ──
  const BUTTONS = [['left', 1], ['right', 2], ['middle', 4]];
  const button = v => { const b = v ? String(v).toLowerCase() : 'left'; if (!BUTTONS.some(x => x[0] === b)) throw new Error('button must be "left", "right", or "middle"'); return b; };
  const STOPPED = 'Aborted (actAbort/stop requested)', NO_PASSWORD = 'password field; the user enters credentials themselves';
  const ATTACH = { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'iframe' }] };
  const ACTIVE = '(() => { let el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement; return el && el.tagName === \'IFRAME\' ? el : null; })()';
  const TOP = { session: null, world: null };
  const short = raw => { try { const u = new URL(raw); return `${u.protocol}${u.host ? '//' + u.host : ''}${u.pathname}`.slice(0, 300); } catch { return ''; } };

  class Page {
    constructor(id, key, target, url, level) {
      Object.assign(this, { id, key, target, url, level, session: null, frames: new Map(), watched: false, main: target, pages: 0, gone: false, aborted: 0, active: 0, locked: false, playing: false, focus: false, line: Promise.resolve() });
      Object.assign(this, { x: 0, y: 0, moved: false, buttons: [], mods: 0, keys: [], ups: 0, endedUp: false, started: 0, foreign: null, sent: [] });
      this.lines = []; this.open = new Map(); this.ended = []; this.socket = false;
      this.there = this.join();
    }
    async join() {
      const r = await cdp(null, 'Target.attachToTarget', { targetId: this.target, flatten: true });
      this.session = r.sessionId;
      bySession.set(this.session, this);
      for (const [m, p] of [['Page.enable'], ['Runtime.enable'], ['Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 }]]) cdp(this.session, m, p).catch(() => {});
      const t = await cdp(this.session, 'Page.getFrameTree').catch(() => null);
      if (t) this.main = t.frameTree.frame.id;
    }
    async send(session, method, params) {
      if (this.gone) throw new Error('Browser page is not ready');
      await this.there;
      return cdp(session || this.session, method, params);
    }
    heard(session, method, v) {
      const own = session === this.session;
      switch (method) {
        case 'Target.attachedToTarget':
          if (v.targetInfo?.type === 'iframe') {
            bySession.set(v.sessionId, this);
            cdp(v.sessionId, 'Target.setAutoAttach', ATTACH).catch(() => {});
            cdp(v.sessionId, 'Network.enable').catch(() => {});
            this.frames.set(v.sessionId, v.targetInfo.targetId);
          }
          return;
        case 'Target.detachedFromTarget': this.frames.delete(v.sessionId); bySession.delete(v.sessionId); return;
        case 'Runtime.consoleAPICalled': if (own) this.console(v); return;
        case 'Runtime.exceptionThrown': if (own) { const e = v.exceptionDetails || {}; this.log(`error: ${String(e.exception?.description || e.text || '').slice(0, 500)}${short(e.url || '') ? ` (${short(e.url)}:${(e.lineNumber || 0) + 1})` : ''}`); } return;
        case 'Page.frameStartedNavigating': if (own && v.navigationType !== 'sameDocument' && v.frameId === this.main) { this.lines = []; this.socket = false; } return;
        case 'Page.frameNavigated':
          if (!own || v.frame.parentId) return;
          this.main = v.frame.id;
          if (v.frame.unreachableUrl) return;
          this.url = v.frame.url + (v.frame.urlFragment || ''); this.pages++;
          return __event(this.key, 'did-navigate', { url: this.url });
        case 'Page.navigatedWithinDocument': if (own && v.frameId === this.main) { this.url = v.url; __event(this.key, 'did-navigate-in-page', { url: v.url, isMainFrame: true }); } return;
        case 'Page.domContentEventFired': if (own) __event(this.key, 'dom-ready', {}); return;
        case 'Page.loadEventFired': if (own) __event(this.key, 'did-finish-load', {}); return;
        case 'Page.frameStoppedLoading': if (own && v.frameId === this.main) __event(this.key, 'did-stop-loading', {}); return;
      }
      if (method.startsWith('Network.')) this.network(method.slice(8), v);
    }
    // What a page logs and asks for.
    log(line) {
      const l = this.lines[this.lines.length - 1];
      if (l && l[0] === line) { l[1]++; return; }
      this.lines.push([line, 1]);
      if (this.lines.length > 200) this.lines.shift();
    }
    console(v) {
      const f = v.stackTrace?.callFrames?.[0], at = f ? short(f.url) : '';
      const say = a => a.type === 'string' ? a.value : a.value !== undefined ? String(a.value) : a.unserializableValue || a.description || a.type;
      this.log(`${v.type === 'warning' ? 'warning' : v.type === 'error' || v.type === 'assert' ? 'error' : v.type === 'debug' ? 'debug' : 'info'}: ${v.args.map(say).join(' ').slice(0, 500)}${at ? ` (${at}:${(f.lineNumber || 0) + 1})` : ''}`);
    }
    network(what, v) {
      const waits = r => ['mainFrame', 'subFrame', 'script', 'xhr'].includes(r.kind), id = v.requestId;
      if (what === 'requestWillBeSent') {
        if (!/^(https?|wss?):/.test(v.request?.url || '')) return;
        const t = v.type || 'Other';
        const kind = t === 'Document' ? (v.requestId === v.loaderId && v.frameId === this.main ? 'mainFrame' : 'subFrame') : t === 'Fetch' || t === 'XHR' ? 'xhr' : t[0].toLowerCase() + t.slice(1);
        this.open.set(id, { url: `${v.request.method} ${short(v.request.url)}`, kind, start: this.open.get(id)?.start ?? now(), status: 0 }); // a redirect keeps its id
      } else if (what === 'responseReceived') { const r = this.open.get(id); if (r) r.status = v.response?.status || 0; }
      else if (what === 'loadingFinished' || what === 'loadingFailed') {
        const r = this.open.get(id);
        if (!r) return;
        this.open.delete(id);
        const why = what === 'loadingFailed' ? (v.errorText !== 'net::ERR_ABORTED' && !v.canceled ? v.errorText : null) : r.status >= 400 ? String(r.status) : null;
        if (why) this.log(`request failed: ${r.url} ${why} (${r.kind})`);
        if (!waits(r)) return;
        this.ended = this.ended.filter(e => e[0] !== r.url);
        this.ended.push([r.url, r.start, now()]);
        if (this.ended.length > 200) this.ended.shift();
      } else if (what === 'webSocketCreated') this.socket = true;
    }
    logs() {
      const l = [];
      let n = 0;
      for (let i = this.lines.length - 1; i >= 0; i--) { const [t, c] = this.lines[i]; n += t.length; if (n > 8000) break; l.unshift(c > 1 ? `${t} ×${c}` : t); }
      const older = this.lines.length - l.length;
      return older ? { logs: l, olderLogs: older } : { logs: l };
    }
    pending(since) { return [...this.open.values()].filter(r => ['mainFrame', 'subFrame', 'script', 'xhr'].includes(r.kind) && r.start >= since && !this.ended.some(e => e[0] === r.url && e[1] < since && e[2] >= since)).map(r => r.url); }
    async netIdle(o = {}) {
      const since = o.since || 0, end = now() + held(o.maxMs || 0, 0, 5000);
      for (let waited = false; ; waited = true) {
        const l = this.pending(since);
        if (!l.length || this.gone || now() >= end) return this.socket ? { waited, pending: l, socket: true } : { waited, pending: l };
        await sleep(10);
      }
    }
    // Scripts in it and in its frames.
    async ask(session, method, params, ms) { const r = await within(this.send(session, method, params), ms); if (r === LATE) throw new Error(`The page did not answer within ${ms}ms`); return r; }
    start(f, code, byValue = true) { const p = { expression: code, awaitPromise: true, returnByValue: byValue, userGesture: true }; if (f.world) p.contextId = f.world; return this.send(f.session, 'Runtime.evaluate', p); }
    async evalIn(f, code, ms) { const r = await within(this.start(f, code), ms); if (r === LATE) throw new Error(`The page did not answer within ${ms}ms`); return value(r); }
    eval(code, ms) { return this.evalIn(TOP, code, ms); }
    zoom() { return 1.2 ** this.level; }
    place() { return this.url.split(/[?#]/)[0]; }
    async watch() { if (!this.watched) { this.watched = true; await this.ask(null, 'Target.setAutoAttach', ATTACH, 2000).catch(() => {}); } }
    async hasForeign() { await this.watch(); return this.frames.size > 0; }
    async child(f, code) {
      try {
        const r = await within(this.start(f, code, false), 300), o = r === LATE ? null : r.result?.objectId;
        if (!o) return null;
        const id = (await this.ask(f.session, 'DOM.describeNode', { objectId: o }, 1000)).node.frameId;
        for (const [s, t] of this.frames) if (t === id) return { session: s, world: null };
        return { session: f.session, world: (await this.ask(f.session, 'Page.createIsolatedWorld', { frameId: id, worldName: 'terminalvibe-agent' }, 1000)).executionContextId };
      } catch { return null; }
    }
    keepFocus() { const on = this.locked || this.playing; if (on !== this.focus) { this.focus = on; this.send(null, 'Emulation.setFocusEmulationEnabled', { enabled: on }).catch(() => {}); } }
    lock(on) { this.locked = on; this.keepFocus(); this.send(null, 'Input.setIgnoreInputEvents', { ignore: on }).catch(() => {}); }
    async unfreeze(ms) {
      if (this.gone || await within(this.start(TOP, '0').catch(() => 0), ms) !== LATE || this.gone) return false;
      return await within(this.send(null, 'Runtime.terminateExecution').then(() => true, () => false), 2000) === true;
    }

    // ── Input: one thing after the other ──
    input(op, c) {
      const r = this.line.then(async () => {
        this.active++;
        try {
          if (this.gone) throw new Error('Browser page is not ready');
          this.ups = 0; this.endedUp = false; this.started = now();
          __say(this.key, 'calm', '{"ms":500}');
          const r = await this.play(op, c);
          r.ups = this.ups; r.frame = !this.endedUp;
          return r;
        } finally { this.active--; }
      });
      this.line = r.catch(() => {});
      return r;
    }
    async play(op, c) {
      if (op.op !== 'batch') { const r = await this.single(op, c); r.zoom = this.zoom(); return r; }
      const ops = op.ops, out = [], page = this.place(), zoom = this.zoom();
      if (!Array.isArray(ops) || ops.length < 1 || ops.length > 250) throw new Error('batch ops must be an array of 1–250 operations');
      for (let i = 0; i < ops.length; i++) {
        const o = ops[i], at = e => new Error(e.message.startsWith('[batch:') ? e.message : `[batch:${i}] ${e.message}`);
        try { this.check(); } catch (e) { throw at(e); }
        if (!o || typeof o !== 'object' || o.op === 'batch') throw new Error(`Invalid or nested op at batch[${i}]`);
        if (i > 0 && ['click', 'mouseDown', 'move', 'drag', 'wheel'].includes(o.op) && ['x', 'fromX', 'points'].some(k => o[k] !== undefined)) {
          const changed = this.place() !== page ? 'URL' : this.zoom() !== zoom ? 'zoom' : '';
          if (changed) throw new Error(`[batch:${i}] Page ${changed} changed during the batch: read the page again before the next step`);
        }
        try { out.push(await this.single(o, c)); } catch (e) { throw at(e); }
      }
      return { ok: true, count: out.length, zoom: this.zoom(), x: this.x, y: this.y, results: out };
    }
    check() { if (this.gone) throw new Error('Browser page was closed during input'); if (this.aborted > this.started) throw new Error(STOPPED); }
    abort() { this.aborted = now(); this.start(TOP, 'void(window.__tvStops=(window.__tvStops||0)+1)').catch(() => {}); this.release(); }
    dispatch(method, p) {
      const r = this.foreign;
      if (!r) { this.send(null, method, p).catch(() => {}); return; }
      if (typeof p.x === 'number') { p.x -= r.dx; p.y -= r.dy; }
      this.sent.push(this.send(r.session, method, p).catch(() => {})); // answered once the frame has handled it, so nothing is left for the page to settle
    }
    mouse(type, mods, more) {
      if (this.gone) throw new Error('Browser page was closed during input');
      const on = BUTTONS.filter(b => this.buttons.includes(b[0])), p = { type, x: this.x, y: this.y, modifiers: this.mods | mods, buttons: on.reduce((n, b) => n + b[1], 0) };
      if (type === 'mouseMoved') p.button = on[0]?.[0] || 'none';
      this.endedUp = type === 'mouseReleased';
      if (this.endedUp) this.ups++;
      this.dispatch('Input.dispatchMouseEvent', Object.assign(p, more));
    }
    key_(down, code, mods = 0, repeat = false) {
      if (this.gone) throw new Error('Browser page was closed during input');
      const m = this.mods | mods, [key, place, vk] = dom(code, (m & SHIFT) !== 0), p = { type: down ? 'rawKeyDown' : 'keyUp', modifiers: m, key, code: place, windowsVirtualKeyCode: vk };
      if (repeat) p.autoRepeat = true;
      this.endedUp = !down;
      if (!down) this.ups++;
      this.dispatch('Input.dispatchKeyEvent', p);
    }
    char(t, mods = 0) { this.endedUp = false; const m = this.mods | mods; this.dispatch('Input.dispatchKeyEvent', { type: 'char', modifiers: m, text: t === 'Return' ? '\r' : [...t].length === 1 && m & SHIFT ? shifted(t) : t }); }
    insert(t) { return this.ask(this.foreign?.session, 'Input.insertText', { text: t }, 10000); }
    to(x, y) { this.x = x ?? this.x; this.y = y ?? this.y; this.moved = true; }
    click(down, b, count, mods) { this.buttons = this.buttons.filter(x => x !== b); if (down) this.buttons.push(b); this.mouse(down ? 'mousePressed' : 'mouseReleased', mods, { button: b, clickCount: count }); }
    release() {
      const b = this.buttons, k = this.keys, m = this.mods;
      this.keys = [];
      try { for (const x of [...b]) this.click(false, x, 1, 0); for (const x of k) this.key_(false, x.code); this.letGo(m); } catch {}
    }
    letGo(mods) { for (const [m, code] of [...MODS].reverse()) if (mods & m) { this.mods &= ~m; try { this.key_(false, code); } catch {} } }
    async withMods(mods, f) {
      const added = mods & ~this.mods;
      try { for (const [m, code] of MODS) if (added & m) { this.mods |= m; this.key_(true, code); } return await f(); } finally { this.letGo(added); }
    }
    hold(k) {
      const mods = k.shifted ? SHIFT : 0, again = this.keys.some(x => x.code === k.code);
      if (!again) this.keys.push(k);
      this.key_(true, k.code, mods, again);
      if (k.text !== null && !k.unicode && !(this.mods & (CTRL | ALT | META))) this.char(k.text, mods);
    }
    dropKey(k) { this.keys = this.keys.filter(x => x.code !== k.code); try { this.key_(false, k.code, k.shifted ? SHIFT : 0); } catch {} }
    async withKeys(l, f) {
      const holds = k => this.keys.some(x => x.code === k.code), added = [];
      try { for (const k of l) if (!holds(k)) { added.push(k); this.hold(k); } return await f(); } finally { for (const k of added.reverse()) if (holds(k)) this.dropKey(k); } // an abort has let go of them already
    }
    async press(k, mods, holdMs) {
      if (k.unicode && !mods) return this.insert(k.text || '');
      return this.withMods(mods | (k.shifted ? SHIFT : 0) | (k.modifier || 0), async () => {
        if (k.modifier !== null) return sleep(holdMs);
        this.key_(true, k.code);
        if (k.text !== null && !(this.mods & (CTRL | ALT | META))) this.char(k.text);
        if (holdMs > 0) await sleep(holdMs);
        this.key_(false, k.code);
      });
    }
    // Frames of other sites are programs of their own: input goes to them.
    async focusedFrame() {
      if (!await this.hasForeign()) return null;
      let f = TOP;
      for (let i = 0; i < 6; i++) { const c = await this.child(f, ACTIVE); if (!c) break; f = c; }
      return f.session ? f : null;
    }
    async frameAt(x, y) {
      if (!await this.hasForeign()) return null;
      let f = TOP, root = null, dx = 0, dy = 0;
      for (let i = 0; i < 6; i++) {
        const el = `(((x, y) => { let el = document.elementFromPoint(x, y); for (let n; el && el.shadowRoot && (n = el.shadowRoot.elementFromPoint(x, y)) && n !== el; ) el = n; return el && el.tagName === 'IFRAME' ? el : null; })(${x - dx}, ${y - dy}))`;
        const b = await this.evalIn(f, `(el => { if (!el) return null; const r = el.getBoundingClientRect(); return [r.left + el.clientLeft, r.top + el.clientTop]; })(${el})`, 300).catch(() => null);
        if (!b) break;
        const c = await this.child(f, el);
        if (!c) break;
        dx += b[0]; dy += b[1];
        if (c.session !== f.session) root = c.session && { session: c.session, dx, dy };
        f = c;
      }
      return root && { ...root, inner: f };
    }
    async feels(r, x, y) {
      let done = null;
      this.start(r.inner, "new Promise(resolve => { const end = v => { removeEventListener('pointermove', on, true); clearTimeout(timer); resolve(v); }, on = () => end(true), timer = setTimeout(end, 4000, false); addEventListener('pointermove', on, true); })").then(v => { done = v.result?.value === true; }, () => { done = false; });
      for (let i = 0; i < 400 && done === null; i++) { this.send(r.session, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - r.dx, y: y - r.dy }).catch(() => {}); await sleep(12); }
      return done === true;
    }
    async route(op) {
      let r = null;
      if (['press', 'keyDown', 'keyUp', 'type', 'paste'].includes(op.op)) { const f = await this.focusedFrame(); if (f) r = { session: f.session, inner: f, dx: 0, dy: 0 }; }
      else if (['move', 'click', 'mouseDown', 'drag', 'wheel'].includes(op.op)) {
        if (this.buttons.length) return; // a held button keeps its frame
        const first = op.points?.[0], [px, py] = op.op !== 'drag' ? [op.x, op.y] : first ? [first.x, first.y] : [op.fromX, op.fromY], x = num(px) ?? this.x, y = num(py) ?? this.y;
        r = await this.frameAt(x, y);
        if (r && !await this.feels(r, x, y)) { this.foreign = null; throw new Error('The frame under this point takes no input yet (it may still be loading); wait a moment and retry'); }
      } else return;
      this.foreign = r;
    }
    async field(select) {
      const f = await this.focusedFrame() || TOP;
      return await this.evalIn(f, `(() => { let el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
        const password = !!(el && el.tagName === 'INPUT' && el.type === 'password'); if (password || !${select} || !el) return [password, false];
        if (el.isContentEditable) return [false, !!document.execCommand?.('selectAll', false, null)];
        if (typeof el.select === 'function') { try { el.select(); return [false, true]; } catch {} } return [false, false]; })()`, 3000).catch(() => null) || [false, false];
    }
    async single(op, c) {
      await this.route(op);
      try { return await this.act(op, c); } finally { const l = this.sent; this.sent = []; if (l.length) await within(Promise.all(l), 1000); }
    }
    async act(op, c) {
      const [mods, hold] = ['press', 'keyDown', 'keyUp'].includes(op.op) ? [0, []] : split(op.modifiers);
      if (!hold.length) return this.actWith(op, mods, c);
      return this.withMods(mods, () => this.withKeys(hold, () => this.actWith(op, 0, c)));
    }
    async actWith(op, mods, c) {
      const kind = op.op, z = this.zoom(), quiet = op.silentCursor === true, fast = !!op.fast, pts = l => l.map(p => ({ x: p[0], y: p[1] }));
      const emit = e => { if (quiet) return; e.zoom = z; if (op.label != null && e.kind !== 'moveStep' && e.kind !== 'dragMove') e.label = op.label; c(e); };
      const here = (k, more) => emit({ kind: k, x: this.x, y: this.y, ...more }), place = more => ({ ok: true, x: this.x, y: this.y, ...more });
      const holdMs = held(loose(op.holdMs), 0, 5000), clicks = whole(op.clickCount, 3);
      switch (kind) {
        case 'sleep': { const ms = held(loose(op.ms), 0, 10000); if (op.label) emit({ kind: 'wait' }); await sleep(ms); return { ok: true, waitedMs: ms }; }
        case 'releaseAll': this.release(); emit({ kind: 'release' }); return { ok: true };
        case 'zoom': {
          const was = this.level, level = op.zoom === 'reset' ? 0 : op.zoom === 'in' ? held(was + 0.5, -5, 5) : op.zoom === 'out' ? held(was - 0.5, -5, 5) : Math.log(loose(op.zoom) / 100) / Math.log(1.2);
          if (Math.abs(level - was) >= 0.001) {
            const width = () => this.eval('innerWidth', 1000).catch(() => null), before = await width();
            this.level = level;
            __say(this.key, 'zoom', JSON.stringify({ level }));
            for (let i = 0; i < 25 && await width() === before; i++) await sleep(8); // what is measured next must be the new layout's
          }
          return { ok: true };
        }
        case 'move': {
          const fx = num(op.fromX), fy = num(op.fromY), from = fx !== null && fy !== null ? [fx, fy] : [this.x, this.y];
          const n = fast ? 1 : held(round(num(op.segments) ?? 1), 1, 200), ms = fast ? 0 : held(num(op.durationMs) ?? 0, 0, 5000), end = [num(op.x) ?? this.x, num(op.y) ?? this.y];
          const stream = !quiet && ms > 0 && n > 1, t = performance.now();
          let told = t, fresh = [];
          if (stream) emit({ kind: 'moveStart', x: from[0], y: from[1] });
          for (let i = 1; i <= n; i++) {
            this.check();
            const f = i / n;
            this.to(from[0] + (end[0] - from[0]) * f, from[1] + (end[1] - from[1]) * f);
            this.mouse('mouseMoved', mods);
            if (stream) { fresh.push([this.x, this.y]); if (f < 1 && (ms / n >= 12 || performance.now() - told >= 12)) { told = performance.now(); here('moveStep', { pts: pts(fresh) }); fresh = []; } }
            if (f < 1) await sleep(t + ms * f - performance.now());
          }
          if (stream) here('moveEnd', { pts: pts(fresh) }); else here('move');
          return place();
        }
        case 'mouseDown': case 'mouseUp': {
          const b = button(op.button), there = this.moved && num(op.x) === this.x && num(op.y) === this.y, down = kind === 'mouseDown';
          this.to(num(op.x), num(op.y));
          this.mouse('mouseMoved', mods);
          if (down && !fast && !there) await sleep(12);
          this.click(down, b, clicks, mods);
          here(kind, { button: b });
          return place({ button: b, buttons: [...this.buttons] });
        }
        case 'click': {
          const b = button(op.button);
          this.to(num(op.x), num(op.y));
          await this.withMods(mods, async () => { this.mouse('mouseMoved', 0); for (let n = 1; n <= clicks; n++) { this.click(true, b, n, 0); if (holdMs > 0) await sleep(holdMs); this.click(false, b, n, 0); } });
          here('click', { button: b, clickCount: clicks });
          return place({ button: b, clickCount: clicks });
        }
        case 'drag': return this.drag(op, mods, fast, quiet, here, pts);
        case 'wheel': {
          this.to(num(op.x), num(op.y));
          const dx = num(op.dx) ?? 0, dy = num(op.dy) ?? 0, n = whole(op.steps, 40);
          here('wheel', { dx, dy });
          await this.withMods(mods, async () => { this.mouse('mouseMoved', 0); for (let i = 1; i <= n; i++) { this.mouse('mouseWheel', 0, { deltaX: round(dx / n), deltaY: round(dy / n) }); if (!fast && i < n) await sleep(12); } });
          return place();
        }
        case 'press': case 'keyDown': case 'keyUp': {
          const k = parse(String(op.key ?? ''), op.modifiers), own = k.key.modifier || 0;
          emit({ kind: 'key', action: kind, key: op.key, x: op.x, y: op.y });
          if (kind === 'press') {
            const n = whole(op.repeat, 50), all = async () => { for (let i = 1; i <= n; i++) { this.check(); await this.press(k.key, k.mods, holdMs); if (!fast && holdMs > 0 && i < n) await sleep(2); } };
            await (k.held.length ? this.withMods(k.mods, () => this.withKeys(k.held, all)) : all());
            return { ok: true, keyCode: k.key.code, repeat: n };
          }
          if (kind === 'keyDown') {
            for (const [m, code] of MODS) if ((k.mods | own) & m && (own === m || !(this.mods & m))) { this.mods |= m; this.key_(true, code); }
            if (!own) for (const x of [...k.held, k.key]) this.hold(x);
          } else {
            if (!own) for (const x of [k.key, ...k.held.reverse()]) this.dropKey(x);
            this.letGo(own || k.mods);
          }
          return { ok: true, keyCode: k.key.code, heldMods: MODS.filter(m => this.mods & m[0]).map(m => m[1].toLowerCase()), heldKeys: this.keys.map(x => x.code) };
        }
        case 'type': {
          const t = String(op.text ?? ''), clear = op.clear === true, delay = fast ? 0 : held(loose(op.delayMs), 0, 200);
          let selected = !!op.preSelected;
          if (!op.preChecked || this.foreign || clear && !selected) { const [password, did] = await this.field(clear && !selected); if (password) throw new Error(`Refusing to type into a ${NO_PASSWORD}`); selected ||= did; }
          emit({ kind: 'type', action: 'type', x: op.x, y: op.y });
          let used = delay > 0 || !!op.submit;
          if (clear) {
            if (!selected) { await this.press(resolve('a'), CTRL, 0); if (!fast) await sleep(14); used = true; }
            if (!t) { this.key_(true, 'Backspace'); this.key_(false, 'Backspace'); if (!fast) await sleep(10); used = true; }
          }
          if (delay > 0) { const l = [...t]; for (let i = 0; i < l.length; i++) { this.check(); await this.press(resolve(l[i] === '\n' ? 'Enter' : l[i] === '\t' ? 'Tab' : l[i]), 0, 0); if (i + 1 < l.length) await sleep(delay); } } else if (t) await this.insert(t);
          if (op.submit) await this.press(resolve('Enter'), 0, 0);
          return { ok: true, usedInputRouter: used };
        }
        case 'paste': {
          if ((!op.preChecked || this.foreign) && (await this.field(false))[0]) throw new Error(`Refusing to paste into a ${NO_PASSWORD}`);
          emit({ kind: 'type', action: 'paste', x: op.x, y: op.y });
          const t = String(op.text ?? ''), f = await this.focusedFrame() || TOP;
          const taken = await this.evalIn(f, `(() => { let el = document.activeElement; for (let next; (next = el?.shadowRoot?.activeElement || (el?.tagName === 'IFRAME' && el.contentDocument?.activeElement)); ) el = next; if (!el) return false;
            const win = el.ownerDocument.defaultView, data = new win.DataTransfer(); data.setData('text/plain', ${JSON.stringify(t)}); return !el.dispatchEvent(new win.ClipboardEvent('paste', { bubbles: true, cancelable: true, composed: true, clipboardData: data })); })()`, 10000);
          if (taken !== true && t) await this.insert(t);
          return { ok: true };
        }
      }
      throw new Error(`Unknown browser input op: ${kind}`);
    }
    async drag(op, mods, fast, quiet, here, pts) {
      const b = button(op.button);
      let l = Array.isArray(op.points) && op.points.length >= 2 ? op.points.map(p => [num(p?.x) ?? NaN, num(p?.y) ?? NaN]) : [[loose(op.fromX), loose(op.fromY)], [loose(op.toX), loose(op.toY)]], made = null;
      if (op.segments == null && op.durationMs == null && !fast) {
        const paints = await this.eval('document.hidden?false:new Promise(r=>requestAnimationFrame(a=>requestAnimationFrame(b=>r(b-a<60))))', 100).catch(() => false);
        const s = stroke(l, paints !== true);
        if (s.points.length >= 2) { made = s; l = s.points; }
      }
      if (l.some(p => Number.isNaN(p[0]) || Number.isNaN(p[1]))) throw new Error('Invalid drag points');
      const legs = l.length - 1, want = loose(op.segments), segs = fast || made ? legs : held(round(want || (l.length === 2 ? 12 : legs)), 1, 200);
      const ms = fast ? 0 : made ? made.ms : op.durationMs == null && l.length > 2 ? Math.min(280, legs * 18) : held(loose(op.durationMs), 0, 5000), per = l.length === 2 ? segs : Math.max(1, round(segs / legs)), total = per * legs, pause = ms / total, stream = !quiet && ms > 0;
      await this.withMods(mods, async () => {
        this.to(l[0][0], l[0][1]);
        this.mouse('mouseMoved', 0);
        if (!fast) await sleep(12);
        this.click(true, b, 1, 0);
        if (stream) here('dragStart', { button: b });
        const t = performance.now();
        let told = t, n = 0, fresh = [];
        try {
          for (let w = 1; w < l.length; w++) for (let i = 1; i <= per; i++) {
            this.check();
            const f = i / per, a = l[w - 1], z = l[w];
            this.to(a[0] + (z[0] - a[0]) * f, a[1] + (z[1] - a[1]) * f);
            this.mouse('mouseMoved', 0);
            n++;
            if (stream) { fresh.push([this.x, this.y]); if (n < total && (pause >= 12 || performance.now() - told >= 12)) { told = performance.now(); here('dragMove', { pts: pts(fresh) }); fresh = []; } }
            // One frame at least per move, or the page gets several as one and loses the ones between.
            if (n < total) { if (made) await sleep(Math.max(pause, 16)); else if (ms > 0) await sleep(t + ms * n / total - performance.now()); }
          }
        } catch (e) { if (this.buttons.includes(b)) this.click(false, b, 1, 0); throw e; }
        this.click(false, b, 1, 0);
        here('dragEnd', stream ? { button: b, pts: pts(fresh) } : { button: b, pts: pts(l), instant: true });
      });
      const info = made ? { count: l.length, spacing: made.spacing, simplified: made.simplified, snappedClosed: made.closed, durationMs: made.ms, emittedPoints: pts(l) } : { count: l.length, segments: total, legacy: true, ...(fast ? { fast: true } : {}) };
      return { ok: true, x: this.x, y: this.y, button: b, stroke: info };
    }

    // ── Pictures ──
    async shot(timeout) {
      const start = now(), info = this.eval('[innerWidth, innerHeight, devicePixelRatio || 1]', 5600).catch(() => null);
      await this.cover(true);
      try {
        for (let failed = 0; ;) {
          if (this.gone) throw new Error('Browser page is not ready');
          const left = timeout - (now() - start);
          if (left <= 0) throw new Error(`Screenshot timed out after ${timeout}ms`);
          try {
            const r = await within(this.send(null, 'Page.captureScreenshot', { format: 'png', optimizeForSpeed: true }), left);
            if (r === LATE) continue;
            if (!r.data) throw new Error('Browser page has no painted frame yet');
            const b = await createImageBitmap(await (await fetch(`data:image/png;base64,${r.data}`)).blob()), v = await within(info, 600), z = this.zoom(), n = (i, or) => Array.isArray(v) && v[i] > 0 ? v[i] : or;
            return { image: b, width: n(0, round(b.width / z)), height: n(1, round(b.height / z)), dpr: n(2, 0) };
          } catch (e) { if (++failed > 3) throw e; await sleep([30, 150, 450][failed - 1]); }
        }
      } finally { this.cover(false); }
    }
    /** What is painted over a page for the user is not part of it. */
    async cover(off) { await window.tvHosts.get(this.key)?._coverAgentCursor?.(off); }
    async capture(o = {}) {
      const n = (k, or) => round(loose(o[k])) || or, zoom = this.zoom();
      if (o.grid && typeof o.grid === 'object') {
        const g = { ...o.grid };
        if (!g.rect || typeof g.rect !== 'object') g.rect = o.rect;
        const c = await this.grid(g, 'grid'), out = { cols: c.cols, rows: c.rows }, r = rectOf(g.rect), two = x => round(x * 100) / 100;
        if (r) { out.rect = g.rect; out.cell = { w: two(r.width / c.cols), h: two(r.height / c.rows) }; }
        return { grid: { ...out, ...gridText(c, typeof g.tolerance === 'number' ? g.tolerance : 28) }, zoom };
      }
      const png = o.format === 'png', quality = held(n('quality', 65), 10, 100), s = await this.shot(typeof o.timeoutMs === 'number' ? held(o.timeoutMs, 1000, 60000) : 5000), rect = o.rect && typeof o.rect === 'object' ? rectOf(o.rect) : null;
      const exact = !rect && o.maxWidth == null && s.width >= 100, max = exact ? Math.min(1440, s.width) : held(n('maxWidth', 1024), 100, 2560);
      const [x, y, w, h] = rect ? part(s, rect) : [0, 0, s.image.width, s.image.height];
      const draw = async width => {
        const c = new OffscreenCanvas(width, width === w ? h : Math.max(1, round(h * width / w))), g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(s.image, x, y, w, h, 0, 0, c.width, c.height);
        return { w: c.width, h: c.height, b: new Uint8Array(await (await c.convertToBlob({ type: png ? 'image/png' : 'image/jpeg', quality: quality / 100 })).arrayBuffer()) };
      };
      let img = await draw(w > max || exact && w < max && max === s.width ? max : w);
      if (!png && o.maxBytes > 0) for (let i = 0, t = img.w; i < 3 && img.b.length > o.maxBytes && t > 100; i++) { t = Math.max(100, Math.floor(t * 0.75)); const e = await draw(w > t ? t : w); if (e.b.length >= img.b.length) break; img = e; }
      const view = { w: s.width, h: s.height }, css = rect && { x: round(Math.max(0, rect.x)), y: round(Math.max(0, rect.y)), width: Math.max(1, round(rect.width)), height: Math.max(1, round(rect.height)) };
      const scale = round(img.w / (css ? css.width : s.width) * 10000) / 10000, hash = hashOf(img.b), extra = { ...(s.dpr > 0 ? { dpr: s.dpr } : {}), ...(css ? { rect: css } : {}), hash };
      const m = { mimeType: png ? 'image/png' : 'image/jpeg', width: img.w, height: img.h, viewport: view, zoom, scale, ...extra, ...(css ? { clipped: true } : {}), coords: { viewport: view, image: { w: img.w, h: img.h }, scale, zoom, ...extra } };
      s.image.close();
      if (o.sinceHash === hash) m.unchanged = true; else m.data = b64(img.b);
      return m;
    }
    async grid(raw, place, free) {
      const max = free || 16384, int = v => { const n = typeof v === 'string' ? Number(v.trim() || NaN) : v; return Number.isInteger(n) && n >= 1 ? n : null; };
      const check = (c, r) => { if (c && r && c * r <= max) return [c, r]; throw new Error(`${place} needs whole numbers cols and rows (at most ${max} cells in all)`); };
      const pixels = raw.cols == null && raw.rows == null && !!free;
      let size = pixels ? null : check(int(raw.cols), int(raw.rows)), rect = null;
      if (raw.rect && typeof raw.rect === 'object') { rect = rectOf(raw.rect); if (!rect || rect.width < 1 || rect.height < 1) throw new Error('rect must be {x, y, width, height} in CSS pixels'); }
      const s = await this.shot(9000), r = rect || { x: 0, y: 0, width: s.width, height: s.height };
      if (r.x >= s.width || r.y >= s.height) throw new Error('The page has no painted frame there (is the rect inside the viewport?)');
      size ||= check(int(round(r.width)), int(round(r.height)));
      const share = pixels ? 1 : held(raw.sample == null ? 0.5 : loose(raw.sample) || 0.5, 0.05, 1), [x, y, w, h] = part(s, r), c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(s.image, x, y, w, h, 0, 0, w, h);
      s.image.close();
      return { cols: size[0], rows: size[1], rgb: sample(g.getImageData(0, 0, w, h).data, w, h, size[0], size[1], share) };
    }

    // ── What is in its frames ──
    async frameTexts(outline) {
      const BOXES = `(() => { const found = [], walk = root => { for (const el of root.querySelectorAll('*')) { if (el.tagName === 'IFRAME') found.push(el); if (el.shadowRoot) walk(el.shadowRoot); } }; walk(document);
        return found.map(el => { const r = el.getBoundingClientRect(), x = r.left + el.clientLeft, y = r.top + el.clientTop; let own = false; try { own = !!el.contentDocument; } catch {}
          const seen = r.width >= 20 && r.height >= 20 && r.right > 0 && r.bottom > 0 && x < innerWidth && y < innerHeight && (!el.checkVisibility || el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
          return { x, y, w: el.clientWidth, h: el.clientHeight, own, seen }; }); })()`;
      const NTH = "(n => { const found = [], walk = root => { for (const el of root.querySelectorAll('*')) { if (el.tagName === 'IFRAME') found.push(el); if (el.shadowRoot) walk(el.shadowRoot); } }; walk(document); return found[n]; })";
      const read = `(${__snapshot})(document,${JSON.stringify({ maxChars: outline ? 2500 : 800, maxLinks: 10, maxControls: 30, viewportOnly: true, ...(outline ? { outline: true } : {}) })})`, out = [];
      const visit = async (f, dx, dy, depth) => {
        const boxes = await this.evalIn(f, BOXES, 1500).catch(() => null) || [];
        for (let i = 0; i < boxes.length; i++) {
          const b = boxes[i];
          if (!b.seen || out.length >= 8) continue;
          const child = await this.child(f, `${NTH}(${i})`);
          if (!child) continue;
          const x = dx + b.x, y = dy + b.y, s = await this.evalIn(child, read, 1500).catch(() => null) || {};
          if (s.text || s.controls?.length || s.links?.length) {
            for (const l of ['controls', 'links']) for (const c of s[l] || []) if (Array.isArray(c.rect)) { c.rect[0] = round((c.rect[0] || 0) + x); c.rect[1] = round((c.rect[1] || 0) + y); }
            out.push({ url: s.url, rect: [round(x), round(y), b.w, b.h], text: s.text, ...(s.outline ? { outline: s.outline } : {}), controls: s.controls, links: s.links });
          }
          if (depth < 3) await visit(child, x, y, depth + 1);
        }
      };
      await this.watch();
      await visit(TOP, 0, 0, 0);
      return out;
    }

    // ── A script of the agent's, which may look and act many times ──
    async run(o, c) {
      if (o.stopAny) return { stopped: this.stopRun(o.reason) };
      let r;
      if (o.runId) { r = runs.find(x => x.id === String(o.runId) && x.page === this); if (!r) throw new Error(`No run "${o.runId}" on this page`); if (o.stop === true) this.stopRun('Stopped by the agent'); } else r = await this.startRun(o, c);
      await within(r.over, clampNum(o.waitMs, 0, 80000, 25000));
      const e = r.end, out = { runId: r.id, status: e ? e.status : 'running', elapsedMs: e ? e.ms : now() - r.started };
      if (e) { for (const k of ['reason', 'frozen', 'error']) if (e[k]) out[k] = e[k]; if (e.status === 'done' || e.value != null) out.value = e.value ?? null; }
      out.logs = r.logs; r.logs = [];
      if (r.dropped) { out.logsDropped = r.dropped; r.dropped = 0; }
      out.frames = r.frames; out.inputs = r.inputs;
      if (!e) out.next = `Still running. Call browser_run {runId:"${r.id}"} to wait for more, or add stop:true to end it.`;
      return out;
    }
    running() { return runs.find(r => r.page === this && !r.end); }
    stopRun(why) { const r = this.running(); if (!r) return false; r.stop = why ? String(why).slice(0, 200) : 'Stopped'; this.abort(); return true; }
    async startRun(o, c) {
      const on = this.running(), code = o.code;
      if (on) throw new Error(`Run ${on.id} is still going on this page. Wait for it with {runId:"${on.id}"}, or end it with {runId:"${on.id}", stop:true}.`);
      if (typeof code !== 'string' || !code.trim()) throw new Error('code must be JavaScript: the body of an async function that gets `tv`');
      if (code.length > 100000) throw new Error('code is too long (max 100000 characters)');
      const e = (await this.ask(null, 'Runtime.evaluate', { expression: `0&&(async(tv)=>{\n${code}\n})` }, 2000).catch(() => null))?.exceptionDetails;
      if (e) throw new Error(`The script does not parse: script.js:${e.lineNumber || 0} ${(code.split('\n')[(e.lineNumber || 1) - 1] || '').trim().slice(0, 200)} ${e.exception?.description || 'SyntaxError'}`);
      const r = { id: 'run' + hexId(3), page: this, max: clampNum(o.maxMs, 100, 600000, 60000), started: now(), stop: null, logs: [], dropped: 0, frames: 0, inputs: 0, end: null };
      while (runs.length >= 20) { const i = runs.findIndex(x => x.end); if (i < 0) break; runs.splice(i, 1); }
      runs.push(r);
      this.playing = true; this.keepFocus();
      const key = '__tvRun_' + hexId(8);
      r.over = this.drive(r, key, code, c).catch(x => ({ status: 'failed', error: String(x?.message || x) })).then(end => {
        end.ms = now() - r.started;
        this.send(null, 'Runtime.evaluate', { expression: `delete window[${JSON.stringify(key)}];0` }).catch(() => {});
        this.release();
        r.end = end;
        if (!this.running()) { this.playing = false; this.keepFocus(); } // unless the next run has begun
      });
      return r;
    }
    async drive(run, key, code, c) {
      const pages = this.pages, failed = error => ({ status: 'failed', error }), stopped = (reason, more) => ({ status: 'stopped', reason, ...more });
      const lost = () => this.gone ? 'The page was closed' : this.pages !== pages ? 'The page navigated away' : null;
      const why = () => run.stop || (this.gone ? 'The page was closed' : now() >= run.started + run.max ? `Reached maxMs (${run.max})` : this.aborted > run.started ? 'Stopped by the user or the agent' : null);
      const timer = setTimeout(() => { if (!run.end) this.abort(); }, run.max);
      const step = (replies, stop) => this.start(TOP, `window[${JSON.stringify(key)}](${JSON.stringify(replies)},${JSON.stringify(stop)})`).then(value);
      const frozen = (ms, last) => `The script froze the page for ${Math.floor((ms + 500) / 1000)}s without an await, so it was killed (the page works again). It got stuck after ${last}: look for a loop whose end condition is never met (a search that runs past the edge of the board, for example).`;
      let begun = null, replies = [], reason = null, told = 0, next = null, heardAt = now(), last = 'none', checking = null;
      this.start(TOP, `(${__run})(${JSON.stringify(key)},async(tv)=>{\n${code}\n},${__board});0`).then(value).catch(e => { begun = e; });
      try {
        for (;;) {
          if (begun && !lost()) return failed(`The script could not start: ${begun.message}`);
          if (!reason && (reason = why())) { told = now(); next = null; }
          if (reason && now() - told > 1000) return stopped(reason, await this.unfreeze(1500) ? { frozen: 'The script was stuck in a loop that never awaits; it was killed and the page works again.' } : {});
          if (!reason && !checking && now() - heardAt > 2000) { const since = heardAt; checking = { since, killed: null }; const mine = checking; this.unfreeze(8000).then(k => { mine.killed = k; }); }
          if (checking && checking.killed !== null) { if (checking.killed) return failed(frozen(now() - checking.since, last)); checking = null; heardAt = now(); }
          next ||= step(replies, reason).then(v => ({ v }), e => ({ e }));
          replies = [];
          const got = await within(next, 50);
          if (got === LATE) { const l = lost(); if (l) return stopped(l); continue; }
          next = null;
          if (got.e) { await sleep(100); const l = lost(); return l ? stopped(l) : failed(got.e.message); }
          heardAt = now();
          for (const m of got.v || []) {
            if (m.op !== 'log') last = `tv.${m.op} call #${m.id}`;
            if (m.op === 'log') { run.logs.push(String(m.text)); if (run.logs.length > 300) { run.logs.shift(); run.dropped++; } continue; }
            if (m.op === 'done') return reason ? stopped(reason, { value: m.value }) : { status: 'done', value: m.value };
            if (m.op === 'fail') return reason ? stopped(reason) : failed(String(m.error));
            try {
              const no = reason || why();
              if (no) throw new Error(no);
              const a = m.args || {};
              if (m.op === 'frame') {
                const g = await this.grid(a, 'tv.frame', 2000000);
                run.frames++;
                replies.push({ id: m.id, value: { cols: g.cols, rows: g.rows, rgb: b64(g.rgb), text: g.cols * g.rows <= 16384 ? gridText(g, clampNum(a.tolerance, 0, 255, 28)) : null } });
                continue;
              }
              const ops = runInput(m.op, a);
              let ups = 0;
              for (let i = 0; i < ops.length; i += 250) ups += (await this.input({ op: 'batch', ops: ops.slice(i, i + 250) }, c)).ups || 0;
              run.inputs += ops.length;
              replies.push({ id: m.id, value: { ups } });
            } catch (e) { replies.push({ id: m.id, error: e.message }); }
          }
        }
      } finally { clearTimeout(timer); }
    }
  }
  const runs = [];
  const hexId = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
  const clampNum = (v, lo, hi, or) => { const n = typeof v === 'string' ? Number(v.trim() || NaN) : v; return typeof n === 'number' && Number.isFinite(n) ? held(n, lo, hi) : or; };
  const rectOf = v => { const n = k => { const x = typeof v?.[k] === 'string' ? Number(v[k].trim() || NaN) : v?.[k]; return typeof x === 'number' && Number.isFinite(x) ? x : null; }, r = { x: n('x'), y: n('y'), width: n('width'), height: n('height') }; return Object.values(r).includes(null) ? null : r; };
  function part(s, r) {
    const W = s.image.width, H = s.image.height, kx = W / s.width, ky = H / s.height, x = held(round(r.x * kx), 0, W - 1), y = held(round(r.y * ky), 0, H - 1);
    return [x, y, held(round((r.x + r.width) * kx) - x, 1, W - x), held(round((r.y + r.height) * ky) - y, 1, H - y)];
  }
  const b64 = b => { let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); return btoa(s); };
  function hashOf(b) {
    let h1 = 0x811c9dc5, h2 = 0x01000193 ^ b.length;
    for (let i = 0; i < b.length; i++) { h1 = Math.imul(h1 ^ b[i], 0x01000193); h2 = Math.imul(h2 ^ b[i] + 1, 0x85ebca6b); }
    return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }
  function sample(px, w, h, cols, rows, share) {
    const out = new Uint8Array(cols * rows * 3), cw = w / cols, ch = h / rows, inset = (1 - share) / 2;
    const span = (i, size, max) => { const a = Math.min(max - 1, Math.floor((i + inset) * size)); return [a, Math.max(a + 1, Math.min(max, Math.ceil((i + 1 - inset) * size)))]; };
    for (let r = 0, o = 0; r < rows; r++) {
      const [y0, y1] = span(r, ch, h);
      for (let c = 0; c < cols; c++) {
        const [x0, x1] = span(c, cw, w), n = (y1 - y0) * (x1 - x0);
        let R = 0, G = 0, B = 0;
        for (let y = y0; y < y1; y++) for (let i = (y * w + x0) * 4, e = i + (x1 - x0) * 4; i < e; i += 4) { R += px[i]; G += px[i + 1]; B += px[i + 2]; }
        out[o++] = round(R / n); out[o++] = round(G / n); out[o++] = round(B / n);
      }
    }
    return out;
  }
  /** Cells that look alike get a letter; the one there is most of is ".". */
  function gridText(g, tolerance) {
    const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', groups = [], cell = [];
    for (let i = 0; i < g.rgb.length; i += 3) {
      let best = -1, far = 999;
      groups.forEach((k, j) => { const d = Math.max(Math.abs(k.c[0] - g.rgb[i]), Math.abs(k.c[1] - g.rgb[i + 1]), Math.abs(k.c[2] - g.rgb[i + 2])); if (d < far) { far = d; best = j; } });
      if (best < 0 || far > tolerance && groups.length <= LETTERS.length) { groups.push({ c: [g.rgb[i], g.rgb[i + 1], g.rgb[i + 2]], n: 0 }); best = groups.length - 1; }
      groups[best].n++;
      cell.push(best);
    }
    const order = groups.map((_, i) => i).sort((a, b) => groups[b].n - groups[a].n), name = [];
    order.forEach((i, n) => { name[i] = n ? LETTERS[Math.min(n - 1, LETTERS.length - 1)] : '.'; });
    const palette = {}, rows = [];
    for (const i of order) palette[name[i]] = '#' + groups[i].c.map(v => v.toString(16).padStart(2, '0')).join('');
    for (let r = 0; r < g.rows; r++) rows.push(cell.slice(r * g.cols, (r + 1) * g.cols).map(i => name[i]).join(''));
    return { palette, rows };
  }
  /** The input a `tv` call of a script stands for. */
  function runInput(op, a) {
    const n = k => { if (typeof a[k] !== 'number' || !Number.isFinite(a[k])) throw new Error(`${k} must be a number`); return a[k]; }, or0 = k => a[k] == null ? 0 : n(k);
    const at = name => { const o = { op: name, x: n('x'), y: n('y') }; if (name !== 'move' && name !== 'wheel') { if (a.button != null) o.button = a.button; if (Array.isArray(a.modifiers)) o.modifiers = a.modifiers; } return o; };
    switch (op) {
      case 'press': {
        const l = a.keys, out = [];
        if (!Array.isArray(l) || l.length < 1 || l.length > 200) throw new Error('press takes a key or a list of 1–200 keys');
        const gap = clampNum(a.gapMs, 0, 1000, 0), holdMs = clampNum(a.holdMs, 0, 5000, 0), repeat = clampNum(a.repeat, 1, 50, 1);
        l.forEach((k, i) => { k = String(k ?? ''); parse(k); if (gap > 0 && i) out.push({ op: 'sleep', ms: gap }); out.push({ op: 'press', key: k, holdMs, repeat, silentCursor: true }); }); // all are known before anything is sent
        return out;
      }
      case 'down': case 'up': return [{ op: op === 'down' ? 'keyDown' : 'keyUp', key: String(a.key ?? ''), silentCursor: true }];
      case 'type': return [{ op: 'type', text: String(a.text ?? '').slice(0, 10000) }];
      case 'click': return [{ ...at('click'), clickCount: clampNum(a.count, 1, 3, 1), holdMs: clampNum(a.holdMs, 0, 5000, 0) }];
      case 'move': case 'mouseUp': return [at(op)];
      case 'mouseDown': return [{ ...at(op), fast: true }];
      case 'wheel': return [{ ...at(op), dx: or0('dx'), dy: or0('dy') }];
      case 'drag': {
        if (!Array.isArray(a.points) || a.points.length < 2 || a.points.length > 200) throw new Error('drag takes 2–200 points');
        const points = a.points.map(p => { for (const k of ['x', 'y']) if (typeof p?.[k] !== 'number') throw new Error(`${k} must be a number`); return { x: p.x, y: p.y }; }), o = { op: 'drag', points };
        if (a.button != null) o.button = a.button;
        if (a.durationMs != null) { o.durationMs = clampNum(a.durationMs, 0, 5000, 0); o.segments = points.length - 1; }
        if (a.fast === true) o.fast = true;
        return [o];
      }
    }
    throw new Error(`Unknown tv call: ${op}`);
  }

  // ── All pages, and what the original's code calls on them ──
  const pages = new Map();
  const close = (p, off) => { p.gone = true; pages.delete(p.id); bySession.delete(p.session); if (off && p.session) cdp(null, 'Target.detachFromTarget', { sessionId: p.session }).catch(() => {}); };
  /** The app's pages: those that are new are joined, and a tab whose page was made anew is another page. */
  function know(id, key, target, url, level) {
    const p = pages.get(id);
    if (p && p.target === target) { p.level = level; return p; }
    if (p) close(p, false);
    if (!target) return null;
    const n = new Page(id, key, target, url, level);
    pages.set(id, n);
    return n;
  }
  const flights = new Map();
  async function call(ch, [t, o]) {
    const p = pages.get(t?.webContentsId);
    if (!p) throw new Error('Browser page is not ready');
    const c = e => tvHosts.get(p.key)?._liveAgentCursor({ target: t, ...e });
    switch (ch) {
      case 'browser:input': return p.input(o, c);
      case 'browser:input-abort': p.abort(); return { aborted: true };
      case 'browser:run': return p.run(o || {}, c);
      case 'browser:capture': { const k = p.id + JSON.stringify(o ?? null); let f = flights.get(k); if (!f) { f = p.capture(o || {}).finally(() => flights.delete(k)); flights.set(k, f); } return f; }
      case 'browser:frames': return p.frameTexts(o === true);
      case 'browser:logs': return p.logs();
      case 'browser:net-idle': return p.netIdle(o || {});
      case 'browser:agent-lock': return null;
      case 'browser:targetId': return { targetId: p.target, webContentsId: p.id };
    }
    throw new Error('Unknown operation');
  }
  return { know, close: id => { const p = pages.get(id); if (p) close(p, true); }, get: id => pages.get(id), call, cdp };
})();
