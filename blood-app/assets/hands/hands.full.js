async function runInGuest(surface, code, userGesture = false) {
let onNav, timer;
const lost = new Promise((_, reject) => {
onNav = () => { timer = setTimeout(() => reject(Object.assign(new Error('The page changed during the call'), { pageChanged: true })), 100); };
surface.addEventListener?.('did-navigate', onNav);
});
try { return await Promise.race([surface.executeJavaScript(code, userGesture), lost]); }
finally { clearTimeout(timer); surface.removeEventListener?.('did-navigate', onNav); }
}
const _agentSettling = new Map();
const _agentGuestReady = new WeakMap(); // webview -> Set<window key>
async function execGuestCached(surface, key, fn, arg, userGesture = false) {
const src = fn._tvSrc || (fn._tvSrc = fn.toString());
const payload = JSON.stringify(arg);
const runCached = () => runInGuest(surface, `(p=>{try{const r=window.${key};return r?Promise.resolve(p.settle&&(window.__tvSettle?window.__tvSettle(p.settle):new Promise(d=>setTimeout(d,25)))).then(()=>r(document,p)).catch(e=>({__tvError:String(e&&e.stack||e)})):{__tvInit:1}}catch(e){return{__tvError:String(e&&e.stack||e)}}})(${payload})`, userGesture);
const runFresh = () => runInGuest(surface, `(p=>{try{const f=(${src});window.${key}=f;return Promise.resolve(p.settle&&(window.__tvSettle?window.__tvSettle(p.settle):new Promise(d=>setTimeout(d,25)))).then(()=>f(document,p)).catch(e=>({__tvError:String(e&&e.stack||e)}))}catch(e){return{__tvError:String(e&&e.stack||e)}}})(${payload})`, userGesture);
const markReady = () => {
let set = _agentGuestReady.get(surface);
if (!set) {
set = new Set();
_agentGuestReady.set(surface, set);
const clear = () => set.clear();
surface.addEventListener?.('did-navigate', clear);
surface.addEventListener?.('dom-ready', clear);
}
set.add(key);
};
try {
const ready = _agentGuestReady.get(surface);
if (ready?.has(key)) {
const res = await runCached();
if (!res || res.__tvInit !== 1) return res;
}
const res = await runFresh();
markReady();
return res;
} catch (err) {
if (err?.pageChanged ? !userGesture : /destroyed|navigation|Script failed to execute/i.test(String(err?.message || err))) {
_agentGuestReady.get(surface)?.delete(key);
const res = await runFresh();
markReady();
return res;
}
throw err;
}
}
function warmBrowserGuest(surface, hasRead = false) {
try {
if (surface?.tagName?.toLowerCase() !== 'webview') return;
if (!hasRead) execGuestCached(surface, '__tvSnap2', snapshotBrowserPage, { noText: true, maxLinks: 0, maxControls: 0 }, false).catch(() => {});
execGuestCached(surface, '__tvAct2', actOnBrowserPage, { phase: 'hitTest', points: [] }, false).catch(() => {});
} catch {}
}

function waitWebviewNav(wv, mode, timeoutMs = 10000) {
if (!wv || typeof wv.addEventListener !== 'function') return Promise.resolve({ loaded: false, reason: 'No webview available' });
const ms = Math.max(100, Math.min(25000, Number.isFinite(timeoutMs) ? timeoutMs : 10000));
const readyEvent = mode === 'load' ? 'did-finish-load' : mode === 'history' ? 'did-navigate' : 'dom-ready';
return new Promise(resolve => {
let done = false;
const finish = value => {
if (done) return;
done = true;
clearTimeout(timer);
wv.removeEventListener(readyEvent, onOk);
wv.removeEventListener('did-navigate-in-page', onInPage);
wv.removeEventListener('did-fail-load', onFail);
resolve(value);
};
const onOk = () => finish({ loaded: true });
const onInPage = e => { if (e?.isMainFrame !== false) finish({ loaded: true, inPage: true }); };
const onFail = e => {
if (e && (e.errorCode === -3 || e.isMainFrame === false)) return;
finish({ loaded: false, loadError: e?.errorDescription || `Load failed (${e?.errorCode ?? 'unknown'})` });
};
wv.addEventListener(readyEvent, onOk);
wv.addEventListener('did-navigate-in-page', onInPage);
wv.addEventListener('did-fail-load', onFail);
const timer = setTimeout(() => finish({ loaded: false, timedOut: true }), ms);
});
}

function parseSnapshotOptions(raw = {}) {
const o = raw && typeof raw === 'object' ? raw : {};
const options = {
maxChars: o.maxChars ?? 20000,
offset: o.offset ?? 0,
...(o.full === true ? { full: true } : {}),
...(o.noText === true ? { noText: true } : {}),
...(o.noRects === true ? { noRects: true } : {}),
...(o.shadow === false ? { shadow: false } : {}),
...(o.viewportOnly === true ? { viewportOnly: true } : {}),
...(o.outline === true ? { outline: true, ...(o.whole === true ? { whole: true } : {}), ...(typeof o.find === 'string' && o.find.trim() ? { find: o.find.slice(0, 200) } : {}) } : {}),
...(typeof o.selector === 'string' && o.selector.trim() ? { selector: o.selector.trim() } : {}),
...(o.maxLinks !== undefined ? { maxLinks: o.maxLinks } : {}),
...(o.maxControls !== undefined ? { maxControls: o.maxControls } : {}),
};
if (!Number.isInteger(options.maxChars) || options.maxChars < 1 || options.maxChars > 100000 ||
!Number.isInteger(options.offset) || options.offset < 0) throw new Error('Use maxChars 1–100000 and a nonnegative integer offset');
if (options.selector !== undefined && options.selector.length > 500) throw new Error('selector must be max 500 chars');
return options;
}
function cacheSnapshotRefs(t, snapshot, host) {
try {
if (!t || !snapshot || snapshot.__tvError) return;
if (!Array.isArray(snapshot.links) && !Array.isArray(snapshot.controls)) return;
const refs = {};
const framed = (snapshot.frames || []).flatMap(f => [...f.links, ...f.controls].filter(c => !c.redacted).map(c => ({ ...c, frame: true })));
for (const item of [...(snapshot.links || []), ...(snapshot.controls || []), ...framed]) {
const r = item?.rect;
if (!item?.ref || !Array.isArray(r) || r.length < 4 || !(r[2] > 0) || !(r[3] > 0)) continue;
refs[item.ref] = { x: Math.round(r[0] + r[2] / 2), y: Math.round(r[1] + r[3] / 2), name: item.label || item.text || '', ...(item.frame ? { frame: true } : {}) };
}
const store = host || t;
store._tvRefsCache = { at: Date.now(), url: snapshot.url || '',
viewport: snapshot.viewport?.w > 0 ? { w: snapshot.viewport.w, h: snapshot.viewport.h } : null, refs };
if (Number.isInteger(snapshot.revision)) store._tvRev = snapshot.revision;
} catch {}
}
async function addFrames(snapshot, surface, t) {
if (!snapshot?.iframes) return;
delete snapshot.iframes;
try {
const target = surface?.tagName?.toLowerCase() === 'webview' ? { webContentsId: surface.getWebContentsId() } : t._viewCreated ? { viewId: t.id } : null;
const frames = target && await window.electronAPI?.browserFrames?.(target, snapshot.outline !== undefined);
for (const [i, f] of (snapshot.outline !== undefined && frames || []).entries()) if (f.outline) snapshot.outline += `\n== frame f${i}: ${f.url.slice(0, 80)} ==\n${f.outline.replace(/\[([lc]\d)/g, `[f${i}$1`)}`;
if (frames?.length) snapshot.frames = frames.map((f, i) => ({ ...f, ...Object.fromEntries(['controls', 'links'].map(k => [k, f[k].map(c => ({ ...c, ref: `f${i}${c.ref}` }))])) }));
} catch {}
}

async function readBrowserSurface(t, panelPage, rawOptions, settle = null) {
const result = await snapshotBrowserSurface(t, panelPage, rawOptions, settle);
if (rawOptions?.logs !== true) return result;
const surface = panelPage ? panelPage.querySelector('.cfp-webview') : t.browserContainer?.querySelector('.browser-surface');
try {
const target = surface?.tagName?.toLowerCase() === 'webview' ? { webContentsId: surface.getWebContentsId() } : t._viewCreated ? { viewId: t.id } : null;
if (!target || !window.electronAPI?.browserLogs) throw new Error('Logs need an open page in the TerminalVibe desktop app (restart it after an update)');
return { ...result, ...await window.electronAPI.browserLogs(target) };
} catch (error) { return { ...result, logsError: error.message }; }
}

async function snapshotBrowserSurface(t, panelPage, rawOptions, settle) {
const options = { ...parseSnapshotOptions(rawOptions), ...(settle ? { settle } : {}) };
if (panelPage) {
const metadata = { paneId: t.id, type: 'chat', via: 'chat-panel', ...(typeof agentWebTabId === 'function' ? { tabId: agentWebTabId(panelPage) } : panelPage._webTabId ? { tabId: panelPage._webTabId } : {}), storedUrl: typeof chatPanelWebUrl === 'function' ? chatPanelWebUrl(t) : null };
try {
const wv = panelPage.querySelector('.cfp-webview');
if (!wv) throw new Error('Browser page has not been opened or loaded');
const snapshot = await execGuestCached(wv, '__tvSnap2', snapshotBrowserPage, options, false);
if (snapshot?.__tvError) throw new Error(snapshot.__tvError);
await addFrames(snapshot, wv, t);
cacheSnapshotRefs(t, snapshot, panelPage);
return { ...metadata, accessible: true, ...snapshot };
} catch (error) {
return { ...metadata, accessible: false, reason: error.message,
note: 'Only stored metadata is available; do not infer page content or search terms from it.' };
}
}
const metadata = { paneId: t.id, type: 'browser', storedUrl: t.url };
try {
const surface = t.browserContainer?.querySelector('.browser-surface');
let snapshot;
if (surface?.tagName?.toLowerCase() === 'webview') {
snapshot = await execGuestCached(surface, '__tvSnap2', snapshotBrowserPage, options, false);
} else if (t._viewCreated && window.electronAPI?.browserRead) {
snapshot = await window.electronAPI.browserRead(t.id, options);
} else if (surface) {
const doc = surface.contentDocument;
if (!doc) throw new Error('Cross-origin iframe content is inaccessible');
snapshot = snapshotBrowserPage(doc, options);
} else throw new Error('Browser page has not been opened or loaded');
if (snapshot?.__tvError) throw new Error(snapshot.__tvError);
await addFrames(snapshot, surface, t);
try { if (snapshot?.viewport?.w > 0) t._tvVp = { w: snapshot.viewport.w, h: snapshot.viewport.h, zoom: t._tvVp?.zoom || 1 }; } catch {}
cacheSnapshotRefs(t, snapshot);
return { ...metadata, accessible: true, ...snapshot };
} catch (error) {
return { ...metadata, accessible: false, reason: error.message,
note: 'Only stored metadata is available; do not infer page content or search terms from it.' };
}
}

function parseScreenshotOptions(raw) {
if (raw === undefined || raw === false) return null;
if (raw !== true && (typeof raw !== 'object' || Array.isArray(raw) || raw === null)) throw new Error('screenshot must be boolean or options object');
const o = raw === true ? {} : raw;
if (o.format !== undefined && o.format !== 'jpeg' && o.format !== 'png') throw new Error('format must be "jpeg" or "png"');
if (o.quality !== undefined && (!Number.isInteger(o.quality) || o.quality < 10 || o.quality > 100)) throw new Error('quality must be an integer 10–100');
if (o.maxWidth !== undefined && (!Number.isInteger(o.maxWidth) || o.maxWidth < 100 || o.maxWidth > 2560)) throw new Error('maxWidth must be an integer 100–2560');
let rect;
if (o.rect !== undefined) {
const r = o.rect;
if (!r || typeof r !== 'object' || Array.isArray(r) || !Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.width) || !Number.isFinite(r.height) || r.x < 0 || r.y < 0 || r.width < 1 || r.height < 1) {
throw new Error('screenshot rect must be {x, y, width, height} with x,y >= 0 and width,height >= 1');
}
rect = { x: r.x, y: r.y, width: r.width, height: r.height };
}
return { format: o.format, quality: o.quality, maxWidth: o.maxWidth, ...(rect ? { rect } : {}),
...(o.grid !== undefined ? { grid: o.grid } : {}),
...(typeof o.sinceHash === 'string' && o.sinceHash && o.sinceHash.length <= 64 ? { sinceHash: o.sinceHash } : {}),
...(o.maxBytes !== undefined && Number.isInteger(o.maxBytes) && o.maxBytes >= 1024 && o.maxBytes <= 10485760 ? { maxBytes: o.maxBytes } : {}) };
}

async function captureBrowserSurface(t, panelPage, opts) {
if (typeof window === 'undefined' || !window.electronAPI?.browserCapture) throw new Error('Screenshots require the TerminalVibe desktop app');
const surface = panelPage ? panelPage.querySelector('.cfp-webview') : t.browserContainer?.querySelector('.browser-surface');
let captureTarget = null;
if (surface?.tagName?.toLowerCase() === 'webview' && typeof surface.getWebContentsId === 'function') {
try { const id = surface.getWebContentsId(); if (Number.isInteger(id)) captureTarget = { webContentsId: id }; } catch {}
} else if (t._viewCreated) {
captureTarget = { viewId: t.id };
}
if (!captureTarget) throw new Error('Browser page is not ready for screenshot');
return window.electronAPI.browserCapture(captureTarget, opts);
}

