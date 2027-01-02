// What the original's page code (hands.full.js) finds around it: the app's calls, the browser tabs and the pages
// beside chats. This runs in a hidden page of the browser; what only the app can do is said to it over `__tvHands`.
window.__say = (key, what, v) => __tvHands(JSON.stringify({ say: what, key, v: JSON.parse(v) }));
// The page is hidden, which the original's code must not take to heart.
const document = { hidden: false, getElementById: () => null };
const requestAnimationFrame = f => setTimeout(f, 16);
const actOnBrowserPage = Object.assign(() => {}, { _tvSrc: window.__act }), snapshotBrowserPage = Object.assign(() => {}, { _tvSrc: window.__snapshot });
const tvOwn = new Map(), tvKnown = new Map(), tvHosts = window.tvHosts = new Map();
let tvCount = 2, tvTabs = 0, tvAsked = 0;
const knownAs = (key, tab) => { let k = tvKnown.get(key); if (!k) { if (tab) tvTabs = Math.max(tvTabs, +tab.slice(2) || 0); tvKnown.set(key, k = { wc: tvCount++, tab: tab || 'wt' + ++tvTabs }); } return k; };
const __new = (pane, url) => { const key = crypto.randomUUID(), k = knownAs(key); __say(key, 'new', JSON.stringify({ pane, url, tab: k.tab })); return JSON.stringify({ key, tabId: k.tab, wc: k.wc }); };
const __answer = t => { const v = JSON.parse(t), own = tvOwn.get(v.id); if (own) { tvOwn.delete(v.id); own(v); } else __tvHands(JSON.stringify({ answer: v })); };
const native = async (op, ...a) => {
  if (op === 'page') return tvPages.call(a[0], a[1]);
  const p = tvPages.get(a[0]);
  if (op === 'cdp') { if (!p) throw new Error('Browser page is not ready'); return p.send(null, a[1], a[2]); }
  throw new Error('Unknown operation');
};
// What the app says of the pane with pages an agent is about to use, or that has changed.
window.tvSync = (theme, pane, pages) => {
  window.tvTheme = theme;
  const l = pages.map(p => { const k = knownAs(p.key, p.tab); tvPages.know(k.wc, p.key, p.target, p.url, p.level || 0); return { ...p, tabId: k.tab, wc: k.wc }; });
  __sync(JSON.stringify({ ...pane, pages: l }));
};
window.tvAsk = (id, method, params) => __ask(JSON.stringify({ id, method, params }));
// Something the window's own code wants to know of a page: the answer comes back to it.
window.tvWant = (method, params) => new Promise(ok => { const id = 'own:' + ++tvAsked; tvOwn.set(id, ok); tvAsk(id, method, params); });
window.tvGone = key => { const k = tvKnown.get(key); if (!k) return; __event(key, 'closed', {}); tvPages.close(k.wc); tvHosts.delete(key); tvKnown.delete(key); };
window.tvEvent = (key, name, e) => { __event(key, name, e); if (name === 'takeover') tvHosts.get(key)?._takeoverAgent(!!e.on); };

const page_call = (ch, target, ...a) => native('page', ch, [target, ...a]);
const plain = o => JSON.parse(JSON.stringify(o ?? null));
window.electronAPI = {
  browserInput: (t, op) => page_call('browser:input', t, op), browserInputAbort: t => page_call('browser:input-abort', t),
  browserRun: (t, o) => page_call('browser:run', t, o), browserCapture: (t, o) => page_call('browser:capture', t, o),
  browserFrames: (t, outline) => page_call('browser:frames', t, outline), browserLogs: t => page_call('browser:logs', t),
  browserNetIdle: (t, o) => page_call('browser:net-idle', t, o), browserTargetId: t => page_call('browser:targetId', t),
  onBrowserCursorEvent: () => {},
};