function agentBrowserUrl(value) {
let url;
try { url = typeof value === 'string' && new URL(value); } catch {}
if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Error('Browser url must be an absolute http(s) URL');
return url.href;
}
function refuseWhileUserHasControl(t, p) {
const pages = t.type === 'browser' ? [t] : typeof chatPanelWebPages !== 'function' ? [] : p.all === true ? chatPanelWebPages(t) : [chatPanelWebPage(t, p.tabId)];
if (pages.some(pg => pg?._tvTakeover)) throw new Error('User has taken control of this browser. Nothing was done. Ask them to press "Hand back" in the browser area before retrying.');
}
async function handleAgentRequest({ method, params: p = {} }) {
if (_agentSettling.has(p?.paneId)) await _agentSettling.get(p.paneId);
const t = paneOf(p);
const wsp = { id: t.wsId };
if (method === 'browserTarget') {
if (p.tabId !== undefined && (typeof p.tabId !== 'string' || !p.tabId.trim() || p.tabId.length > 64)) throw new Error('tabId must be a tab id string from list panelBrowser.tabs (e.g. "wt1")');
const panelPage = t.type !== 'browser' && t.threadHistory && typeof chatPanelWebPage === 'function' ? chatPanelWebPage(t, p.tabId) : null;
const surface = panelPage ? panelPage.querySelector('.cfp-webview') : t.browserContainer?.querySelector('.browser-surface');
let target = null;
try {
if (surface?.tagName?.toLowerCase() === 'webview' && typeof surface.getWebContentsId === 'function' && Number.isInteger(surface.getWebContentsId())) target = { webContentsId: surface.getWebContentsId() };
else if (!panelPage && t._viewCreated) target = { viewId: t.id };
} catch {}
if (!target || typeof window.electronAPI?.browserTargetId !== 'function') throw new Error('No browser page is open here for browser-harness to drive (open one with browser_navigate first)');
const { targetId } = await window.electronAPI.browserTargetId(target);
let url = '', title = '';
try { url = surface?.getURL?.() || ''; } catch {}
try { title = surface?.getTitle?.() || ''; } catch {}
return { paneId: t.id, type: panelPage ? 'chat' : 'browser', ...(panelPage ? { via: 'chat-panel', tabId: agentWebTabId(panelPage) } : {}),
...(target.webContentsId ? { webContentsId: target.webContentsId } : {}), targetId,
url: url || (panelPage ? (typeof chatPanelWebUrl === 'function' ? chatPanelWebUrl(t) : '') || '' : t.url || ''), title };
}
if (method === 'closeTab' || method === 'evaluate' || (method === 'navigate' && p.newTab !== true && (p.url !== undefined || p.action !== undefined))) refuseWhileUserHasControl(t, p);
if (method === 'navigate') {
const navAction = p.action !== undefined ? String(p.action).toLowerCase() : null;
if (navAction !== null && !['back', 'forward', 'reload', 'stop'].includes(navAction)) throw new Error('navigate action must be "back", "forward", "reload", or "stop"');
if (!navAction && p.url === undefined && (p.read || p.screenshot)) {
const page = t.threadHistory && typeof chatPanelWebPage === 'function' ? chatPanelWebPage(t, p.tabId) : null;
if (t.type !== 'browser' && !page) throw new Error('No browser page is open here yet; pass url to open one');
const shot = parseScreenshotOptions(p.screenshot);
const [snapshot, screenshot] = await Promise.all([p.read ? readBrowserSurface(t, page, p.read === true ? { maxChars: 4000 } : p.read) : null, shot ? captureBrowserSurface(t, page, shot) : null]);
return { paneId: t.id, navigated: false, ...(snapshot ? { url: snapshot.url, snapshot } : {}), ...(screenshot ? { screenshot } : {}) };
}
const url = navAction ? null : agentBrowserUrl(p.url);
if (p.wait !== undefined && p.wait !== false && p.wait !== true && p.wait !== 'dom' && p.wait !== 'load') throw new Error('wait must be true, false, "dom", or "load"');
if (p.read !== undefined && typeof p.read !== 'boolean' && (typeof p.read !== 'object' || Array.isArray(p.read) || p.read === null)) throw new Error('read must be boolean or snapshot options object');
const wantWait = navAction !== 'stop' && (p.wait === true || p.wait === 'dom' || p.wait === 'load' || ((!!p.read || !!p.screenshot) && p.wait !== false));
const readOpts = p.read === true ? { maxChars: 4000 } : (p.read || null);
if (readOpts) parseSnapshotOptions(readOpts);
const shotOpts = parseScreenshotOptions(p.screenshot);
const showOpening = host => {
if (typeof host?._agentOpening !== 'function') return;
host._agentIconHtml = agentCardIcon(p.callerPaneId, t, p.as);
host._agentOpening(url);
};
const runHistory = (wv, viewId) => {
if (wv?.tagName?.toLowerCase() === 'webview') {
if (navAction === 'back') { if (!wv.canGoBack?.()) return { navigated: false, reason: 'No previous page in history' }; wv.goBack(); }
else if (navAction === 'forward') { if (!wv.canGoForward?.()) return { navigated: false, reason: 'No forward page in history' }; wv.goForward(); }
else if (navAction === 'reload') wv.reload();
else if (navAction === 'stop') wv.stop?.();
_agentGuestReady.delete(wv);
return { navigated: true };
}
if (viewId && window.electronAPI) {
if (navAction === 'back') window.electronAPI.browserBack?.(viewId);
else if (navAction === 'forward') window.electronAPI.browserForward?.(viewId);
else if (navAction === 'reload') window.electronAPI.browserReload?.(viewId);
return { navigated: true };
}
return { navigated: false, reason: `Browser ${navAction} is unavailable for this pane` };
};
if (t.threadHistory && typeof chatPanelWebPage === 'function' && typeof openChatBrowserPanel === 'function') {
if (p.tabId !== undefined && (typeof p.tabId !== 'string' || !p.tabId.trim() || p.tabId.length > 64)) throw new Error('navigate tabId must be a tab id string from list/describe panelBrowser.tabs (e.g. "wt1")');
if (p.newTab !== undefined && typeof p.newTab !== 'boolean') throw new Error('navigate newTab must be boolean (true opens a NEW right-panel browser tab)');
const tabMetaOf = pg => pg && typeof agentWebTabId === 'function' ? { tabId: agentWebTabId(pg) } : (pg?._webTabId ? { tabId: pg._webTabId } : {});
const userLeft = p.newTab === true ? chatPanelWebPages(t).filter(pg => pg._tvLeft) : [];
let page = p.newTab === true && !navAction ? openChatBrowserPanel(t, url) : chatPanelWebPage(t, p.tabId);
if (p.newTab === true) for (const pg of chatPanelWebPages(t)) pg._tvLeft = userLeft.includes(pg); // the agent opened it, the user left nothing
if (p.tabId && !page && p.newTab !== true) throw new Error(`No right-panel browser tab "${p.tabId}" on this chat pane (see list panelBrowser.tabs)`);
if (navAction) {
if (!page) throw new Error('Chat pane has no open right-panel browser');
page._stopAgentFollow?.();
let wv = page.querySelector('.cfp-webview');
const waitMode = (navAction === 'back' || navAction === 'forward') && p.wait !== 'load' ? 'history' : p.wait;
let waitPromise = null, hist = null;
if (navAction === 'reload' && typeof wv?.executeJavaScript === 'function') {
let wedged = false;
try {
await Promise.race([
wv.executeJavaScript('1'),
new Promise((_, rej) => setTimeout(() => rej(new Error('reload ping timed out')), 1200)),
]);
} catch { wedged = true; }
if (wedged && typeof page._recreateWebview === 'function') {
const fresh = await page._recreateWebview();
wv = fresh || page.querySelector('.cfp-webview');
_agentGuestReady.delete(wv);
if (wantWait) waitPromise = waitWebviewNav(wv, waitMode, p.timeoutMs);
hist = { navigated: true };
}
}
if (!hist) {
waitPromise = wantWait ? waitWebviewNav(wv, waitMode, p.timeoutMs) : null;
hist = runHistory(wv, null);
}
if (!hist.navigated) return { paneId: t.id, type: 'chat', via: 'chat-panel', ...tabMetaOf(page), action: navAction, navigated: false, reason: hist.reason, url: chatPanelWebUrl?.(t) || '' };
const navState = waitPromise ? await waitPromise : null;
const feedback = Promise.all([
readOpts ? readBrowserSurface(t, page, readOpts) : null,
shotOpts && !navState?.timedOut ? captureBrowserSurface(t, page, shotOpts) : null,
]);
warmBrowserGuest(wv, !!readOpts);
const [snapshot, screenshot] = await feedback;
return { paneId: t.id, type: 'chat', via: 'chat-panel', ...tabMetaOf(page), action: navAction, url: chatPanelWebUrl?.(t) || '', navigated: true, ...(navState || {}), ...(snapshot ? { snapshot } : {}), ...(screenshot ? { screenshot } : {}) };
}
let waitPromise = null;
if (page) {
page._stopAgentFollow?.();
const wv = page.querySelector('.cfp-webview'), input = page.querySelector('.cfp-web-url');
if (input) input.value = url;
_agentGuestReady.delete(wv);
if (wantWait) waitPromise = waitWebviewNav(wv, p.wait, p.timeoutMs);
try { if (page._webReady && wv.loadURL) wv.loadURL(url)?.catch(() => {}); else wv.src = url; } catch { try { wv.src = url; } catch {} }
if (page.hidden !== false && !page._tvLeft && typeof activateChatPanelTab === 'function' && (typeof panelHostSeen !== 'function' || panelHostSeen(t))) activateChatPanelTab(page, true);
} else {
page = openChatBrowserPanel(t, url) || chatPanelWebPage(t);
if (wantWait && page) waitPromise = waitWebviewNav(page.querySelector('.cfp-webview'), p.wait, p.timeoutMs);
}
showOpening(page);
saveState();
const navState = waitPromise ? await waitPromise : null;
const feedback = Promise.all([
readOpts && page ? readBrowserSurface(t, page, readOpts) : null,
shotOpts && page && !navState?.timedOut ? captureBrowserSurface(t, page, shotOpts) : null,
]);
if (page) warmBrowserGuest(page.querySelector('.cfp-webview'), !!readOpts);
const [snapshot, screenshot] = await feedback;
return { paneId: t.id, type: 'chat', via: 'chat-panel', ...tabMetaOf(page), url: snapshot?.url || (typeof chatPanelWebUrl === 'function' ? chatPanelWebUrl(t) : null) || url, navigated: true,
...(navState || {}), ...(snapshot ? { snapshot } : {}), ...(screenshot ? { screenshot } : {}),
...(!wantWait ? { note: 'Navigation requested in the chat right-panel browser; page load success is not confirmed.' } : {}) };
}
if (t.type !== 'browser') throw new Error('Expected a browser pane or a chat pane (its right-panel browser opens merged in the chat tab)');
t._stopAgentFollow?.();
const surface = t.browserContainer?.querySelector('.browser-surface');
if (navAction) {
const waitMode = (navAction === 'back' || navAction === 'forward') && p.wait !== 'load' ? 'history' : p.wait;
const waitPromise = wantWait && surface?.tagName?.toLowerCase() === 'webview' ? waitWebviewNav(surface, waitMode, p.timeoutMs) : null;
const hist = runHistory(surface, t._viewCreated ? t.id : null);
if (!hist.navigated) return { paneId: t.id, type: 'browser', action: navAction, navigated: false, reason: hist.reason, url: t.url };
const navState = waitPromise ? await waitPromise : null;
const feedback = Promise.all([
readOpts ? readBrowserSurface(t, null, readOpts) : null,
shotOpts && !navState?.timedOut ? captureBrowserSurface(t, null, shotOpts) : null,
]);
warmBrowserGuest(surface, !!readOpts);
const [snapshot, screenshot] = await feedback;
const liveUrl = (surface?.tagName?.toLowerCase() === 'webview' ? (() => { try { return surface.getURL(); } catch { return ''; } })() : '') || snapshot?.url || t.url;
return { paneId: t.id, type: 'browser', action: navAction, url: liveUrl, navigated: true, ...(navState || {}), ...(snapshot ? { snapshot } : {}), ...(screenshot ? { screenshot } : {}) };
}
const waitPromise = wantWait && surface?.tagName?.toLowerCase() === 'webview' ? waitWebviewNav(surface, p.wait, p.timeoutMs) : null;
if (surface) _agentGuestReady.delete(surface);
showOpening(t);
if (t._loadUrl) await t._loadUrl(url);
else t.url = url; // A lazy, unopened tab loads this URL on first display.
saveState();
const navState = waitPromise ? await waitPromise : null;
const feedback = Promise.all([
readOpts ? readBrowserSurface(t, null, readOpts) : null,
shotOpts && !navState?.timedOut ? captureBrowserSurface(t, null, shotOpts) : null,
]);
warmBrowserGuest(surface, !!readOpts);
const [snapshot, screenshot] = await feedback;
const liveUrlAfterNav = snapshot?.url || (surface?.tagName?.toLowerCase() === 'webview' ? (() => { try { return surface.getURL(); } catch { return ''; } })() : '') || url;
return { paneId: t.id, type: 'browser', url: liveUrlAfterNav, navigated: true,
...(navState || {}), ...(snapshot ? { snapshot } : {}), ...(screenshot ? { screenshot } : {}),
...(!wantWait ? { note: 'Navigation requested; page load success is not confirmed.' } : {}) };
}
if (method === 'act') {
if (p.tabId !== undefined && (typeof p.tabId !== 'string' || !p.tabId.trim() || p.tabId.length > 64)) throw new Error('tabId must be a tab id string from list panelBrowser.tabs (e.g. "wt1")');
const panelPage = t.type !== 'browser' && t.threadHistory && typeof chatPanelWebPage === 'function' ? chatPanelWebPage(t, p.tabId) : null;
if (t.type !== 'browser' && !panelPage) throw new Error('Expected a browser pane or a chat pane with an open right-panel browser (navigate one there first)');
if (p.finish !== undefined && typeof p.finish !== 'boolean') throw new Error('finish must be boolean (true on the last act of a workflow fades the cursor)');
if (p.read !== undefined && typeof p.read !== 'boolean' && (typeof p.read !== 'object' || Array.isArray(p.read) || p.read === null)) throw new Error('read must be boolean or snapshot options object');
const isBatch = Array.isArray(p.steps) || Array.isArray(p.actions);
const isWheelTicks = p.action === 'wheel' && Number.isInteger(p.steps);
if (p.steps !== undefined && !isWheelTicks && (!isBatch || p.steps.length < 1 || p.steps.length > 100)) throw new Error('steps must be an array of 1–100 action objects');
if (p.actions !== undefined && (!Array.isArray(p.actions) || p.actions.length < 1 || p.actions.length > 100)) throw new Error('actions must be an array of 1–100 action objects (alias for steps)');
const paceMs = p.paceMs === undefined ? 0 : p.paceMs;
if (!Number.isFinite(paceMs) || paceMs < 0 || paceMs > 2000) throw new Error('paceMs must be 0–2000');
if (p.fast !== undefined && typeof p.fast !== 'boolean') throw new Error('fast must be boolean (true = turbo: skip hit-test pre-flight, cursor animation/follow, drag stroke pacing, and hover dwells)');
if (p.turbo !== undefined && typeof p.turbo !== 'boolean') throw new Error('turbo must be boolean (alias for fast)');
if (p.dryRun !== undefined && typeof p.dryRun !== 'boolean') throw new Error('dryRun must be boolean (true = resolve targets and return a plan without dispatching any input)');
if (p.baseRevision !== undefined && (!Number.isInteger(p.baseRevision) || p.baseRevision < 0)) throw new Error('baseRevision must be a nonnegative integer scene revision from the last browser_read/act result');
const fastGlobal = p.fast === true || p.turbo === true;
const readOpts = p.read === true ? { maxChars: 4000 } : (p.read || null);
if (readOpts) parseSnapshotOptions(readOpts);
const shotOpts = parseScreenshotOptions(p.screenshot);
const VALID_ACTIONS = ['click', 'dblclick', 'type', 'paste', 'select', 'check', 'scroll', 'wheel', 'hover', 'move', 'mouseDown', 'mouseUp', 'press', 'keyDown', 'keyUp', 'back', 'forward', 'reload', 'wait', 'waitFor', 'comment', 'drag', 'release', 'upload', 'inspect', 'zoom'];
const ACTION_ALIASES = {
left_click: { action: 'click', button: 'left' }, right_click: { action: 'click', button: 'right' },
middle_click: { action: 'click', button: 'middle' }, double_click: { action: 'dblclick', button: 'left' },
mouse_move: { action: 'move' }, key: { action: 'press' }, hotkey: { action: 'press' }, done: { action: 'release' },
};
const hasAnyTarget = obj => !!(obj && typeof obj === 'object' && !Array.isArray(obj) && (obj.ref !== undefined || obj.selector !== undefined || obj.text !== undefined || obj.label !== undefined || obj.role !== undefined || (Number.isFinite(obj.x) && Number.isFinite(obj.y))));
const checkTargetFields = (obj, prefix) => {
if (obj.selector !== undefined && (typeof obj.selector !== 'string' || !obj.selector.trim() || obj.selector.length > 500)) throw new Error(`${prefix}.selector must be a CSS selector string (max 500 chars)`);
if (obj.text !== undefined && (typeof obj.text !== 'string' || !obj.text.trim() || obj.text.length > 200)) throw new Error(`${prefix}.text must be non-empty text (max 200 chars)`);
if (obj.label !== undefined && (typeof obj.label !== 'string' || !obj.label.trim() || obj.label.length > 200)) throw new Error(`${prefix}.label must be non-empty text (max 200 chars)`);
if (obj.role !== undefined && (typeof obj.role !== 'string' || !/^[a-zA-Z][\w-]{0,31}$/.test(obj.role.trim()))) throw new Error(`${prefix}.role must be an ARIA role name (e.g. "button", "textbox", "tab")`);
if (obj.name !== undefined && (typeof obj.name !== 'string' || !obj.name.trim() || obj.name.length > 200)) throw new Error(`${prefix}.name must be non-empty text (max 200 chars)`);
if (obj.nth !== undefined && (!Number.isInteger(obj.nth) || obj.nth < 0 || obj.nth > 500)) throw new Error(`${prefix}.nth must be an integer 0–500`);
if (obj.exact !== undefined && typeof obj.exact !== 'boolean') throw new Error(`${prefix}.exact must be boolean`);
if (obj.offset !== undefined) {
if (!obj.offset || typeof obj.offset !== 'object' || Array.isArray(obj.offset) || !Number.isFinite(obj.offset.x) || !Number.isFinite(obj.offset.y) || Math.abs(obj.offset.x) > 10000 || Math.abs(obj.offset.y) > 10000) {
throw new Error(`${prefix}.offset must be {x, y} finite pixel offsets (max 10000)`);
}
}
if (obj.ref !== undefined && (typeof obj.ref !== 'string' || !/^(f\d)?[a-z]\d+$/.test(obj.ref))) throw new Error(`${prefix}.ref must be a ref from a browser read (e.g. "c0", "l2")`);
if (obj.x !== undefined || obj.y !== undefined) {
if (!Number.isFinite(obj.x) || !Number.isFinite(obj.y) || obj.x < 0 || obj.y < 0) throw new Error(`${prefix}.x and ${prefix}.y must be nonnegative page coordinates`);
}
};
const VALID_MODS = new Set(['ctrl', 'control', 'ctl', 'shift', 'alt', 'option', 'opt', 'meta', 'cmd', 'command', 'super', 'win', 'os', 'mod', 'cmdorctrl', 'commandorcontrol']);
const isMod = m => VALID_MODS.has(m.trim().toLowerCase());
const HELD_KEY = /^([ -~]|f([1-9]|1\d|2[0-4])|space|tab|enter|return|esc(ape)?|(arrow)?(up|down|left|right)|home|end|page(up|down))$/i;
const checkModifiers = mods => {
if (mods === undefined) return;
if (!Array.isArray(mods) || mods.length > 8 || mods.some(m => typeof m !== 'string' || !(isMod(m) || HELD_KEY.test(m)))) {
throw new Error('modifiers must be an array of keys to hold: ctrl, shift, alt, meta, mod, or a key like "Space", "w" or "ArrowUp"');
}
};
const checkButton = btn => {
if (btn === undefined) return;
if (typeof btn !== 'string' || !['left', 'right', 'middle'].includes(btn.toLowerCase())) {
throw new Error('button must be "left", "right", or "middle"');
}
};
const validateStep = s => {
if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('Each step must be an object');
let action = s.action;
const alias = ACTION_ALIASES[action];
if (alias) {
action = alias.action;
if (alias.button && s.button === undefined) s.button = alias.button;
}
if (!VALID_ACTIONS.includes(action)) throw new Error(`action must be one of ${VALID_ACTIONS.join(', ')} (aliases: ${Object.keys(ACTION_ALIASES).join(', ')})`);
if (Array.isArray(s.keys) && s.keys.length) {
if (s.keys.length > 8 || s.keys.some(k => typeof k !== 'string' || !k.trim() || k.length > 64)) throw new Error('keys must be an array of 1–8 key name strings (e.g. ["Control","Shift","z"])');
s.key = s.keys.join('+');
}
if ((!s.target || typeof s.target !== 'object' || Array.isArray(s.target)) && Number.isFinite(s.x) && Number.isFinite(s.y)) s.target = { x: s.x, y: s.y };
const target = (s.target && typeof s.target === 'object' && !Array.isArray(s.target)) ? s.target : {};
const hasTarget = hasAnyTarget(target);
if (['click', 'dblclick', 'hover', 'move', 'comment', 'select', 'check', 'upload', 'inspect'].includes(action) && !hasTarget) {
throw new Error(`${action} needs a target: {ref} from a browser read, {selector}, {role}, {text}, {label}, or {x, y} in page coordinates`);
}
if (action === 'waitFor' && !hasTarget && !(typeof s.urlContains === 'string' && s.urlContains.length) && !(typeof s.until === 'string' && s.until.trim().length)) {
throw new Error('waitFor needs a target, urlContains, or an until expression');
}
checkTargetFields(target, 'target');
checkModifiers(s.modifiers);
checkButton(s.button);
if (s.clickCount !== undefined && (!Number.isInteger(s.clickCount) || s.clickCount < 1 || s.clickCount > 3)) throw new Error('clickCount must be an integer 1–3');
if (s.holdMs !== undefined && (!Number.isFinite(s.holdMs) || s.holdMs < 0 || s.holdMs > 5000)) throw new Error('holdMs must be 0–5000');
if (s.fast !== undefined && typeof s.fast !== 'boolean') throw new Error('fast must be boolean');
if (s.turbo !== undefined && typeof s.turbo !== 'boolean') throw new Error('turbo must be boolean (alias for fast)');
if (action === 'type') {
if (typeof s.text !== 'string' || s.text.length > 10000) throw new Error('type needs text (max 10000 chars)');
if (s.delayMs !== undefined && (!Number.isFinite(s.delayMs) || s.delayMs < 0 || s.delayMs > 200)) throw new Error('type delayMs must be 0–200');
}
if (action === 'paste' && (typeof s.text !== 'string' || s.text.length > 100000)) throw new Error('paste needs text (max 100000 chars)');
if (action === 'select' && s.value === undefined && s.label === undefined && s.text === undefined && s.index === undefined) throw new Error('select needs value, label (or text), or index');
if (action === 'upload') {
if (!Array.isArray(s.files) || s.files.length < 1 || s.files.length > 20) throw new Error('upload needs files: an array of 1–20 {name, text|dataBase64, type?}');
for (let i = 0; i < s.files.length; i++) {
const f = s.files[i];
if (!f || typeof f !== 'object' || typeof f.name !== 'string' || !f.name.trim() || f.name.length > 255) throw new Error(`upload files[${i}] needs a name (max 255 chars)`);
if (f.text !== undefined && (typeof f.text !== 'string' || f.text.length > 5000000)) throw new Error(`upload files[${i}].text must be a string (max 5000000 chars)`);
if (f.dataBase64 !== undefined && (typeof f.dataBase64 !== 'string' || f.dataBase64.length > 7000000)) throw new Error(`upload files[${i}].dataBase64 must be a string (max 7000000 chars)`);
if (f.text === undefined && f.dataBase64 === undefined) throw new Error(`upload files[${i}] needs text or dataBase64`);
}
}
if (action === 'check' && s.checked !== undefined && typeof s.checked !== 'boolean') throw new Error('check checked must be boolean');
if (['press', 'keyDown', 'keyUp'].includes(action)) {
if (typeof s.key !== 'string' || !s.key.length || (s.key !== ' ' && !s.key.trim()) || s.key.length > 64) {
throw new Error(`${action} needs a key (e.g. "a", "Enter", "Ctrl+Shift+z", "Mod+a", "ArrowUp", "Space", "F2")`);
}
if (action === 'press' && s.repeat !== undefined && (!Number.isInteger(s.repeat) || s.repeat < 1 || s.repeat > 50)) throw new Error('press repeat must be an integer 1–50');
if (action === 'press' && s.holdMs !== undefined && (!Number.isFinite(s.holdMs) || s.holdMs < 0 || s.holdMs > 5000)) throw new Error('press holdMs must be 0–5000');
const pressKeys = String(s.key).toLowerCase().split('+').map(k => k.trim());
if (action === 'press' && pressKeys.some(k => ['delete', 'del', 'backspace', 'bksp'].includes(k)) && !(typeof s.probe === 'string' && s.probe.trim())) {
throw new Error(`press "${s.key}" is destructive and requires a "probe" on the same step (JS expression evaluated before/after, e.g. selection ids or scene element count) so the deletion is verified`);
}
}
if (action === 'comment') {
if (typeof s.text !== 'string' || !s.text.trim() || s.text.length > 300) throw new Error('comment needs text (max 300 chars)');
if (s.shape !== undefined && !['box', 'circle', 'none'].includes(s.shape)) throw new Error('comment shape must be box, circle or none');
if (s.id !== undefined && (typeof s.id !== 'string' || s.id.length > 40)) throw new Error('comment id must be a short string (max 40 chars)');
if (s.ttl !== undefined && (!Number.isFinite(s.ttl) || s.ttl < 0 || s.ttl > 300)) throw new Error('comment ttl must be seconds 0–300 (0 persists until finish)');
}
if (action === 'scroll' || action === 'wheel') {
for (const axis of ['dy', 'dx']) if (s[axis] !== undefined && (!Number.isFinite(s[axis]) || Math.abs(s[axis]) > 100000)) throw new Error(`${axis} must be a finite pixel amount (max 100000)`);
const wheelTicks = s.ticks !== undefined ? s.ticks : s.steps;
if (action === 'wheel' && wheelTicks !== undefined && (!Number.isInteger(wheelTicks) || wheelTicks < 1 || wheelTicks > 40)) throw new Error('wheel ticks/steps must be an integer 1–40');
if (action === 'wheel' && !s.dx && s.dy && s.modifiers?.some(m => m.trim().toLowerCase() === 'shift')) { s.dx = s.dy; s.dy = 0; }
}
if (action === 'zoom' && !['in', 'out', 'reset'].includes(s.zoom) && !(Number.isFinite(s.zoom) && s.zoom >= 25 && s.zoom <= 500)) {
throw new Error('zoom needs zoom: "in", "out", "reset", or a percentage 25–500 (e.g. 150)');
}
if (action === 'move' || action === 'hover') {
if (s.segments !== undefined && (!Number.isInteger(s.segments) || s.segments < 1 || s.segments > 200)) throw new Error(`${action} segments must be an integer 1–200`);
if (s.durationMs !== undefined && (!Number.isFinite(s.durationMs) || s.durationMs < 0 || s.durationMs > 5000)) throw new Error(`${action} durationMs must be 0–5000`);
}
if (action === 'drag') {
const hasPoints = Array.isArray(s.points);
if (hasPoints) {
if (s.points.length < 2 || s.points.length > 200) throw new Error('drag points must be an array of 2–200 targets');
for (let i = 0; i < s.points.length; i++) {
if (!hasAnyTarget(s.points[i])) throw new Error(`drag points[${i}] needs {ref|selector|text|label|x,y}`);
checkTargetFields(s.points[i], `points[${i}]`);
}
} else {
if (!hasTarget) throw new Error('drag needs a target (start) and "to" (end), or a "points" array of 2–200 points');
const to = (s.to && typeof s.to === 'object' && !Array.isArray(s.to)) ? s.to : {};
if (!hasAnyTarget(to)) throw new Error('drag needs a "to" target: {ref} from a browser read, {selector}, {text}, {label}, or {x, y} in page coordinates');
checkTargetFields(to, 'to');
}
if (s.segments !== undefined && (!Number.isInteger(s.segments) || s.segments < 1 || s.segments > 200)) throw new Error('drag segments must be an integer 1–200');
if (s.durationMs !== undefined && (!Number.isFinite(s.durationMs) || s.durationMs < 0 || s.durationMs > 5000)) throw new Error('drag durationMs must be 0–5000');
if (s.html5 !== undefined && typeof s.html5 !== 'boolean') throw new Error('drag html5 must be boolean');
}
if (s.probe !== undefined && (typeof s.probe !== 'string' || !s.probe.trim() || s.probe.length > 10000)) throw new Error('probe must be a JS expression string (max 10000 chars), evaluated in the page before and after the step');
if (s.checkpoint !== undefined && s.checkpoint !== false) {
const cp = s.checkpoint === true ? {} : s.checkpoint;
if (!cp || typeof cp !== 'object' || Array.isArray(cp)) throw new Error('checkpoint must be true or {read?, screenshot?, probe?}');
if (cp.read !== undefined && cp.read !== false) parseSnapshotOptions(cp.read === true ? {} : cp.read);
if (cp.screenshot !== undefined && cp.screenshot !== false) parseScreenshotOptions(cp.screenshot);
if (cp.probe !== undefined && (typeof cp.probe !== 'string' || !cp.probe.trim() || cp.probe.length > 10000)) throw new Error('checkpoint.probe must be a JS expression string (max 10000 chars)');
}
let waitMs = 500;
if (action === 'wait') {
waitMs = s.ms === undefined ? 500 : s.ms;
if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > 10000) throw new Error('wait ms must be an integer 0–10000');
}
if (action === 'waitFor') {
if (s.timeoutMs !== undefined && (!Number.isFinite(s.timeoutMs) || s.timeoutMs < 0 || s.timeoutMs > 15000)) throw new Error('waitFor timeoutMs must be 0–15000');
if (s.enabled !== undefined && typeof s.enabled !== 'boolean') throw new Error('waitFor enabled must be boolean');
if (s.urlContains !== undefined && (typeof s.urlContains !== 'string' || !s.urlContains.length || s.urlContains.length > 500)) throw new Error('waitFor urlContains must be a non-empty string (max 500 chars)');
if (s.until !== undefined && (typeof s.until !== 'string' || !s.until.trim() || s.until.length > 10000)) throw new Error('waitFor until must be a non-empty JS expression string (max 10000 chars), evaluated in the page until truthy');
if (s.until !== undefined && (hasTarget || s.urlContains !== undefined || s.gone !== undefined || s.enabled !== undefined)) throw new Error('waitFor until cannot be combined with target, urlContains, gone, or enabled');
}
return { s, action, target, hasTarget, waitMs };
};
const rawSteps = isBatch ? (p.steps || p.actions) : [p];
const steps = rawSteps.map(validateStep);
if (typeof actOnBrowserPage !== 'function') return { paneId: t.id, ...(isBatch ? { ok: false, results: [] } : { action: steps[0].action, acted: false }), reason: 'The running page lacks browserAct support; refresh the page or restart Electron to load the update.' };
if (panelPage && panelPage.hidden !== false && !panelPage._tvLeft && typeof activateChatPanelTab === 'function' && (typeof panelHostSeen !== 'function' || panelHostSeen(t))) activateChatPanelTab(panelPage, true);
const cursorHost = panelPage || t;
if (cursorHost) cursorHost._agentCursorWsId = wsp.id;
if (cursorHost && typeof agentCardIcon === 'function') cursorHost._agentIconHtml = agentCardIcon(p.callerPaneId, t, p.as);
const hasLiveCursor = () => typeof window !== 'undefined' && typeof window.electronAPI?.onBrowserCursorEvent === 'function' && typeof cursorHost._liveAgentCursor === 'function';
const via = panelPage ? { via: 'chat-panel', ...(typeof agentWebTabId === 'function' ? { tabId: agentWebTabId(panelPage) } : panelPage._webTabId ? { tabId: panelPage._webTabId } : {}) } : {};
const aimUrl = () => panelPage ? (typeof chatPanelWebUrl === 'function' ? chatPanelWebUrl(t) : '') || '' : t.url;
if (cursorHost._tvTakeover) {
const reason = 'User has taken control of this browser (lock released via "Take control"). Ask the user to hand control back ("Hand back to agent" in the browser area) before retrying.';
return isBatch ? { paneId: t.id, ok: false, count: 0, total: steps.length, failedIndex: 0, reason, ...via, results: [] } : { paneId: t.id, action: steps[0].action, acted: false, reason, ...via, url: aimUrl() };
}
const getSurface = () => panelPage ? panelPage.querySelector('.cfp-webview') : t.browserContainer?.querySelector('.browser-surface');
const getNativeTarget = () => {
if (typeof window === 'undefined' || !window.electronAPI?.browserInput) return null;
const surface = getSurface();
let nt = null;
if (surface?.tagName?.toLowerCase() === 'webview' && typeof surface.getWebContentsId === 'function') {
try { const id = surface.getWebContentsId(); if (Number.isInteger(id)) nt = { webContentsId: id }; } catch {}
} else if (t._viewCreated) {
nt = { viewId: t.id };
}
if (nt && typeof registerLiveAgentCursor === 'function') registerLiveAgentCursor(nt, cursorHost, wsp.id);
return nt;
};
let unsettled = null;
let watchId = 0, touched = false;
const noteInput = res => { unsettled = { ups: (unsettled?.ups || 0) + (res?.ups || 0), frame: res?.frame !== false }; };
const takeUnsettled = () => { const s = unsettled; unsettled = null; return s; };
const runGuest = async (params, userGesture = false, passive = false) => {
if (unsettled && !passive && params.phase !== 'follow' && params.phase !== 'releaseAll') params = { ...params, settle: takeUnsettled() };
if (watchId && !passive && params.watch === undefined && !['follow', 'releaseAll'].includes(params.phase)) params = { ...params, watch: watchId };
const surface = getSurface();
if (surface?.tagName?.toLowerCase() === 'webview') {
return execGuestCached(surface, '__tvAct2', actOnBrowserPage, params, userGesture);
} else if (t._viewCreated && window.electronAPI?.browserAct) {
return window.electronAPI.browserAct(t.id, params);
} else if (surface) {
const doc = surface.contentDocument;
if (!doc) throw new Error('Cross-origin iframe content is inaccessible');
return actOnBrowserPage(doc, params);
}
throw new Error('Browser page has not been opened or loaded');
};
const runWaitUntil = async (expression, timeoutMs) => {
const surface = getSurface();
const build = typeof browserWaitUntilProgram === 'function' ? browserWaitUntilProgram : actOnBrowserPage?.browserWaitUntilProgram;
if (typeof build !== 'function') throw new Error('The running page lacks waitFor until support; refresh the page or restart Electron to load the update.');
if (surface?.tagName?.toLowerCase() === 'webview') {
const ms = Math.max(500, Math.min(17000, timeoutMs + 3000)), end = Date.now() + timeoutMs;
let timer = 0;
const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`waitFor until got no reply after ${ms}ms`)), ms); });
const poll = left => runInGuest(surface, build(expression, left)).catch(err => {
if (err.pageChanged) return poll(Math.max(0, end - Date.now()));
throw err;
});
try { return await Promise.race([poll(timeoutMs), timeout]); }
finally { clearTimeout(timer); }
} else if (t._viewCreated && window.electronAPI?.browserAct) {
return window.electronAPI.browserAct(t.id, { phase: 'waitUntil', until: expression, timeoutMs });
} else if (surface) {
const doc = surface.contentDocument;
if (!doc) throw new Error('Cross-origin iframe content is inaccessible');
return await doc.defaultView.eval(build(expression, timeoutMs));
}
throw new Error('Browser page has not been opened or loaded');
};
const unseen = () => panelPage ? panelPage.hidden === true || (typeof panelHostSeen === 'function' && !panelHostSeen(t)) : !!t.browserContainer?.classList?.contains('agent-ghost');
const haltReason = err => cursorHost._tvTakeover ? 'User took control of the browser (lock released via "Take control"); the action was not completed'
: actAborted() || /Aborted \(actAbort/.test(err?.message || '') ? 'Aborted (actAbort/stop requested); held inputs released' : '';
const neverSent = err => /Refusing|takes no input|trailing|modifier|button|Unknown|Invalid|batch/i.test(err?.message || '');
const sendNative = async (nt, op) => {
if (haltReason()) throw new Error(haltReason());
return window.electronAPI.browserInput(nt, op);
};
const runNative = (op) => {
const nt = getNativeTarget();
return nt ? sendNative(nt, op) : null;
};
let lastZoom = t._tvVp?.zoom || 1, lastViewport = null, lastUrl = null, lastTitle = '';
const flushIfDirty = async (maxMs = 75) => {
if (!unsettled) return;
try {
const ht = await Promise.race([
runGuest({ phase: 'hitTest', points: [] }, false),
new Promise(resolve => setTimeout(() => resolve(null), maxMs)),
]);
if (ht?.viewport?.w > 0 && ht?.viewport?.h > 0) lastViewport = { w: ht.viewport.w, h: ht.viewport.h };
noteRevision(ht?.revision);
} catch {}
};
const revHost = panelPage || t;
const getRev = () => revHost._tvRev;
const forgetLayout = () => { revHost._tvRefsCache = null; lastViewport = null; };
const convertRefTarget = tgt => {
if (!tgt || typeof tgt !== 'object' || typeof tgt.ref !== 'string') return tgt;
if (tgt.selector !== undefined || tgt.text !== undefined || tgt.label !== undefined || tgt.role !== undefined || tgt.offset !== undefined) return tgt;
const c = revHost._tvRefsCache;
if (!c || Date.now() - c.at > 60000) return tgt;
const hit = c.refs?.[tgt.ref];
if (!hit || (!hit.frame && !fastGlobal)) return tgt;
try {
const surf = getSurface();
if (surf?.tagName?.toLowerCase() === 'webview') {
const liveUrl = surf.getURL?.();
if (liveUrl && c.url && liveUrl !== c.url) return tgt;
}
} catch {}
if (c.viewport && (hit.x < 0 || hit.y < 0 || hit.x >= c.viewport.w || hit.y >= c.viewport.h)) return tgt;
return { x: hit.x, y: hit.y, ...(hit.frame ? { frame: true } : { own: true }) };
};
const convertStepRefs = step => {
const { s, action } = step;
const intoFrame = /^f\d/.test(step.target?.ref || '') && ['type', 'paste', 'press'].includes(action);
if (!intoFrame && !['click', 'dblclick', 'mouseDown', 'mouseUp', 'hover', 'move', 'wheel', 'drag'].includes(action)) return;
if (step.target?.ref) {
const p = convertRefTarget(step.target);
if (p !== step.target) {
step.refKind = p.frame ? 'frame' : 'own';
step.target = { x: p.x, y: p.y };
}
}
if (action === 'drag') {
if (Array.isArray(s.points)) {
const pts = s.points.map(q => { const c = convertRefTarget(q); return c === q ? q : { x: c.x, y: c.y }; });
if (pts.some((p, i) => p !== s.points[i])) s.points = pts;
} else if (s.to?.ref) {
const p = convertRefTarget(s.to);
if (p !== s.to) s.to = { x: p.x, y: p.y };
}
}
};
const actAborted = () => !!(t._tvActAbort || cursorHost._tvActAbort);
const REPEAT_GUARDED = new Set(['click', 'dblclick', 'drag']);
const repeatSeenThisCall = new Set();
let fenceChecked = false; // baseRevision live-ping runs once per act call (the batch's own mutations must not self-fence)
const repeatSig = step => {
const cell = step.action === 'drag' ? 1 : 16;
const bucket = p => !p ? '' : (p.ref || p.selector || p.text || p.label || p.role || p.name || '')
+ (Number.isFinite(p.x) ? `@${Math.round(p.x / cell)}:${Math.round(p.y / cell)}` : '')
+ (p.nth !== undefined ? `#${p.nth}` : '') + (p.exact ? '!' : '')
+ (p.offset ? `o${p.offset.x},${p.offset.y}` : '');
const pts = step.s?.points;
const ptsKey = Array.isArray(pts) ? pts.map(bucket).join('>') : '';
return `${syncMeta().url}|${step.action}|${bucket(step.target || {})}|${bucket(step.s?.to)}|${ptsKey}|${step.s?.key || ''}|${step.s?.button || ''}|${step.s?.clickCount || ''}`;
};
const repeatGuardHit = step => {
if (!REPEAT_GUARDED.has(step.action) || step.s?.probe !== undefined) return false;
const sig = repeatSig(step);
if (repeatSeenThisCall.has(sig)) return false;
repeatSeenThisCall.add(sig);
const rev = getRev();
const now = Date.now();
const g = t._tvRepeatGuard;
if (g && g.sig === sig && g.rev === rev && now - g.at < 15000) {
g.count++;
if (g.count > 3) return true; // no at-refresh on block: lockout lapses 15s after the last ALLOWED repeat
g.at = now;
return false;
}
t._tvRepeatGuard = { sig, rev, count: 1, at: now };
return false;
};
const noteRevision = rev => { if (Number.isInteger(rev)) revHost._tvRev = rev; };
const noteViewport = (vp, zoom) => {
if (!vp || !(vp.w > 0) || !(vp.h > 0)) return false;
const prev = t._tvVp;
const changed = !!prev && (prev.w !== vp.w || prev.h !== vp.h || (!!zoom && !!prev.zoom && prev.zoom !== zoom));
t._tvVp = { w: vp.w, h: vp.h, zoom: zoom || prev?.zoom || 1 };
return changed;
};
const stripStroke = stroke => {
if (!stroke || p.verbose === true) return stroke;
const { emittedPoints, ...rest } = stroke;
return rest;
};
const getFastViewport = () => {
if (lastViewport && lastViewport.w > 0 && lastViewport.h > 0) return lastViewport;
const surface = getSurface();
const w = surface?.clientWidth || (panelPage ? panelPage.querySelector('.cfp-web-body')?.clientWidth : t.browserContainer?.querySelector('.browser-content')?.clientWidth) || 1;
const h = surface?.clientHeight || (panelPage ? panelPage.querySelector('.cfp-web-body')?.clientHeight : t.browserContainer?.querySelector('.browser-content')?.clientHeight) || 1;
return { w: Math.max(1, Math.round(w / lastZoom)), h: Math.max(1, Math.round(h / lastZoom)) };
};
const syncMeta = () => {
const surface = getSurface();
if (surface?.tagName?.toLowerCase() === 'webview') {
try { const u = surface.getURL?.(); if (u) lastUrl = u; } catch {}
try { const ti = surface.getTitle?.(); if (typeof ti === 'string') lastTitle = ti; } catch {}
}
return { url: lastUrl || aimUrl(), title: lastTitle };
};
const isPurePoint = obj => !!(obj && typeof obj === 'object' && !Array.isArray(obj)
&& Number.isFinite(obj.x) && Number.isFinite(obj.y)
&& obj.ref === undefined && obj.selector === undefined && obj.role === undefined
&& obj.text === undefined && obj.label === undefined && obj.offset === undefined);
const hasZoomModifier = mods => Array.isArray(mods) && mods.some(m => ['ctrl', 'control', 'ctl', 'meta', 'cmd', 'command', 'super', 'mod', 'cmdorctrl', 'commandorcontrol'].includes(String(m).trim().toLowerCase()));
const stepFast = st => fastGlobal || st.s.fast === true || st.s.turbo === true;
const canFastNative = ({ s, action, target, hasTarget }) => {
if (p.awaitAnimation === true || s.awaitAnimation === true) return false;
if (s.probe !== undefined || (s.checkpoint !== undefined && s.checkpoint !== false)) return false;
if (action === 'press' || action === 'keyDown' || action === 'keyUp') return !hasTarget;
if (action === 'click' || action === 'dblclick' || action === 'move' || action === 'hover') return isPurePoint(target);
if (action === 'mouseDown' || action === 'mouseUp') return !hasTarget || isPurePoint(target);
if (action === 'drag') {
if (s.html5 === true) return false;
if (Array.isArray(s.points)) return s.points.every(isPurePoint);
return isPurePoint(target) && isPurePoint(s.to);
}
if (action === 'wheel') return !hasTarget || isPurePoint(target);
if (action === 'wait' || action === 'release') return true;
return false;
};
const actionVerb = ({ s, action, hasTarget, waitMs }) => {
const btn = (s.button || 'left').toLowerCase();
const clickVerb = btn === 'right' ? 'Right-click' : btn === 'middle' ? 'Middle-click'
: (action === 'dblclick' || s.clickCount === 2 ? 'Double-click' : s.clickCount === 3 ? 'Triple-click' : 'Click');
return (action === 'click' || action === 'dblclick') ? clickVerb
: action === 'mouseDown' ? (btn === 'right' ? 'Hold right' : btn === 'middle' ? 'Hold middle' : 'Hold')
: action === 'mouseUp' ? 'Release'
: action === 'type' ? `Type “${String(s.text).slice(0, 24)}”`
: action === 'paste' ? `Paste (${String(s.text).length})`
: action === 'upload' ? 'Upload'
: action === 'select' ? 'Select'
: action === 'check' ? (s.checked === false ? 'Uncheck' : 'Check')
: action === 'back' ? 'Back'
: action === 'forward' ? 'Forward'
: action === 'reload' ? 'Reload'
: action === 'comment' ? `“${String(s.text).slice(0, 32)}”`
: action === 'hover' ? 'Hover'
: action === 'move' ? 'Move'
: (action === 'scroll' || action === 'wheel') ? (hasTarget && !s.dy && !s.dx ? 'Scroll' : (s.dy < 0 ? 'Scroll ↑' : s.dx > 0 ? 'Scroll →' : s.dx < 0 ? 'Scroll ←' : 'Scroll ↓'))
: action === 'press' ? `Press ${s.key}${s.repeat > 1 ? ` ×${s.repeat}` : ''}`
: action === 'keyDown' ? `Hold ${s.key}`
: action === 'keyUp' ? `Release ${s.key}`
: action === 'drag' ? (Array.isArray(s.points) ? 'Draw' : 'Drag')
: action === 'release' ? 'Release all'
: action === 'zoom' ? (typeof s.zoom === 'number' ? `Zoom ${Math.round(s.zoom)}%` : `Zoom ${s.zoom}`)
: action === 'waitFor' ? 'Wait'
: `Wait ${waitMs}ms`;
};
const oneLine = (v, max) => { const x = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''; return x.length > max ? x.slice(0, max - 1) + '…' : x; };
const verbOf = step => {
const { s, action } = step, tgt = s.target || {};
const names = ['click', 'dblclick', 'hover', 'select', 'check', 'upload'].includes(action);
const name = names ? oneLine(tgt.text || tgt.label || tgt.name || revHost._tvRefsCache?.refs?.[tgt.ref]?.name, 28) : '';
const why = oneLine(s.why, 120);
return oneLine(actionVerb(step), 60) + (name ? ` ${name}` : '') + (why ? `\n${why}` : '');
};
const toFastNativeOp = (step) => {
const { s, action, target, hasTarget, waitMs } = step;
const btn = (s.button || 'left').toLowerCase();
const label = verbOf(step);
const turbo = stepFast(step) ? { fast: true, silentCursor: true } : {};
if (action === 'wait') return { op: 'sleep', ms: waitMs, label };
if (action === 'release') return { op: 'releaseAll', label };
if (action === 'click' || action === 'dblclick') return { op: 'click', x: target.x, y: target.y, button: btn, clickCount: s.clickCount || (action === 'dblclick' ? 2 : 1), holdMs: s.holdMs, modifiers: s.modifiers, label, ...turbo };
if (action === 'hover' || action === 'move') return { op: 'move', x: target.x, y: target.y, segments: s.segments, durationMs: s.durationMs, modifiers: s.modifiers, label, ...turbo };
if (action === 'mouseDown' || action === 'mouseUp') return { op: action, x: hasTarget ? target.x : undefined, y: hasTarget ? target.y : undefined, button: btn, clickCount: s.clickCount, modifiers: s.modifiers, label, ...turbo };
if (action === 'drag') {
const pts = Array.isArray(s.points) ? s.points.map(pt => ({ x: pt.x, y: pt.y })) : [{ x: target.x, y: target.y }, { x: s.to.x, y: s.to.y }];
return { op: 'drag', points: pts, unseen: unseen(), button: btn, modifiers: s.modifiers, segments: s.segments, durationMs: s.durationMs, label, ...turbo };
}
if (action === 'wheel') return { op: 'wheel', x: hasTarget ? target.x : undefined, y: hasTarget ? target.y : undefined, dx: s.dx ?? 0, dy: s.dy ?? 0, steps: s.ticks ?? s.steps, modifiers: s.modifiers, label, ...turbo };
if (action === 'press') return { op: 'press', key: s.key, modifiers: s.modifiers, repeat: s.repeat, holdMs: s.holdMs, label, ...turbo };
return { op: action, key: s.key, modifiers: s.modifiers, label, ...turbo };
};
const runFastNativeRun = async (runSteps, nativeTarget) => {
const live = hasLiveCursor();
const allFast = runSteps.every(stepFast);
if (live && !allFast && typeof registerLiveAgentCursor === 'function') registerLiveAgentCursor(nativeTarget, cursorHost, wsp.id);
const ops = [], opToStep = [];
for (let k = 0; k < runSteps.length; k++) {
ops.push(toFastNativeOp(runSteps[k]));
opToStep.push(k);
if (paceMs > 0 && k < runSteps.length - 1) {
ops.push({ op: 'sleep', ms: paceMs });
opToStep.push(k);
}
}
let vpBefore = getFastViewport();
let lastVisual = null, pressedState = null;
for (const st of runSteps) {
if (st.action === 'mouseDown') pressedState = true;
else if (st.action === 'mouseUp' || st.action === 'release') pressedState = false;
if (['click', 'dblclick', 'hover', 'move', 'drag', 'mouseDown', 'mouseUp', 'wheel'].includes(st.action)) lastVisual = st;
}
if (live && !allFast && lastVisual) cursorHost._followAgentTarget?.(null);
const vis = lastVisual || runSteps[runSteps.length - 1];
const canPreAnimate = !allFast && !live && vis && vis.action !== 'release' && (vis.action === 'drag' || vis.hasTarget) && (lastViewport || lastZoom === 1);
if (canPreAnimate) {
if (pressedState !== null) cursorHost._setAgentCursorPressed?.(pressedState);
const isDrag = vis.action === 'drag';
const dragPoints = isDrag ? (Array.isArray(vis.s.points) ? vis.s.points : [vis.target, vis.s.to]) : null;
const ax = dragPoints ? dragPoints[0].x : vis.target.x;
const ay = dragPoints ? dragPoints[0].y : vis.target.y;
cursorHost._followAgentTarget?.(null);
animateForAction(vis.action, vis.s, { x: ax, y: ay, rect: null, viewport: vpBefore }, verbOf(vis), vis.hasTarget, dragPoints, false);
}
const stepPoint = st => {
if (st.action === 'drag') { const p = Array.isArray(st.s.points) ? st.s.points[0] : st.target; return isPurePoint(p) ? { x: p.x, y: p.y } : null; }
if (['click', 'dblclick', 'mouseDown', 'mouseUp', 'hover', 'move', 'wheel'].includes(st.action) && isPurePoint(st.target)) return { x: st.target.x, y: st.target.y };
return null;
};
const runPoints = runSteps.map(stepPoint);
let runHits = null;
if ((runPoints.some(Boolean) || watchId) && !allFast) {
try {
const ht = await Promise.race([
runGuest({ phase: 'hitTest', points: runPoints }, false),
new Promise(resolve => setTimeout(() => resolve(null), 75)),
]);
if (Array.isArray(ht?.hits)) {
runHits = ht.hits;
if (ht.viewport?.w > 0 && ht.viewport?.h > 0) lastViewport = vpBefore = { w: ht.viewport.w, h: ht.viewport.h };
noteRevision(ht.revision);
}
} catch { runHits = null; }
}
const first = runSteps[0], under = runHits?.[0];
if (under && first.refKind && first.action !== 'wheel' && (under.tag === 'iframe') !== (first.refKind === 'frame')) {
return [{ paneId: t.id, action: first.action, acted: false, hit: under, viewport: vpBefore, ...via, ...syncMeta(),
reason: first.refKind === 'own' ? 'Nothing was sent: a frame covers the target. Deal with it first: browser_read lists its controls under frames[], with refs like f0c0 to click.'
: 'Nothing was sent: the frame this ref was in is gone (dismissed?). Read the page again for what is there now.' }];
}
const payload = ops.length === 1 ? ops[0] : { op: 'batch', ops };
let res;
try {
res = await sendNative(nativeTarget, payload);
} catch (err) {
if ((live || canPreAnimate) && (pressedState === true || runSteps.some(st => st.action === 'drag'))) cursorHost._setAgentCursorPressed?.(false);
const m = /\[batch:(\d+)\]\s*/.exec(String(err.message || ''));
if (m) {
err.stepOffset = opToStep[Number(m[1])] ?? 0;
err.message = err.message.replace(/\[batch:\d+\]\s*/, '');
}
throw err;
}
const zoomChanged = res?.zoom > 0 && res.zoom !== lastZoom;
if (zoomChanged) { lastViewport = null; lastZoom = res.zoom; }
if (runSteps.some(st => st.action !== 'wait' && st.action !== 'release')) noteInput(res);
if (runSteps.some(st => st.action === 'release')) runGuest({ phase: 'releaseAll' }, false).catch(() => {});
if (!allFast && !live && (!canPreAnimate || zoomChanged)) {
const vp = getFastViewport();
if (pressedState !== null) cursorHost._setAgentCursorPressed?.(pressedState);
if (vis && vis.action !== 'release') {
const isDrag = vis.action === 'drag';
const dragPoints = isDrag ? (Array.isArray(vis.s.points) ? vis.s.points : [vis.target, vis.s.to]) : null;
const ax = dragPoints ? dragPoints[0].x : (Number.isFinite(vis.target.x) ? vis.target.x : (res?.x ?? vp.w / 2));
const ay = dragPoints ? dragPoints[0].y : (Number.isFinite(vis.target.y) ? vis.target.y : (res?.y ?? vp.h / 2));
if (isDrag || vis.hasTarget) cursorHost._followAgentTarget?.(null);
animateForAction(vis.action, vis.s, { x: ax, y: ay, rect: null, viewport: vp }, verbOf(vis), vis.hasTarget, dragPoints, false);
}
}
const meta = syncMeta();
const opResults = (res && Array.isArray(res.results)) ? res.results : [res];
const strokeForStep = idx => {
for (let oi = 0; oi < opToStep.length; oi++) {
if (opToStep[oi] === idx && opResults[oi]?.stroke) return stripStroke(opResults[oi].stroke);
}
return undefined;
};
return runSteps.map((st, idx) => {
const { s, action, target, waitMs } = st;
if (action === 'wait') return { paneId: t.id, action, acted: true, dispatched: true, waitedMs: waitMs, viewport: vpBefore, ...(res?.zoom ? { zoom: res.zoom } : {}), ...via, ...meta };
if (action === 'release') return { paneId: t.id, action, acted: true, dispatched: true, viewport: vpBefore, ...(res?.zoom ? { zoom: res.zoom } : {}), ...via, ...meta };
const pts = action === 'drag' ? (Array.isArray(s.points) ? s.points : [target, s.to]) : null;
const dragMeta = pts ? {
dragFrom: { x: Math.round(pts[0].x), y: Math.round(pts[0].y) },
dragTo: { x: Math.round(pts[pts.length - 1].x), y: Math.round(pts[pts.length - 1].y) },
} : {};
const pt0 = runPoints[idx];
const vpChangedStep = noteViewport(vpBefore, res?.zoom);
const hit = pt0 && runHits ? (runHits[idx] ?? null) : undefined;
const outOfView = !!pt0 && (pt0.x < 0 || pt0.y < 0 || pt0.x >= vpBefore.w || pt0.y >= vpBefore.h);
let acted = true, reason = undefined;
if (outOfView) { acted = false; reason = 'Target point outside the viewport'; }
else if (pt0 && runHits && !hit) { acted = false; reason = 'No element at the target point'; }
else if (hit?.tag === 'iframe' && st.refKind === 'own') { acted = false; reason = 'A frame covers the target and got the event instead; browser_read lists its controls under frames[]'; }
const stroke = action === 'drag' ? strokeForStep(idx) : undefined;
return {
paneId: t.id, action, acted, dispatched: true, trusted: true,
...(hit ? { hit } : {}), ...(outOfView ? { outOfViewport: true } : {}), ...(reason ? { reason } : {}),
...(vpChangedStep ? { viewportChanged: true } : {}), ...(stroke ? { stroke } : {}),
viewport: vpBefore, ...(res?.zoom ? { zoom: res.zoom } : {}),
...dragMeta, ...via, ...meta,
};
});
};
let followBatchWired = false;
const wireFollowBatch = () => {
if (followBatchWired || typeof cursorHost._followAgentBatch !== 'function') return;
followBatchWired = true;
cursorHost._followAgentBatch(() => runGuest({ phase: 'follow' }, false));
};
const NATIVE_ACTIONS = new Set(['click', 'dblclick', 'hover', 'move', 'mouseDown', 'mouseUp', 'drag', 'wheel', 'press', 'keyDown', 'keyUp', 'type', 'paste', 'release']);
const animateForAction = (action, s, aim, verb, hasTarget, dragPoints, awaitAnim) => {
if (!aim?.viewport) return null;
const isDrag = action === 'drag' && Array.isArray(dragPoints) && dragPoints.length >= 2;
const endPt = isDrag ? dragPoints[dragPoints.length - 1] : null;
const stay = (action === 'scroll' || action === 'wheel' || action === 'press' || action === 'keyDown' || action === 'keyUp' || action === 'type' || action === 'paste' || action === 'mouseDown' || action === 'mouseUp') && !hasTarget && !isDrag;
const anim = cursorHost._animateAgentCursor?.({
x: endPt ? endPt.x : aim.x, y: endPt ? endPt.y : aim.y,
rect: isDrag ? null : aim.rect, viewport: aim.viewport, label: verb, stay,
...(isDrag ? { waypoints: dragPoints, drag: true, durationMs: s.durationMs } : {}),
});
if (!awaitAnim) anim?.catch(() => {});
const pulseKind = action === 'dblclick' || (action === 'click' && (s.clickCount || 1) >= 2) ? 'dblclick' : action;
if (action === 'mouseDown') cursorHost._setAgentCursorPressed?.(true);
else if (action === 'mouseUp' || action === 'release') cursorHost._setAgentCursorPressed?.(false);
cursorHost._agentCursorPulse?.(pulseKind);
return awaitAnim ? anim : null;
};
const runGuestWhenThere = async (step, params, userGesture = false) => {
const at = steps.indexOf(step), options = step.action === 'select', named = (options || !step.target?.ref) && !step.s.optional;
const end = Date.now() + (named ? (at > 0 ? 3000 : 1000) : 0);
for (;;) {
const res = await runGuest(params, userGesture);
const missing = options && /^(No option|Option index|Target <select> is disabled)/.test(res?.reason || '');
if ((res?.found && !missing) || Date.now() >= end || haltReason() || (!missing && !/^(No visible (element|control)|Selector matched no)/.test(res?.reason || ''))) return res;
await new Promise(resolve => setTimeout(resolve, 60));
}
};
const movedOnFromTyping = step => {
let i = steps.indexOf(step) - 1;
const moved = i >= 0 && steps[i].action === 'press';
while (i >= 0 && (steps[i].action === 'wait' || (steps[i].action === 'press' && /^(Tab|Shift\+Tab|Enter|Arrow(Up|Down|Left|Right))$/i.test(steps[i].s.key)))) i--;
return moved && i >= 0 && steps[i].action === 'type';
};
const executeStep = async (step) => {
convertStepRefs(step);
let { s } = step;
const { action, target, hasTarget, waitMs } = step;
if (actAborted()) {
return { paneId: t.id, action, acted: false, ...(s.optional === true ? { skipped: true } : {}), reason: 'Aborted (actAbort/stop requested); held inputs released', ...via, url: aimUrl() };
}
if (p.baseRevision !== undefined && !p.dryRun && !fenceChecked) {
fenceChecked = true;
const ht = await runGuest({ phase: 'hitTest', points: [] }, false).catch(() => null);
noteRevision(ht?.revision);
if (Number.isInteger(ht?.revision) && ht.revision !== p.baseRevision) {
return { paneId: t.id, action, acted: false, ...(s.optional === true ? { skipped: true } : {}), staleScene: true, ...(action === 'inspect' ? { inspected: true } : {}), revision: ht.revision, baseRevision: p.baseRevision,
reason: `Stale scene: baseRevision ${p.baseRevision} != current revision ${ht.revision}; re-observe with browser_read and retry with its revision`, ...via, url: aimUrl() };
}
}
const optional = s.optional === true;
const fastStep = stepFast(step);
const awaitAnim = !fastStep && (s.awaitAnimation === true || p.awaitAnimation === true);
const btn = (s.button || 'left').toLowerCase();
const verb = verbOf(step);
if (action === 'wait') {
if (!fastStep) {
const wrap = panelPage ? panelPage.querySelector('.cfp-web-body') : t.browserContainer?.querySelector('.browser-content');
const anim = cursorHost._animateAgentCursor?.({ x: wrap?.clientWidth ? wrap.clientWidth / 2 : 0, y: wrap?.clientHeight ? wrap.clientHeight / 2 : 0, rect: null, viewport: { w: wrap?.clientWidth || 1, h: wrap?.clientHeight || 1 }, label: verb, stay: true });
if (awaitAnim) await anim?.catch(() => {});
else anim?.catch(() => {});
cursorHost._agentCursorPulse?.('wait');
}
const waitStart = Date.now();
if (waitMs > 0) {
const waitEnd = waitStart + waitMs;
while (Date.now() < waitEnd) {
if (actAborted()) break;
await new Promise(resolve => setTimeout(resolve, Math.min(25, waitEnd - Date.now())));
}
}
return { paneId: t.id, action, acted: true, waitedMs: Math.min(waitMs, Date.now() - waitStart), ...via, url: aimUrl() };
}
if (action === 'zoom') {
await flushIfDirty();
let res;
try { res = await runNative({ op: 'zoom', zoom: s.zoom }); } catch (error) {
return { paneId: t.id, action, acted: false, reason: error.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, ''), ...via, url: aimUrl() };
}
if (!res) return { paneId: t.id, action, acted: false, reason: 'Page zoom needs the TerminalVibe desktop app', ...via, url: aimUrl() };
forgetLayout();
lastZoom = res.zoom;
const view = await runGuest({ phase: 'hitTest', points: [] }, false).catch(() => null);
if (view?.viewport) { lastViewport = { w: view.viewport.w, h: view.viewport.h }; noteViewport(lastViewport, res.zoom); }
return { paneId: t.id, action, acted: true, zoom: res.zoom, ...(view?.viewport ? { viewport: lastViewport, viewportChanged: true } : {}), ...via, url: aimUrl() };
}
if (action === 'back' || action === 'forward' || action === 'reload') {
await flushIfDirty();
lastViewport = null;
const nav = await handleAgentRequest({ method: 'navigate', params: { paneId: t.id, action, wait: s.wait ?? true, timeoutMs: s.timeoutMs } });
return { paneId: t.id, action, acted: !!nav.navigated, ...(nav.reason ? { reason: nav.reason } : {}), ...via, url: nav.url || aimUrl() };
}
const clearFlag = s.clear !== undefined ? s.clear === true : hasTarget;
const guestParams = { action,
...(fastStep ? { fast: true } : {}),
...(hasTarget ? { target } : {}),
...(s.button !== undefined ? { button: btn } : {}),
...(s.clickCount !== undefined ? { clickCount: s.clickCount } : {}),
...(s.holdMs !== undefined ? { holdMs: s.holdMs } : {}),
...(s.modifiers !== undefined ? { modifiers: s.modifiers } : {}),
...(action === 'type' ? { text: s.text, clear: clearFlag, submit: s.submit === true, delayMs: s.delayMs } : {}),
...(action === 'paste' ? { text: s.text } : {}),
...(action === 'select' ? { value: s.value, label: s.label, text: s.text, index: s.index } : {}),
...(action === 'check' ? { checked: s.checked !== false } : {}),
...(['press', 'keyDown', 'keyUp'].includes(action) ? { key: s.key, repeat: s.repeat, holdMs: s.holdMs } : {}),
...(action === 'scroll' || action === 'wheel' ? { dy: s.dy, dx: s.dx, smooth: s.smooth === true, steps: s.ticks ?? s.steps } : {}),
...(action === 'move' || action === 'hover' ? { segments: s.segments, durationMs: s.durationMs } : {}),
...(action === 'waitFor' ? { gone: s.gone === true, enabled: s.enabled === true, urlContains: s.urlContains, timeoutMs: s.timeoutMs } : {}),
...(action === 'drag' ? { to: s.to, points: s.points, segments: s.segments, durationMs: s.durationMs, html5: s.html5 } : {}),
...(action === 'upload' ? { files: s.files } : {}) };
if (action === 'waitFor') {
if (typeof s.until === 'string' && s.until.trim()) {
const untilTimeoutMs = Math.max(0, Math.min(15000, Number.isFinite(s.timeoutMs) ? s.timeoutMs : 5000));
let res;
await flushIfDirty();
try {
res = await runWaitUntil(s.until, untilTimeoutMs);
} catch (error) {
return { paneId: t.id, action, acted: false, ...(optional ? { skipped: true } : {}), reason: `waitFor until failed: ${error.message}`, ...via, url: aimUrl() };
}
if (res?.__tvError) {
return { paneId: t.id, action, acted: false, ...(optional ? { skipped: true } : {}), reason: `waitFor until failed: ${res.__tvError}`, ...via, url: aimUrl() };
}
if (res?.found) {
let v = res.value;
try { const j = JSON.stringify(v); if (j && j.length > 2000) v = j.slice(0, 2000) + '…[truncated]'; } catch {}
return { paneId: t.id, action, acted: true, value: v, ...via, url: aimUrl() };
}
return { paneId: t.id, action, acted: false, ...(optional ? { skipped: true } : {}), reason: `Timed out after ${untilTimeoutMs}ms waiting for until${res?.error ? ` (last error: ${res.error})` : ''}`, ...via, url: aimUrl() };
}
const res = await runGuest({ ...guestParams, phase: 'run' }, false);
if (!res?.acted) {
return { paneId: t.id, action, acted: false, ...(optional ? { skipped: true } : {}), reason: res?.reason || 'Target not found', ...via, url: res?.url || aimUrl() };
}
return { paneId: t.id, action, acted: true, ...(res.gone ? { gone: true } : {}), ...via, url: res.url || aimUrl(), title: res.title || '' };
}
const isElementTarget = !!(target.ref || target.selector || target.text || target.label || target.role);
if (action === 'comment') {
const noteId = String(s.id || 'main').slice(0, 40);
const aim = await runGuest({ action: 'comment', phase: 'resolve', target, noteId }, false);
if (!aim?.found) return { paneId: t.id, action, acted: false, ...(optional ? { skipped: true } : {}), reason: aim?.reason || 'Target not found', ...via, url: aim?.url || aimUrl() };
const anim = cursorHost._animateAgentCursor?.({ x: aim.x, y: aim.y, rect: aim.rect, viewport: aim.viewport, label: verb });
if (awaitAnim) await anim?.catch(() => {});
else anim?.catch(() => {});
cursorHost._agentCursorPulse?.('comment');
if (isElementTarget) {
wireFollowBatch();
cursorHost._followAgentTarget?.(async () => {
const next = await runGuest({ action: 'comment', phase: 'resolve', target, measureOnly: true }, false, true).catch(() => null);
return next?.found ? next : null;
});
}
const annotated = cursorHost._agentAnnotate?.({
x: aim.x, y: aim.y, rect: aim.rect, viewport: aim.viewport, text: s.text, shape: s.shape || 'box', id: noteId, ttl: s.ttl || 0,
resolve: async () => { const next = await runGuest({ action: 'comment', phase: 'resolve', target, measureOnly: true }, false, true).catch(() => null); return next?.found ? next : null; },
onRemove: () => { runGuest({ phase: 'follow', followClear: noteId }, false).catch(() => {}); },
});
return { paneId: t.id, action, acted: !!annotated, ...(!annotated ? { reason: 'Could not paint the comment (page not laid out yet)' } : {}), ...via, url: aim.url || aimUrl(), title: aim.title || '', target: aim.label || aim.tag ? { tag: aim.tag || '', label: aim.label || '' } : undefined };
}
if (action === 'inspect') {
const isPoint = isPurePoint(target);
if (isPoint) {
const ht = await runGuest({ phase: 'hitTest', points: [{ x: target.x, y: target.y }] }, false).catch(() => null);
const hit = ht?.hits?.[0] || null;
if (ht?.viewport) noteViewport(ht.viewport, null);
noteRevision(ht?.revision);
return { paneId: t.id, action, acted: false, inspected: true, found: !!hit, x: target.x, y: target.y,
...(hit ? { hit } : { reason: 'No element at the target point' }),
...(ht?.viewport ? { viewport: ht.viewport } : {}), ...(Number.isInteger(ht?.revision) ? { revision: ht.revision } : {}), ...via, url: aimUrl() };
}
const aim = await runGuest({ action: 'click', phase: 'resolve', target, measureOnly: true }, false).catch(() => null);
if (!aim?.found) return { paneId: t.id, action, acted: false, inspected: true, found: false, ...(aim?.reason ? { reason: aim.reason } : {}), ...(Number.isInteger(aim?.revision) ? { revision: aim.revision } : {}), ...via, url: aim?.url || aimUrl() };
noteRevision(aim.revision);
const vpChangedInsp = aim.viewport ? noteViewport(aim.viewport, null) : false;
return { paneId: t.id, action, acted: false, inspected: true, found: true, x: aim.x, y: aim.y,
...(aim.rect ? { rect: aim.rect } : {}), ...(aim.tag ? { hit: { tag: aim.tag, label: aim.label || '' } } : {}),
...(aim.outOfViewport ? { outOfViewport: true } : {}), ...(vpChangedInsp ? { viewportChanged: true } : {}),
...(aim.viewport ? { viewport: aim.viewport } : {}), ...(Number.isInteger(aim.revision) ? { revision: aim.revision } : {}),
...via, url: aim.url || aimUrl(), title: aim.title || '' };
}
const nativeTarget = NATIVE_ACTIONS.has(action) ? getNativeTarget() : null;
if (!nativeTarget && s.modifiers?.some(m => !isMod(m))) return { paneId: t.id, action, acted: false, reason: 'Holding ordinary keys during an action needs the TerminalVibe desktop app', ...via, url: aimUrl() };
if (nativeTarget && action === 'release') {
await window.electronAPI.browserInput(nativeTarget, { op: 'releaseAll' }).catch(() => {});
await runGuest({ phase: 'releaseAll' }, false).catch(() => {});
cursorHost._setAgentCursorPressed?.(false);
return { paneId: t.id, action, acted: true, ...via, url: aimUrl() };
}
if (nativeTarget && canFastNative(step) && action !== 'wait') {
try {
return (await runFastNativeRun([step], nativeTarget))[0];
} catch (error) {
if (haltReason(error)) return { paneId: t.id, action, acted: false, reason: haltReason(error), ...via, url: aimUrl() };
if (!['click', 'dblclick', 'drag', 'press'].includes(action) || neverSent(error)) {
return { paneId: t.id, action, acted: false, reason: error.message, ...via, url: aimUrl() };
}
return { paneId: t.id, action, acted: true, dispatched: true, trusted: true, note: `Action dispatched; the page navigated during it (${error.message}).`, ...via, url: aimUrl() };
}
}
if (nativeTarget && !(action === 'drag' && s.html5 === true)) {
const wantFocus = (action === 'type' || action === 'paste' || action === 'press' || action === 'keyDown') && isElementTarget;
const prepParams = {
...guestParams, phase: 'prepare',
focusEl: wantFocus,
selectAllOnFocus: action === 'type' && clearFlag,
appendCaret: action === 'type' && hasTarget && !clearFlag,
trackSubmit: action === 'type' && s.submit === true,
};
let prep = await runGuestWhenThere(step, prepParams);
if (prep?.found && isElementTarget && !fastStep && ['click', 'dblclick', 'hover', 'drag'].includes(action) && steps.indexOf(step) > 0) {
for (let n = 0; n < 12; n++) {
await new Promise(resolve => setTimeout(resolve, 20));
const again = await runGuest(prepParams, false);
if (!again?.found) break;
const still = Math.abs(again.x - prep.x) < 1 && Math.abs(again.y - prep.y) < 1;
prep = again;
if (still) break;
}
}
if (prep?.viewport) lastViewport = prep.viewport;
if (prep?.url) lastUrl = prep.url;
if (typeof prep?.title === 'string') lastTitle = prep.title;
if (!prep?.found) {
return { paneId: t.id, action, acted: false, ...(optional ? { skipped: true } : {}), reason: prep?.reason || 'Target not found', ...via, url: prep?.url || aimUrl() };
}
if (action === 'type' || action === 'paste') {
if (prep.isPassword || (!hasTarget && prep.activeIsPassword)) {
return { paneId: t.id, action, acted: false, reason: `Refusing to ${action} into a password field; the user enters credentials themselves`, ...via, url: prep.url || aimUrl() };
}
let opened = false;
const before = steps[steps.indexOf(step) - 1];
if (action === 'type' && !hasTarget && !prep.editable && !prep.takesKeys && prep.tag !== 'iframe' && !fastStep && before && !['type', 'paste'].includes(before.action) && !movedOnFromTyping(step)) {
for (const end = Date.now() + 1500; Date.now() < end && !prep.editable && !prep.takesKeys && !haltReason();) {
await new Promise(resolve => setTimeout(resolve, 40));
const now = await runGuest(prepParams, false);
if (now?.found) prep = now;
}
if (prep.activeIsPassword) return { paneId: t.id, action, acted: false, reason: 'Refusing to type into a password field; the user enters credentials themselves', ...via, url: prep.url || aimUrl() };
}
if (action === 'type' && !hasTarget && !prep.editable && !prep.takesKeys && prep.tag !== 'iframe' && s.text && movedOnFromTyping(step)) {
const first = Array.from(s.text)[0];
noteInput(await runNative({ op: 'type', text: first, delayMs: 1, label: verb, silentCursor: true }));
for (const end = Date.now() + 800; Date.now() < end && !opened && !haltReason();) {
const now = await runGuest({ ...prepParams, selectAllOnFocus: false }, false);
opened = !!now?.editable && !now.activeIsPassword;
if (opened) prep = now; else await new Promise(resolve => setTimeout(resolve, 20));
}
if (!opened) return { paneId: t.id, action, acted: false, reason: `Typed only "${first}": no text field opened for it. Read the page, then click the field you want`, ...via, url: aimUrl() };
s = { ...s, text: s.text.slice(first.length) };
if (!s.text && s.submit !== true) return { paneId: t.id, action, acted: true, dispatched: true, trusted: true, valueLength: first.length, ...via, url: aimUrl() };
}
if (action === 'type' && prep.takesKeys) s = { ...s, delayMs: s.delayMs || 1 };
else if (action === 'type' && !prep.editable && !(prep.tag === 'iframe' && (!hasTarget || step.refKind === 'frame'))) {
return { paneId: t.id, action, acted: false, reason: hasTarget ? `Target <${prep.tag || 'element'}> is not a text field` : 'No focused text field; pass a target or click an input first', ...via, url: prep.url || aimUrl() };
}
}
if (prep.coveredBy?.tag === 'iframe') {
return { paneId: t.id, action, acted: false, ...(optional ? { skipped: true } : {}), coveredBy: prep.coveredBy,
reason: `Nothing was sent: a frame covers the target (${prep.coveredBy.label || 'iframe'}). Deal with it first: browser_read lists its controls under frames[], with refs like f0c0 to click.`, ...via, url: prep.url || aimUrl() };
}
let prepForDom = null;
const forceDom = (action === 'type' && prep.specialValue)
|| (action === 'drag' && s.html5 !== false && btn === 'left' && prep.draggable);
if (forceDom) prepForDom = prep;
if (!forceDom) {
const live = hasLiveCursor();
const dragPoints = action === 'drag'
? (prep.points || [{ x: prep.x, y: prep.y }, prep.to])
: null;
if (awaitAnim) await animateForAction(action, s, prep, verb, hasTarget, dragPoints, true)?.catch(() => {});
else if (!live && !fastStep) animateForAction(action, s, prep, verb, hasTarget, dragPoints, false);
const silentCursor = fastStep || (awaitAnim && action !== 'drag');
let nativeOp;
if (action === 'click' || action === 'dblclick') {
nativeOp = { op: 'click', x: prep.x, y: prep.y, button: btn, clickCount: s.clickCount || (action === 'dblclick' ? 2 : 1), holdMs: s.holdMs, modifiers: s.modifiers, label: verb, silentCursor };
} else if (action === 'hover' || action === 'move') {
nativeOp = { op: 'move', x: prep.x, y: prep.y, segments: s.segments, durationMs: s.durationMs, modifiers: s.modifiers, label: verb, silentCursor };
} else if (action === 'mouseDown' || action === 'mouseUp') {
nativeOp = { op: action, x: hasTarget ? prep.x : undefined, y: hasTarget ? prep.y : undefined, button: btn, clickCount: s.clickCount, modifiers: s.modifiers, label: verb, silentCursor };
} else if (action === 'drag') {
nativeOp = { op: 'drag', points: dragPoints, unseen: unseen(), button: btn, modifiers: s.modifiers, segments: s.segments, durationMs: s.durationMs, label: verb, silentCursor };
} else if (action === 'wheel') {
nativeOp = { op: 'wheel', x: hasTarget ? prep.x : undefined, y: hasTarget ? prep.y : undefined, dx: s.dx ?? 0, dy: s.dy ?? 0, steps: s.ticks ?? s.steps, modifiers: s.modifiers, label: verb, silentCursor };
} else if (action === 'press') {
nativeOp = { op: 'press', key: s.key, modifiers: s.modifiers, repeat: s.repeat, holdMs: s.holdMs, x: hasTarget ? prep.x : undefined, y: hasTarget ? prep.y : undefined, label: verb, silentCursor };
} else if (action === 'keyDown' || action === 'keyUp') {
nativeOp = { op: action, key: s.key, modifiers: s.modifiers, x: hasTarget ? prep.x : undefined, y: hasTarget ? prep.y : undefined, label: verb, silentCursor };
} else if (action === 'type') {
nativeOp = { op: 'type', text: s.text, clear: clearFlag && !prep.takesKeys, preChecked: true, preSelected: !!prep.preSelected, delayMs: s.delayMs, submit: s.submit === true, x: hasTarget ? prep.x : undefined, y: hasTarget ? prep.y : undefined, label: verb, silentCursor };
} else if (action === 'paste') {
nativeOp = { op: 'paste', text: s.text, preChecked: true, x: hasTarget ? prep.x : undefined, y: hasTarget ? prep.y : undefined, label: verb, silentCursor };
}
if (fastStep && nativeOp) nativeOp.fast = true;
if (hasTarget && (action === 'type' || action === 'paste' || action === 'press') && !isElementTarget) {
try { noteInput(await runNative({ op: 'click', x: prep.x, y: prep.y, button: 'left', clickCount: 1, silentCursor: true, ...(fastStep ? { fast: true } : {}) })); }
catch (error) {
if (haltReason(error)) return { paneId: t.id, action, acted: false, reason: haltReason(error), ...via, url: aimUrl() };
throw error;
}
}
let extra = {};
try {
const nRes = await runNative(nativeOp);
if (nRes?.stroke) extra.stroke = stripStroke(nRes.stroke);
if (nRes?.zoom > 0) {
if (nRes.zoom !== lastZoom) lastViewport = null;
lastZoom = nRes.zoom;
}
if (action !== 'type' || nRes?.usedInputRouter) noteInput(nRes);
if (action === 'type') {
if (s.submit === true || prep.hasMaxLength) {
const after = await runGuest({ action: 'type', phase: 'afterType', ...(hasTarget ? { target } : {}), submit: s.submit === true }, s.submit === true).catch(() => null);
if (after?.valueLength !== undefined) extra.valueLength = after.valueLength;
if (after?.url) extra.url = lastUrl = after.url;
if (after?.title !== undefined) extra.title = lastTitle = after.title;
} else {
extra.valueLength = clearFlag ? s.text.length : (prep.prevValueLength ?? 0) + s.text.length;
}
} else if (action === 'wheel') {
const hasZoomMod = hasZoomModifier(s.modifiers);
if (!hasZoomMod) {
const after = await runGuest({ action: 'wheel', phase: 'afterWheel', x: prep.x, y: prep.y, dx: s.dx ?? 0, dy: s.dy ?? 0, scrollBefore: prep.scrollBefore, fallbackScroll: true }, false).catch(() => null);
if (after) extra = { prevented: after.prevented, scrollX: after.scrollX, scrollY: after.scrollY };
}
}
} catch (error) {
if (action === 'drag' || action === 'mouseDown') cursorHost._setAgentCursorPressed?.(false);
if (haltReason(error)) return { paneId: t.id, action, acted: false, reason: haltReason(error), ...via, url: aimUrl() };
if (!['click', 'dblclick', 'drag', 'press', 'type'].includes(action) || neverSent(error)) {
return { paneId: t.id, action, acted: false, reason: error.message, ...via, url: aimUrl() };
}
extra.note = `Action dispatched; the page navigated during it (${error.message}).`;
}
if (isElementTarget && !fastStep) {
wireFollowBatch();
cursorHost._followAgentTarget?.(async () => {
const next = await runGuest({ ...guestParams, phase: 'resolve', measureOnly: true }, false, true).catch(() => null);
return next?.found ? next : null;
});
}
const dragMeta = dragPoints ? {
dragFrom: { x: Math.round(dragPoints[0].x), y: Math.round(dragPoints[0].y) },
dragTo: { x: Math.round(dragPoints[dragPoints.length - 1].x), y: Math.round(dragPoints[dragPoints.length - 1].y) },
} : {};
const vpChangedPrep = prep.viewport ? noteViewport(prep.viewport, lastZoom > 0 ? lastZoom : null) : false;
return {
paneId: t.id, action, acted: prep.outOfViewport !== true, dispatched: true, trusted: true,
...(prep.outOfViewport ? { outOfViewport: true, reason: prep.noLayout ? 'The page has no size (its tab is not on screen), so it gets no input; focus its pane and retry' : 'Target point outside the viewport' } : {}),
...(vpChangedPrep ? { viewportChanged: true } : {}),
...(Number.isInteger(prep.revision) ? { revision: prep.revision } : {}),
...(prep.coveredBy ? { hit: prep.coveredBy, coveredBy: prep.coveredBy, note: 'Another element covers the target and got the event instead; check the page before going on.' }
: prep.tag ? { hit: { tag: prep.tag, label: prep.label || '' } } : {}),
...(prep.viewport ? { viewport: prep.viewport } : {}),
...dragMeta, ...extra, ...via,
url: extra.url || prep.url || aimUrl(), title: extra.title !== undefined ? extra.title : (prep.title || ''),
target: prep.label || prep.tag ? { tag: prep.tag || '', label: prep.label || '' } : undefined,
};
}
if (prepForDom && !awaitAnim && !fastStep && action === 'drag' && prepForDom.viewport) {
const dragPoints = prepForDom.points || [{ x: prepForDom.x, y: prepForDom.y }, prepForDom.to];
animateForAction(action, s, prepForDom, verb, hasTarget, dragPoints, false);
step._domPreAnimated = true;
}
}
let aim, performed;
const useUserGesture = ['click', 'dblclick', 'mouseDown', 'mouseUp', 'press', 'keyDown', 'keyUp', 'drag', 'wheel', 'paste', 'select', 'check', 'upload'].includes(action)
|| (action === 'type' && s.submit === true);
if (awaitAnim) {
aim = await runGuest({ ...guestParams, phase: 'resolve' }, false);
if (!aim?.found) return { paneId: t.id, action, acted: false, ...(optional ? { skipped: true } : {}), reason: aim?.reason || 'Target not found', ...via, url: aim?.url || aimUrl() };
await animateForAction(action, s, aim, verb, hasTarget, null, true)?.catch(() => {});
try { performed = await runGuest({ ...guestParams, phase: 'perform' }, useUserGesture); }
catch (error) {
if (!['click', 'dblclick', 'drag'].includes(action)) return { paneId: t.id, action, acted: false, reason: error.message, ...via, url: aimUrl() };
performed = { acted: true, note: `Action dispatched; the page navigated during it (${error.message}).` };
}
} else {
let domPreAnimated = !!step._domPreAnimated;
if (!domPreAnimated && action === 'drag' && !fastStep) {
const purePts = Array.isArray(s.points)
? (s.points.every(isPurePoint) ? s.points : null)
: (isPurePoint(target) && isPurePoint(s.to) ? [target, s.to] : null);
if (purePts) {
animateForAction(action, s, { x: purePts[0].x, y: purePts[0].y, rect: null, viewport: getFastViewport() }, verb, hasTarget, purePts, false);
domPreAnimated = true;
}
}
try {
performed = await runGuestWhenThere(step, { ...guestParams, phase: 'run' }, useUserGesture);
aim = performed;
} catch (error) {
if (!['click', 'dblclick', 'drag'].includes(action)) return { paneId: t.id, action, acted: false, reason: error.message, ...via, url: aimUrl() };
performed = { found: true, acted: true, note: `Action dispatched; the page navigated during it (${error.message}).` };
aim = performed;
}
if (!performed?.found) return { paneId: t.id, action, acted: false, ...(optional ? { skipped: true } : {}), reason: performed?.reason || 'Target not found', ...via, url: performed?.url || aimUrl() };
if (!domPreAnimated && performed.viewport && !fastStep) {
const dragPoints = action === 'drag' ? performed.points : null;
animateForAction(action, s, performed, verb, hasTarget, dragPoints, false);
}
}
if (isElementTarget && performed?.acted && !fastStep) {
wireFollowBatch();
cursorHost._followAgentTarget?.(async () => {
const next = await runGuest({ ...guestParams, phase: 'resolve', measureOnly: true }, false, true).catch(() => null);
return next?.found ? next : null;
});
}
const vpChangedDom = performed?.viewport ? noteViewport(performed.viewport, null) : false;
return { paneId: t.id, action, acted: !!performed?.acted, dispatched: !!performed?.acted,
...(vpChangedDom ? { viewportChanged: true } : {}),
...(Number.isInteger(performed?.revision) ? { revision: performed.revision } : {}),
...(performed?.stroke ? { stroke: stripStroke(performed.stroke) } : {}),
...(performed?.viewport ? { viewport: performed.viewport } : {}),
...(performed?.hit ? { hit: performed.hit } : aim?.tag ? { hit: { tag: aim.tag, label: aim.label || '' } } : {}),
...(performed?.reason ? { reason: performed.reason } : {}),
...(performed?.note ? { note: performed.note } : {}),
...(performed?.html5 ? { html5: true } : {}),
...(performed?.mode ? { mode: performed.mode } : {}),
...(performed?.files ? { files: performed.files } : {}),
...(performed?.selected ? { selected: performed.selected } : {}),
...(performed?.checked !== undefined ? { checked: performed.checked, changed: performed.changed } : {}),
...(performed?.valueLength !== undefined ? { valueLength: performed.valueLength } : {}),
...(performed?.dragFrom ? { dragFrom: performed.dragFrom, dragTo: performed.dragTo } : {}),
...(performed?.scrollY !== undefined ? { scrollX: performed.scrollX, scrollY: performed.scrollY } : {}),
...(performed?.prevented !== undefined ? { prevented: performed.prevented } : {}),
...via, url: performed?.url || aim?.url || aimUrl(), title: performed?.title || aim?.title || '',
target: aim?.label || aim?.tag ? { tag: aim.tag || '', label: aim.label || '' } : undefined };
};
const evalProbeValue = async expression => {
await flushIfDirty();
try {
const r = await handleAgentRequest({ method: 'evaluate', params: { paneId: t.id, expression } });
return { value: r.value };
} catch (error) { return { error: error.message }; }
};
const truncateProbeValue = v => {
if (v === undefined) return undefined;
try { const s = JSON.stringify(v); if (s !== undefined && s.length > 2000) return s.slice(0, 2000) + '…[truncated]'; } catch {}
return v;
};
const settlePage = async () => {
const nt = getNativeTarget(), start = Date.now(), input = takeUnsettled(), since = p.settle ? actAcquiredAt - 5000 : watchId || actAcquiredAt, most = Number.isInteger(p.settle) ? Math.min(6000, p.settle) : 6000;
const net = maxMs => nt ? window.electronAPI.browserNetIdle(nt, { since, maxMs }).catch(() => ({ pending: [] })) : { pending: [] };
const { socket } = await net(0), rev = getRev();
let settle = { ...(input || {}), quiet: true, tail: socket ? 300 : input ? 0 : 80 }, changed = false, pending = [];
while (Date.now() - start < most && !haltReason()) {
let timer;
const res = await Promise.race([
runGuest({ phase: 'hitTest', points: [], settle }, false).catch(() => null), // null: another page is coming
new Promise(resolve => { timer = setTimeout(resolve, Math.min(5500, most), null); }),
]).finally(() => clearTimeout(timer));
if (Number.isInteger(res?.revision)) { changed ||= res.revision !== rev; noteRevision(res.revision); }
if (res?.viewport?.w > 0 && res.viewport.h > 0) lastViewport = { w: res.viewport.w, h: res.viewport.h };
const until = Math.min(start + most, Date.now() + (changed ? 3000 : 5000));
let waited = false;
for (;;) {
const r = await net(250);
pending = r.pending; waited ||= !!r.waited;
if (!pending.length || Date.now() >= until || haltReason()) break;
}
if (pending.length || (!waited && res)) break;
settle = { quiet: true, tail: socket ? 300 : 80 };
}
runGuest({ phase: 'hitTest', points: [], watch: 0 }, false).catch(() => {}); // give the page its own timers back
return pending;
};
const captureFeedback = async (feedbackReadOpts, feedbackShotOpts) => {
const out = {};
if (watchId && (unsettled || touched) && (feedbackReadOpts || feedbackShotOpts)) {
const pending = await settlePage();
touched = false;
if (pending.length) out.stillLoading = [...new Set(pending)].slice(0, 5); // the page may show more later
} else if (unsettled && !fastGlobal && (feedbackReadOpts || feedbackShotOpts)) {
unsettled.quiet = true;
await flushIfDirty(2300);
} else if (feedbackShotOpts) await flushIfDirty();
const [snapRes, shotRes] = await Promise.all([
feedbackReadOpts ? readBrowserSurface(t, panelPage, feedbackReadOpts, takeUnsettled()).then(v => ({ v })).catch(e => ({ error: e.message })) : Promise.resolve(null),
feedbackShotOpts ? captureBrowserSurface(t, panelPage, feedbackShotOpts).then(v => ({ v })).catch(e => ({ error: e.message })) : Promise.resolve(null),
]);
if (snapRes?.v) out.snapshot = snapRes.v; else if (snapRes?.error) out.readError = snapRes.error;
if (shotRes?.v) out.screenshot = shotRes.v; else if (shotRes?.error) out.screenshotError = shotRes.error;
return out;
};
const executeStepWithFeedback = async step => {
if (!p.dryRun && repeatGuardHit(step)) {
return { paneId: t.id, action: step.action, acted: false, ...(step.s.optional === true ? { skipped: true } : {}),
reason: 'Repeat guard: this identical action was already submitted 3 times with no scene change (same revision); re-observe with browser_read before retrying', ...via, url: aimUrl() };
}
const revBefore = getRev();
const res = await executeStepWithFeedbackInner(step);
if (['back', 'forward', 'reload'].includes(step.action)) touched = false;
else if (res?.acted && !['wait', 'waitFor', 'inspect', 'comment', 'release', 'zoom'].includes(step.action)) touched = true;
if (Number.isInteger(res?.revision)) {
res.sceneChanged = Number.isInteger(revBefore) ? res.revision !== revBefore : undefined;
noteRevision(res.revision);
}
return res;
};
const executeStepWithFeedbackInner = async step => {
const { s } = step;
const probeExpr = typeof s.probe === 'string' && s.probe.trim() ? s.probe : null;
const cpRaw = (s.checkpoint !== undefined && s.checkpoint !== false) ? s.checkpoint : null;
if (!probeExpr && !cpRaw) return executeStep(step);
const cp = cpRaw === true ? { read: true } : cpRaw;
let before = null;
if (probeExpr) before = await evalProbeValue(probeExpr);
const res = await executeStep(step);
if (probeExpr) {
let after = await evalProbeValue(probeExpr);
const same = (a, b) => JSON.stringify(a?.value) === JSON.stringify(b?.value);
for (let i = 0; i < 8 && before && !before.error && !after.error && same(before, after); i++) {
await new Promise(resolve => setTimeout(resolve, 15));
after = await evalProbeValue(probeExpr);
}
const changed = (before?.error || after?.error) ? undefined : !same(before, after);
res.probe = {
changed,
before: truncateProbeValue(before?.value), after: truncateProbeValue(after?.value),
...(before?.error ? { error: before.error } : {}), ...(after?.error ? { error: after.error } : {}),
};
if (changed === false) res.noEffect = true;
if (changed === false && res.acted) {
res.acted = false;
res.reason = (res.reason ? res.reason + '; ' : '') + 'no-effect: probe unchanged';
}
}
if (cpRaw) {
const checkpoint = {};
const fb = await captureFeedback(
cp.read ? (cp.read === true ? { maxChars: 4000 } : cp.read) : null,
cp.screenshot ? parseScreenshotOptions(cp.screenshot) : null);
if (fb.snapshot) checkpoint.snapshot = fb.snapshot;
if (fb.readError) checkpoint.readError = fb.readError;
if (fb.screenshot) checkpoint.screenshot = fb.screenshot;
if (fb.screenshotError) checkpoint.screenshotError = fb.screenshotError;
if (typeof cp.probe === 'string' && cp.probe.trim()) {
const pv = await evalProbeValue(cp.probe);
checkpoint.probe = pv.error ? { error: pv.error } : truncateProbeValue(pv.value);
} else if (probeExpr && res.probe) checkpoint.probe = res.probe.after;
res.checkpoint = checkpoint;
}
return res;
};
const compactStepResult = (item, prevUrl, prevTitle) => {
if (p.verbose === true) return item;
const out = { action: item.action, acted: item.acted };
for (const k of ['skipped', 'gone', 'trusted', 'dispatched', 'hit', 'outOfViewport', 'coveredBy', 'viewportChanged', 'noEffect', 'probe', 'checkpoint', 'stroke', 'screenshotError', 'readError', 'viewport', 'zoom', 'html5', 'reason', 'note', 'waitedMs', 'value', 'valueLength', 'dragFrom', 'dragTo', 'selected', 'checked', 'changed', 'scrollX', 'scrollY', 'prevented', 'mode', 'files', 'inspected', 'found', 'revision', 'sceneChanged', 'staleScene', 'x', 'y', 'rect']) {
if (item[k] !== undefined) out[k] = item[k];
}
if (out.stroke?.emittedPoints && p.verbose !== true) delete out.stroke.emittedPoints;
if (item.target && (item.target.tag || item.target.label)) {
const tgt = {};
if (item.target.tag) tgt.tag = item.target.tag;
if (item.target.label) tgt.label = item.target.label;
out.target = tgt;
}
if (item.url && item.url !== prevUrl) out.url = item.url;
if (item.title && item.title !== prevTitle) out.title = item.title;
return out;
};
const abortGenAtEntry = t._tvAbortGen || 0;
const actT0 = Date.now();
const prevTail = t._tvActTail || Promise.resolve();
let releaseActLock;
const myTail = new Promise(resolve => { releaseActLock = resolve; });
t._tvActTail = prevTail.then(() => myTail);
await prevTail;
const lockWaitMs = Date.now() - actT0;
const actAcquiredAt = Date.now();
if (!fastGlobal && typeof window !== 'undefined' && window.electronAPI?.browserNetIdle && (p.more === true || readOpts || shotOpts || steps.some(st => st.s?.checkpoint))) watchId = actAcquiredAt;
const turn = cursorHost._tvTurn;
cursorHost._tvTurn = null;
if (turn && watchId && actAcquiredAt - turn.at < 60000) ({ watchId, touched, unsettled } = turn);
if (Number.isInteger(p.settle) && watchId) touched = true;
t._tvActAbort = false;
cursorHost._tvActAbort = false;
let stepFailed = false;
const showFailure = (step, res) => {
if (!res || res.acted || res.skipped || res.inspected) return;
stepFailed = true;
if (!cursorHost._tvTakeover && !actAborted()) cursorHost._agentStepFailed?.(verbOf(step), oneLine(res.reason, 120));
};
try {
cursorHost._setAgentBusy?.(true);
if ((t._tvAbortGen || 0) !== abortGenAtEntry) {
return { paneId: t.id, ok: false, acted: false, aborted: true,
reason: 'Aborted (actAbort/stop requested) while queued for the per-pane act lock; nothing was dispatched',
...(isBatch ? { count: 0, total: steps.length, failedIndex: 0, results: [] } : { action: steps[0].action }),
...via, url: aimUrl(), timings: { queuedMs: lockWaitMs, executionMs: Date.now() - actAcquiredAt } };
}
if (cursorHost._tvTakeover) {
const reason = 'User has taken control of this browser (lock released via "Take control"). Ask the user to hand control back ("Hand back to agent" in the browser area) before retrying.';
return isBatch
? { paneId: t.id, ok: false, count: 0, total: steps.length, failedIndex: 0, reason, ...via, results: [], timings: { queuedMs: lockWaitMs, executionMs: Date.now() - actAcquiredAt } }
: { paneId: t.id, action: steps[0].action, acted: false, reason, ...via, url: aimUrl(), timings: { queuedMs: lockWaitMs, executionMs: Date.now() - actAcquiredAt } };
}
const staleKnown = p.baseRevision !== undefined && Number.isInteger(getRev()) && p.baseRevision !== getRev();
if (staleKnown && p.dryRun !== true) {
return { paneId: t.id, ok: false, acted: false, staleScene: true, revision: getRev(), baseRevision: p.baseRevision,
reason: `Stale scene: baseRevision ${p.baseRevision} != current revision ${getRev()}; re-observe with browser_read and retry with its revision`,
...(isBatch ? { count: 0, total: steps.length, failedIndex: 0, results: [] } : { action: steps[0].action }),
...via, url: aimUrl(), timings: { queuedMs: lockWaitMs, executionMs: Date.now() - actAcquiredAt } };
}
if (p.dryRun === true) {
const plan = [];
for (const step of steps) {
convertStepRefs(step);
const { s, action, target } = step;
const entry = { action, dispatched: false, ...(step.hasTarget ? { target } : {}), ...(s.key ? { key: s.key } : {}) };
try {
if (['click', 'dblclick', 'hover', 'move', 'mouseDown', 'mouseUp', 'wheel', 'drag', 'comment', 'inspect'].includes(action) && step.hasTarget) {
if (isPurePoint(target) && action !== 'drag') {
const ht = await runGuest({ phase: 'hitTest', points: [{ x: target.x, y: target.y }] }, false);
entry.found = !!ht?.hits?.[0];
if (ht?.hits?.[0]) entry.hit = ht.hits[0];
if (ht?.viewport) entry.viewport = ht.viewport;
noteRevision(ht?.revision);
} else {
const aim = await runGuest({ action: 'click', phase: 'resolve', target, measureOnly: true }, false);
entry.found = !!aim?.found;
if (aim?.reason) entry.reason = aim.reason;
if (Number.isFinite(aim?.x)) { entry.x = aim.x; entry.y = aim.y; }
if (aim?.tag) entry.hit = { tag: aim.tag, label: aim.label || '' };
if (aim?.viewport) entry.viewport = aim.viewport;
noteRevision(aim?.revision);
if (action === 'drag' && s.to) {
const aim2 = await runGuest({ action: 'click', phase: 'resolve', target: s.to, measureOnly: true }, false).catch(() => null);
entry.to = { found: !!aim2?.found, ...(Number.isFinite(aim2?.x) ? { x: aim2.x, y: aim2.y } : {}) };
}
if (action === 'drag' && Array.isArray(s.points)) entry.points = s.points.length;
}
} else if (step.hasTarget && (target.ref || target.selector || target.text || target.label || target.role)) {
const aim = await runGuest({ action: 'click', phase: 'resolve', target, measureOnly: true }, false);
entry.found = !!aim?.found;
if (aim?.reason) entry.reason = aim.reason;
if (Number.isFinite(aim?.x)) { entry.x = aim.x; entry.y = aim.y; }
noteRevision(aim?.revision);
} else {
entry.found = true;
}
} catch (err) { entry.found = false; entry.reason = err.message; }
plan.push(entry);
}
return { paneId: t.id, dryRun: true, ok: plan.every(e => e.found !== false), count: plan.length, plan,
...(staleKnown ? { staleScene: true, baseRevision: p.baseRevision } : {}),
...(Number.isInteger(getRev()) ? { revision: getRev() } : {}),
...via, url: aimUrl(), timings: { queuedMs: lockWaitMs, executionMs: Date.now() - actAcquiredAt } };
}
if (!isBatch) {
const res = await executeStepWithFeedback(steps[0]);
showFailure(steps[0], res);
const wantFeedback = res.acted || res.skipped || p.readOnError !== false;
if (wantFeedback && (readOpts || shotOpts)) Object.assign(res, await captureFeedback(readOpts, shotOpts));
else if (unsettled) {
const settling = flushIfDirty().finally(() => { if (_agentSettling.get(t.id) === settling) _agentSettling.delete(t.id); });
_agentSettling.set(t.id, settling);
}
res.timings = { queuedMs: lockWaitMs, executionMs: Date.now() - actAcquiredAt };
return res;
}
const results = [];
let failedIndex = -1, prevUrl = null, prevTitle = null, lastRaw = null;
const pushRes = raw => {
lastRaw = raw;
results.push(compactStepResult(raw, prevUrl, prevTitle));
if (raw.url) prevUrl = raw.url;
if (raw.title) prevTitle = raw.title;
};
const batchNativeTarget = getNativeTarget();
for (let i = 0; i < steps.length; ) {
if (cursorHost._tvTakeover) {
failedIndex = i;
lastRaw = { reason: 'User took control of the browser mid-batch (lock released via "Take control")' };
break;
}
if (actAborted()) {
failedIndex = i;
lastRaw = { reason: 'Aborted (actAbort/stop requested) mid-batch; held inputs released' };
break;
}
convertStepRefs(steps[i]);
if (batchNativeTarget && canFastNative(steps[i])) {
let j = i;
const afterFrame = st => st.refKind === 'own' && steps.slice(i, j).some(x => x.refKind === 'frame');
while (j < steps.length) { convertStepRefs(steps[j]); if (!canFastNative(steps[j]) || afterFrame(steps[j])) break; j++; }
const runSteps = steps.slice(i, j);
if (runSteps.some(st => st.action !== 'wait')) {
if (p.baseRevision !== undefined && !fenceChecked) {
fenceChecked = true;
const ht = await runGuest({ phase: 'hitTest', points: [] }, false).catch(() => null);
noteRevision(ht?.revision);
if (Number.isInteger(ht?.revision) && ht.revision !== p.baseRevision) {
pushRes({ paneId: t.id, action: steps[i].action, acted: false, staleScene: true, revision: ht.revision, baseRevision: p.baseRevision,
reason: `Stale scene: baseRevision ${p.baseRevision} != current revision ${ht.revision}; re-observe with browser_read and retry with its revision`, ...via, url: aimUrl() });
failedIndex = i;
break;
}
}
let guardBlockedAt = -1;
for (let k = 0; k < runSteps.length; k++) {
if (repeatGuardHit(runSteps[k])) { guardBlockedAt = k; break; }
}
const dispatchSteps = guardBlockedAt === -1 ? runSteps : runSteps.slice(0, guardBlockedAt);
const guardFail = () => ({ paneId: t.id, action: steps[i + guardBlockedAt].action, acted: false,
reason: 'Repeat guard: this identical action was already submitted 3 times with no scene change (same revision); re-observe with browser_read before retrying', ...via, url: aimUrl() });
if (dispatchSteps.some(st => st.action !== 'wait')) {
try {
const runRes = await runFastNativeRun(dispatchSteps, batchNativeTarget);
let runFailed = -1;
for (let k = 0; k < runRes.length; k++) {
pushRes(runRes[k]);
if (runFailed === -1 && !runRes[k].acted && !runRes[k].skipped) runFailed = k;
}
if (runFailed !== -1) { failedIndex = i + runFailed; i = j; break; }
if (guardBlockedAt !== -1) { pushRes(guardFail()); failedIndex = i + guardBlockedAt; break; }
i = j;
if (paceMs > 0 && i < steps.length) await new Promise(resolve => setTimeout(resolve, paceMs));
continue;
} catch (error) {
const off = Number.isInteger(error.stepOffset) ? error.stepOffset : 0;
const failRes = { paneId: t.id, action: steps[i + off].action, acted: false, reason: haltReason(error) || error.message, ...via, url: aimUrl() };
pushRes(failRes);
failedIndex = i + off;
break;
}
}
if (guardBlockedAt !== -1) { pushRes(guardFail()); failedIndex = i + guardBlockedAt; break; }
}
}
const res = await executeStepWithFeedback(steps[i]);
pushRes(res);
if (res.staleScene || (!res.acted && !res.skipped && !res.inspected)) { failedIndex = i; break; }
i++;
if (paceMs > 0 && i < steps.length) await new Promise(resolve => setTimeout(resolve, paceMs));
}
const ok = failedIndex === -1;
if (!ok) showFailure(steps[failedIndex], lastRaw);
const wantFeedback = (ok || p.readOnError !== false) && (readOpts || shotOpts); // after a failure most agents look anyway: spare them the call
const feedback = wantFeedback ? await captureFeedback(readOpts, shotOpts) : {};
if (p.more === true) cursorHost._tvTurn = { at: Date.now(), watchId, touched, unsettled: takeUnsettled() };
else if (!wantFeedback) await flushIfDirty();
return { paneId: t.id, ok, count: results.length, total: steps.length, ...(ok ? {} : { failedIndex, reason: lastRaw?.reason || 'Step failed' }),
...(Number.isInteger(getRev()) ? { revision: getRev() } : {}),
...via, url: lastRaw?.url || aimUrl(), title: lastRaw?.title || '', results, ...feedback,
timings: { queuedMs: lockWaitMs, executionMs: Date.now() - actAcquiredAt } };
} finally {
releaseActLock();
cursorHost._setAgentBusy?.(false);
if (actAborted()) {
const nt = getNativeTarget();
if (nt) window.electronAPI.browserInput(nt, { op: 'releaseAll', silentCursor: true }).catch(() => {});
runGuest({ phase: 'releaseAll' }, false).catch(() => {});
cursorHost._setAgentCursorPressed?.(false);
}
if (p.finish) {
if (typeof stopBrowserRun === 'function') stopBrowserRun(cursorHost, 'Stopped by finish:true');
const nt = getNativeTarget();
if (nt) window.electronAPI.browserInput(nt, { op: 'releaseAll', silentCursor: true }).catch(() => {});
runGuest({ phase: 'releaseAll' }, false).catch(() => {});
cursorHost._setAgentCursorPressed?.(false);
cursorHost._clearAgentAnnotations?.();
cursorHost._hideAgentCursor?.(true, actAborted() ? undefined : { done: { summary: oneLine(p.summary, 140), failed: stepFailed } });
runGuest({ phase: 'follow', followClear: '*' }, false).catch(() => {});
}
}
}
if (method === 'actAbort') {
t._tvActAbort = true;
t._tvAbortGen = (t._tvAbortGen || 0) + 1;
const host = (typeof chatRightPanelHost === 'function' ? chatRightPanelHost(t) : t) || t;
if (host && host !== t) host._tvActAbort = true;
const panelPage = t.type !== 'browser' && t.threadHistory && typeof chatPanelWebPage === 'function' ? chatPanelWebPage(t, p.tabId) : null;
if (panelPage) panelPage._tvActAbort = true;
try {
const surface = panelPage ? panelPage.querySelector('.cfp-webview') : t.browserContainer?.querySelector('.browser-surface');
let nt = null;
if (surface?.tagName?.toLowerCase() === 'webview' && typeof surface.getWebContentsId === 'function') {
try { const id = surface.getWebContentsId(); if (Number.isInteger(id)) nt = { webContentsId: id }; } catch {}
} else if (t._viewCreated) nt = { viewId: t.id };
if (nt && window.electronAPI?.browserInputAbort) window.electronAPI.browserInputAbort(nt).catch(() => {});
if (nt && window.electronAPI?.browserInput) window.electronAPI.browserInput(nt, { op: 'releaseAll', silentCursor: true }).catch(() => {});
} catch {}
return { paneId: t.id, aborted: true };
}
if (method === 'evaluate') {
const panelPage = t.type !== 'browser' && t.threadHistory && typeof chatPanelWebPage === 'function' ? chatPanelWebPage(t, p.tabId) : null;
if (t.type !== 'browser' && !panelPage) throw new Error('No browser page is open here (it may have been closed). Open one with browser_navigate, then retry.');
if (typeof p.expression !== 'string' || !p.expression.length || p.expression.length > 100000) throw new Error('evaluate needs an expression string (max 100000 chars)');
const timeoutMs = p.timeoutMs === undefined ? 15000 : p.timeoutMs;
if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 120000) throw new Error('evaluate timeoutMs must be 100–120000');
const build = typeof browserEvalProgram === 'function' ? browserEvalProgram : actOnBrowserPage?.browserEvalProgram;
if (typeof build !== 'function') throw new Error('The running page lacks browserEvaluate support; refresh the page or restart Electron to load the update.');
const program = build(p.expression, p.awaitPromise !== false);
const surface = panelPage ? panelPage.querySelector('.cfp-webview') : t.browserContainer?.querySelector('.browser-surface');
const withTimeout = promise => Promise.race([
promise,
new Promise((_, rej) => setTimeout(() => rej(new Error(`Browser evaluate timed out after ${timeoutMs}ms; the guest page may be busy or navigated away (a reload recovers a wedged page)`)), timeoutMs)),
]);
const liveMeta = () => {
let url = '', title = '';
if (surface?.tagName?.toLowerCase() === 'webview') {
try { url = surface.getURL?.() || ''; } catch {}
try { title = surface.getTitle?.() || ''; } catch {}
}
return { url: url || (panelPage ? (typeof chatPanelWebUrl === 'function' ? chatPanelWebUrl(t) : '') || '' : t.url || ''), title };
};
let res;
if (surface?.tagName?.toLowerCase() === 'webview' && typeof surface.executeJavaScript === 'function') {
res = await withTimeout(surface.executeJavaScript(program));
} else if (!panelPage && t._viewCreated && window.electronAPI?.browserEvaluate) {
res = await window.electronAPI.browserEvaluate({ viewId: t.id }, p.expression, timeoutMs);
return { paneId: t.id, type: 'browser', ...res, ...liveMeta() };
} else if (surface) {
const doc = surface.contentDocument;
if (!doc) throw new Error('Cross-origin iframe content is inaccessible');
res = await withTimeout(Promise.resolve(doc.defaultView.eval(program)));
} else throw new Error('Browser page has not been opened or loaded');
if (res?.__tvError) throw new Error(res.__tvError);
if (!res || res.__tvOk !== true) throw new Error('Browser evaluate returned no result');
return { paneId: t.id, type: panelPage ? 'chat' : 'browser', ...(panelPage ? { via: 'chat-panel' } : {}),
value: res.value, valueType: res.valueType, ...(res.pending ? { pending: true } : {}), ...liveMeta() };
}
if (method === 'run') {
const panelPage = t.type !== 'browser' && t.threadHistory && typeof chatPanelWebPage === 'function' ? chatPanelWebPage(t, p.tabId) : null;
if (t.type !== 'browser' && !panelPage) throw new Error('No browser page is open here (it may have been closed). Open one with browser_navigate, then retry.');
const shotOpts = parseScreenshotOptions(p.screenshot);
const host = panelPage || t;
const surface = panelPage ? panelPage.querySelector('.cfp-webview') : t.browserContainer?.querySelector('.browser-surface');
const target = surface?.tagName?.toLowerCase() === 'webview' ? { webContentsId: surface.getWebContentsId() } : t._viewCreated ? { viewId: t.id } : null;
if (!target || !window.electronAPI?.browserRun) throw new Error('browser_run needs an open page in the TerminalVibe desktop app');
if (!p.runId && host._tvTakeover) throw new Error('User has taken control of this browser. Ask them to hand it back ("Hand back to agent" in the browser area) before retrying.');
if (!p.runId) {
host._agentIconHtml = agentCardIcon(p.callerPaneId, t, p.as);
registerLiveAgentCursor(target, host, wsp.id);
host._setAgentBusy?.(true);
host._setAgentBusy?.(false);
}
const res = await window.electronAPI.browserRun(target, { code: p.code, maxMs: p.maxMs, waitMs: p.waitMs, runId: p.runId, stop: p.stop === true });
const shot = shotOpts ? await captureBrowserSurface(t, panelPage, shotOpts).then(v => ({ screenshot: v }), e => ({ screenshotError: e.message })) : {};
return { paneId: t.id, type: panelPage ? 'chat' : 'browser', ...(panelPage ? { via: 'chat-panel', tabId: agentWebTabId(panelPage) } : {}), ...res, ...shot };
}
if (method === 'screenshot') {
const panelPage = t.type !== 'browser' && t.threadHistory && typeof chatPanelWebPage === 'function' ? chatPanelWebPage(t, p.tabId) : null;
if (t.type !== 'browser' && !panelPage) throw new Error('No browser page is open here (it may have been closed). Open one with browser_navigate, then retry.');
const opts = parseScreenshotOptions(p) || {};
const shot = await captureBrowserSurface(t, panelPage, opts);
return {
paneId: t.id, type: panelPage ? 'chat' : 'browser', ...(panelPage ? { via: 'chat-panel' } : {}),
url: panelPage ? (typeof chatPanelWebUrl === 'function' ? chatPanelWebUrl(t) : '') || '' : t.url,
...shot,
};
}
if (t.threadHistory && method === 'read' && typeof chatPanelWebPage === 'function' &&
(p.browser === true || p.maxChars !== undefined || p.offset !== undefined || p.full === true || p.noText === true || p.noRects === true || p.shadow !== undefined || p.viewportOnly === true || p.selector !== undefined || p.logs === true)) {
const page = chatPanelWebPage(t, p.tabId);
if (page) return readBrowserSurface(t, page, p);
}
if (t.type === 'browser' && method === 'read') return readBrowserSurface(t, null, p);
if (t.type === 'browser') throw new Error('Expected a terminal pane');
throw new Error('Unknown method');
}

function browserWaitUntilProgram(expression, timeoutMs = 5000, intervalMs = 8) {
function __tvSer(v, d, seen) {
if (v === null) return null;
const t = typeof v;
if (t === 'undefined') return null;
if (t === 'number') return Number.isFinite(v) ? v : String(v);
if (t === 'bigint') return v.toString();
if (t === 'boolean') return v;
if (t === 'string') return v.length > 100000 ? v.slice(0, 100000) + '…[truncated]' : v;
if (t === 'symbol') return String(v);
if (t === 'function') return { __function: v.name || 'anonymous' };
if (v instanceof Date) return { __date: isNaN(v.getTime()) ? null : v.toISOString() };
if (v instanceof RegExp) return { __regexp: String(v) };
if (v instanceof Error) return { __error: v.message, stack: String(v.stack || '').slice(0, 2000) };
if (typeof Node !== 'undefined' && v instanceof Node) {
return v.nodeType === 1
? { __node: v.tagName.toLowerCase(), id: v.id || '', text: String(v.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200) }
: { __node: String(v.nodeName || '').toLowerCase() };
}
if (d >= 5) return '[max-depth]';
if (seen.has(v)) return '[circular]';
seen.add(v);
try {
if (Array.isArray(v) || ArrayBuffer.isView(v)) { const all = Array.from(v), cap = d ? 200 : 2000; return all.length > cap ? [...all.slice(0, cap).map(x => __tvSer(x, d + 1, seen)), `…[+${all.length - cap} more]`] : all.map(x => __tvSer(x, d + 1, seen)); }
if (v instanceof Map) return { __map: [...v.entries()].slice(0, 50).map(([k, val]) => [__tvSer(k, d + 1, seen), __tvSer(val, d + 1, seen)]) };
if (v instanceof Set) return { __set: [...v].slice(0, 50).map(x => __tvSer(x, d + 1, seen)) };
const out = {};
const keys = Object.keys(v).slice(0, 100);
for (let i = 0; i < keys.length; i++) out[keys[i]] = __tvSer(v[keys[i]], d + 1, seen);
return out;
} catch (e) { return '[unserializable: ' + String(e && e.message || e).slice(0, 100) + ']'; }
finally { seen.delete(v); }
}
const expr = String(expression ?? '').replace(/;\s*$/, '');
const ms = Math.max(0, Math.min(15000, Number.isFinite(timeoutMs) ? timeoutMs : 5000));
const iv = Math.max(4, Math.min(100, Number.isFinite(intervalMs) ? intervalMs : 8));
return '(async()=>{try{'
+ 'const __ser=(' + __tvSer.toString() + ');'
+ 'const __tvTO={};'
+ 'const __expr=()=>(\n' + expr + '\n);'
+ 'const __deadline=Date.now()+' + ms + ';'
+ 'let __err="";'
+ 'for(;;){'
+ 'let __v,__threw=false;'
+ 'try{__v=__expr();if(typeof __v==="function")__v=__v();'
+ 'if(__v&&(typeof __v==="object"||typeof __v==="function")&&typeof __v.then==="function"){'
+ 'let __t=0;const __w=Promise.resolve(__v).then(v=>({ok:true,v}),e=>({ok:false,e}));'
+ 'const __r=await Promise.race([__w,new Promise(r=>{__t=setTimeout(()=>r(__tvTO),Math.max(0,__deadline-Date.now()));})]);clearTimeout(__t);'
+ 'if(__r===__tvTO)__v=undefined;'
+ 'else if(!__r.ok){__threw=true;__err=String(__r.e&&__r.e.message||__r.e);__v=undefined;}'
+ 'else __v=__r.v;'
+ '}'
+ '}catch(e){__threw=true;__err=String(e&&e.message||e);}'
+ 'if(!__threw&&__v)return{__tvOk:true,found:true,value:__ser(__v,0,new WeakSet()),valueType:typeof __v};'
+ 'if(Date.now()>=__deadline)return{__tvOk:true,found:false,timedOut:true,...(__err?{error:__err}:{})};'
+ 'await new Promise(r=>setTimeout(r,' + iv + '));'
+ '}'
+ '}catch(e){return{__tvError:String(e&&e.stack||e)};}})()';
}