/** A page as the original's <webview>. */
class WebView {
  constructor(page) { this.page = page; this.tagName = 'WEBVIEW'; this.heard = new Map(); }
  getWebContentsId() { return this.page.wc; }
  getURL() { return this.page.url; }
  getTitle() { return this.page.title; }
  canGoBack() { return this.page.back; }
  canGoForward() { return this.page.forward; }
  get clientWidth() { return this.page.w; }
  get clientHeight() { return this.page.h; }
  goBack() { __say(this.page.key, 'back', '{}'); }
  goForward() { __say(this.page.key, 'forward', '{}'); }
  reload() { __say(this.page.key, 'reload', '{}'); }
  stop() { __say(this.page.key, 'stop', '{}'); }
  async loadURL(url) { this.page.go(url); }
  set src(url) { this.page.go(url); }
  focus() {}
  blur() {}
  addEventListener(n, f) { let l = this.heard.get(n); if (!l) this.heard.set(n, l = new Set()); l.add(f); }
  removeEventListener(n, f) { this.heard.get(n)?.delete(f); }
  tell(n, e) { for (const f of [...this.heard.get(n) || []]) f(e); }
  async executeJavaScript(code) {
    const p = this.page;
    if (!p.up) {
      if (!p.url || p.url === 'about:blank') throw new Error('Browser page has not been opened or loaded');
      await new Promise((ok, no) => {
        const over = setTimeout(() => done(new Error('Browser page is not ready')), 20000);
        const done = e => { clearTimeout(over); for (const n of ['did-navigate', 'dom-ready', 'did-stop-loading']) this.removeEventListener(n, good); this.removeEventListener('did-fail-load', bad); e ? no(e) : ok(); };
        const good = () => done(), bad = e => { if (e?.errorCode !== -3) done(new Error(e?.errorDescription || 'Load failed')); };
        for (const n of ['did-navigate', 'dom-ready', 'did-stop-loading']) this.addEventListener(n, good);
        this.addEventListener('did-fail-load', bad);
      });
    }
    const r = await native('cdp', p.wc, 'Runtime.evaluate', { expression: String(code), awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Script failed to execute');
    return r.result?.value;
  }
}

// ── The cursor over a page: what the page code calls on its host. It is drawn in the page itself (over.js). ──
function cursorHost(host, page) {
  const at = () => tvPages.get(page.wc);
  // Runs in the page's own world for this, which is made when it is first drawn in.
  const run = async (what, ...a) => {
    const p = at();
    if (!p || p.gone) return false;
    const theme = window.tvTheme || {};
    const go = async () => {
      if (p.drawnIn !== p.pages || !p.world) {
        const w = await p.send(null, 'Page.createIsolatedWorld', { frameId: p.main, worldName: 'terminalvibe-over' });
        p.world = w.executionContextId; p.drawnIn = p.pages;
        await p.send(null, 'Runtime.evaluate', { expression: window.__tvOverSource, contextId: p.world });
      }
      const r = await p.send(null, 'Runtime.evaluate', { expression: `__tvOver.${what}(...${JSON.stringify([theme, ...a])})`, contextId: p.world, awaitPromise: true, returnByValue: true });
      return r.result?.value ?? false;
    };
    try { return await go(); } catch { p.world = 0; return false; }
  };
  const call = (name, ...a) => run('do', name, a);
  let batch = null, single = null, timer = 0, asking = false, seq = 0, still = 0, busy = false, shown = false;
  const gone = new Map();
  tvHosts.set(page.key, host);
  const stop = () => { seq++; clearTimeout(timer); timer = 0; batch = single = null; asking = false; };
  const next = (ms, n) => { clearTimeout(timer); timer = setTimeout(() => void look(n), ms); };
  // The cursor and the notes stay on what they mean while the page scrolls: looked at often while it moves.
  async function look(n) {
    timer = 0;
    if (n !== seq || asking || (!batch && !single)) return;
    if (!shown || busy) return next(shown ? 120 : 1000, n);
    asking = true;
    let moving = false;
    try {
      const s = batch ? await batch().catch(() => null) : await single().then(aim => aim?.found ? { cur: aim, moving: aim.moving } : null, () => null);
      if (n !== seq) return;
      if (s && !s.__tvError) { moving = !!s.moving; if (s.cur || s.notes) void run('follow', s.cur || null, s.notes || null); }
    } finally {
      asking = false;
      if (n === seq && (batch || single)) { still = moving ? 0 : still + 1; next(moving ? 24 : still > 8 ? 1000 : 300, n); }
    }
  }
  const start = () => { if (!timer && !asking) next(80, seq); };
  Object.assign(host, {
    _coverAgentCursor: off => shown ? run('hide', off) : null,
    _takeoverAgent: on => void run('takeover', on),
    _liveAgentCursor: e => { if (shown) void call('_liveAgentCursor', e); },
    _animateAgentCursor: aim => { shown = true; return call('_animateAgentCursor', plain(aim)); },
    _agentCursorPulse: kind => void call('_agentCursorPulse', kind),
    _setAgentCursorPressed: on => void call('_setAgentCursorPressed', !!on),
    _setAgentBusy: on => {
      on = !!on; const was = busy; busy = on; if (on) shown = true;
      __say(page.key, 'busy', JSON.stringify({ on }));
      void call('_setAgentBusy', on);
      if (was && !on && (batch || single)) next(16, seq);
    },
    _agentStepFailed: (label, reason) => void call('_agentStepFailed', String(label || ''), String(reason || '')),
    _agentOpening: url => { shown = true; void call('_agentOpening', url); },
    _hideAgentCursor: (now, o) => { if (!now) return; stop(); shown = false; __say(page.key, 'over', '{}'); void call('_hideAgentCursor', true, plain(o) || {}); },
    _clearAgentAnnotations: () => { void call('_clearAgentAnnotations'); },
    _agentAnnotate: s => {
      if (!s?.viewport?.w || !s?.viewport?.h || typeof s.text !== 'string' || !s.text) return false;
      const id = String(s.id || 'main').slice(0, 40);
      gone.get(id)?.(); gone.delete(id);
      if (s.onRemove) gone.set(id, s.onRemove);
      shown = true; void call('_agentAnnotate', { ...plain(s), id }); start();
      return true;
    },
    _followAgentTarget: f => { single = typeof f === 'function' ? f : null; if (single) start(); },
    _followAgentBatch: f => { batch = typeof f === 'function' ? f : null; if (batch) start(); },
    _stopAgentFollow: stop,
    _noteGone: id => { gone.get(id)?.(); gone.delete(id); },
    _over: () => { shown = false; stop(); },
  });
}

// ── The tabs and pages there are ──
const panes = new Map(), pages = new Map();
function pageOf(s, owner) {
  let p = pages.get(s.key);
  if (!p) {
    p = { key: s.key, up: false, go(url) { this.url = url; this.up = false; __say(this.key, 'go', JSON.stringify({ url })); } };
    p.view = new WebView(p);
    if (owner.type === 'browser') { p.host = owner; owner.page = p; }
    else {
      p.host = p;
      p.querySelector = q => q.includes('webview') ? p.view : q.includes('url') ? { get value() { return p.url; }, set value(_) {} } : { clientWidth: p.w, clientHeight: p.h };
    }
    cursorHost(p.host, p);
    pages.set(s.key, p);
  }
  const { takeover, left, ...rest } = s;
  Object.assign(p, rest);
  if (takeover !== undefined) p.host._tvTakeover = takeover;
  if (left !== undefined) p.host._tvLeft = left;
  p._webTabId = s.tabId; p._webReady = true;
  return p;
}
globalThis.__sync = json => {
  const s = JSON.parse(json);
  let t = panes.get(s.id);
  if (!t) {
    t = { id: s.id, type: s.type };
    if (s.type === 'browser') {
      t.browserContainer = { querySelector: q => q.includes('surface') ? t.page?.view : { clientWidth: t.page?.w, clientHeight: t.page?.h }, classList: { contains: () => !!t.page?.hidden } };
      t._loadUrl = async url => { t.url = url; t.page.go(url); };
    } else t.threadHistory = true;
    panes.set(s.id, t);
  }
  t.wsId = s.wsId; t.seen = s.seen; t.pages = s.pages.map(p => pageOf(p, t));
  if (t.page) t.url = t.page.url;
};
/** Something happened in a page. */
globalThis.__event = (key, name, json) => {
  const p = pages.get(key), e = typeof json === 'string' ? JSON.parse(json) : json;
  if (!p) return;
  if (name === 'closed') { p.host._over(); pages.delete(key); for (const t of panes.values()) t.pages = t.pages?.filter(x => x !== p); return; }
  if (name === 'takeover') { p.host._tvTakeover = e.on; if (e.on) { stopBrowserRun(p.host, 'The user took control of the page'); page_call('browser:input-abort', { webContentsId: p.wc }).catch(() => {}); } return; }
  if (name === 'over') return p.host._over();
  if (name === 'stop-run') { stopBrowserRun(p.host, e.reason); page_call('browser:input', { webContentsId: p.wc }, { op: 'releaseAll', silentCursor: true }).catch(() => {}); return; }
  if (name === 'note-gone') return p.host._noteGone(e.id);
  if (name === 'state') { Object.assign(p, e); return; }
  if (e.url !== undefined) p.url = e.url;
  if (name === 'did-navigate' || name === 'did-navigate-in-page' || name === 'did-fail-load') p.up = true;
  if (p.host.type === 'browser') p.host.url = p.url;
  p.view.tell(name, e);
};
const paneOf = p => { const t = panes.get(p.paneId); if (!t) throw new Error('Unknown paneId'); return t; };
const agentWebTabId = p => p?._webTabId || null;
const chatPanelWebPages = t => t?.pages || [];
const panelHostSeen = t => !!t.seen;
const activateChatPanelTab = (page, byAgent) => { for (const t of panes.values()) if (t.pages?.includes(page)) for (const p of t.pages) { p.hidden = p !== page; if (p === page) p._tvLeft = false; } __say(page.key, 'front', '{}'); };
function chatPanelWebPage(t, tabId) {
  const l = chatPanelWebPages(t);
  if (!l.length) return null;
  if (!tabId) return l.find(p => !p.hidden) || l[0];
  const p = l.find(p => agentWebTabId(p) === String(tabId));
  if (!p) return null;
  if (p.hidden && !p._tvLeft && panelHostSeen(t)) activateChatPanelTab(p, true);
  return p;
}
const chatPanelWebUrl = t => chatPanelWebPage(t)?.url || null;
const openChatBrowserPanel = (t, url) => { const p = pageOf({ ...JSON.parse(__new(t.id, url)), url, title: '', w: 1, h: 1, back: false, forward: false }, t); for (const o of t.pages) o.hidden = true; t.pages.push(p); p.hidden = !t.seen; return p; };
const agentCardIcon = (caller, owner, as) => as || 'pane:' + (caller || owner.id);
const registerLiveAgentCursor = (nt, host) => { if (host) host._agentCursorNativeTarget = nt; };
const stopBrowserRun = (host, reason) => { const nt = host?._agentCursorNativeTarget; if (nt) window.electronAPI.browserRun(nt, { stopAny: true, reason }).catch(() => {}); };
const chatRightPanelHost = t => t;
const saveState = () => {};
globalThis.__ask = json => {
  const { id, method, params } = JSON.parse(json);
  handleAgentRequest({ method, params }).then(result => __answer(JSON.stringify({ id, result: result ?? null })), e => __answer(JSON.stringify({ id, error: String(e?.message || e) || 'Unknown error' })));
};