function browserEvalProgram(expression, awaitPromise = true) {
function __tvSer(v, d, seen) {
if (v === null) return null;
const t = typeof v;
if (t === 'undefined') return null;
if (t === 'number') return Number.isFinite(v) ? v : String(v);
if (t === 'bigint') return v.toString();
if (t === 'boolean') return v;
if (t === 'string') return v.length > 100000 ? v.slice(0, 100000) + '…[truncated]' : v;
if (t === 'symbol') return String(v);
if (t === 'function') return { __function: v.name || 'anonymous' };
if (v instanceof Date) return { __date: isNaN(v.getTime()) ? null : v.toISOString() };
if (v instanceof RegExp) return { __regexp: String(v) };
if (v instanceof Error) return { __error: v.message, stack: String(v.stack || '').slice(0, 2000) };
if (typeof Node !== 'undefined' && v instanceof Node) {
return v.nodeType === 1
? { __node: v.tagName.toLowerCase(), id: v.id || '', text: String(v.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200) }
: { __node: String(v.nodeName || '').toLowerCase() };
}
if (d >= 5) return '[max-depth]';
if (seen.has(v)) return '[circular]';
seen.add(v);
try {
if (Array.isArray(v) || ArrayBuffer.isView(v)) { const all = Array.from(v), cap = d ? 200 : 2000; return all.length > cap ? [...all.slice(0, cap).map(x => __tvSer(x, d + 1, seen)), `…[+${all.length - cap} more]`] : all.map(x => __tvSer(x, d + 1, seen)); }
if (v instanceof Map) return { __map: [...v.entries()].slice(0, 50).map(([k, val]) => [__tvSer(k, d + 1, seen), __tvSer(val, d + 1, seen)]) };
if (v instanceof Set) return { __set: [...v].slice(0, 50).map(x => __tvSer(x, d + 1, seen)) };
const out = {};
const keys = Object.keys(v).slice(0, 100);
for (let i = 0; i < keys.length; i++) out[keys[i]] = __tvSer(v[keys[i]], d + 1, seen);
return out;
} catch (e) { return '[unserializable: ' + String(e && e.message || e).slice(0, 100) + ']'; }
finally { seen.delete(v); }
}
const expr = String(expression ?? '').replace(/;\s*$/, '');
const awaitFlag = awaitPromise === false ? 'false' : 'true';
return '(async() => { try { let __v = (' + expr + '); if (typeof __v === "function") __v = __v();'
+ ' const __pending = !!(__v && (typeof __v === "object" || typeof __v === "function") && typeof __v.then === "function");'
+ ' if (__pending && ' + awaitFlag + ') __v = await __v;'
+ ' const __ser = (' + __tvSer.toString() + ');'
+ ' if (__pending && !' + awaitFlag + ') return { __tvOk: true, pending: true, value: null, valueType: typeof __v };'
+ ' return { __tvOk: true, value: __ser(__v, 0, new WeakSet()), valueType: __v === undefined ? "undefined" : typeof __v };'
+ ' } catch (e) { return { __tvError: String(e && e.stack || e) }; } })()';
}
