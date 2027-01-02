// "Ask the browser": what is asked about a page is done by a model that answers only with action lines. Each line runs
// the moment it is written. The model is a program the app runs; its lines come and go through the app.
const tvPilot = (() => {
  const LATE_TURNS = 40;
  const clip = (s, n) => { const l = [...String(s ?? '')]; return l.length > n ? l.slice(0, n).join('') : l.join(''); };
  const text = v => v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  const app = m => __tvHands(JSON.stringify(m));

  // ── The language of its lines ──
  function quoted(s) {
    const m = /^\s*"((?:[^"\\]|\\[\s\S])*)"/.exec(s) || /^\s*“([^”]*)”/.exec(s);
    return m ? [m[1].replace(/\\(.)/g, (_, c) => c === 'n' ? '\n' : c === 't' ? '\t' : c), s.slice(m[0].length)] : null;
  }
  function target(s, scale) {
    s = s.trimStart();
    let m = /^\[?((?:f\d)?[a-z]\d+)\]?(\s|$)/.exec(s);
    if (m) return [{ ref: m[1] }, s.slice(m[0].length - m[2].length)];
    m = /^(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/.exec(s);
    if (m) return [{ x: Math.floor(Number(m[1]) / scale + 0.5), y: Math.floor(Number(m[2]) / scale + 0.5) }, s.slice(m[0].length)];
    const q = quoted(s);
    return q && q[0].trim() ? [{ text: q[0].trim() }, q[1]] : null;
  }
  function drawing(rest, scale) {
    const m = /^(rect|rectangle|box|square|ellipse|circle|diamond|line|polygon|arrow|text|pen|path|erase|clear)\b\s*([\s\S]*)$/i.exec(rest);
    if (!m) throw new Error('draw needs one of: rect, ellipse, diamond, line, arrow, text, pen, erase, clear');
    const said = m[1].toLowerCase(), kind = { rectangle: 'rect', box: 'rect', square: 'rect', circle: 'ellipse', path: 'pen' }[said] || said;
    const s = { kind: kind === 'polygon' ? 'line' : kind, line: clip(`draw ${rest}`, 100) };
    if (kind === 'polygon') s.closed = true;
    const words = [];
    let left = '', t = m[2];
    for (let i; (i = t.search(/["“]/)) >= 0;) { left += t.slice(0, i) + ' '; const q = quoted(t.slice(i)); if (!q) throw new Error('a quote is not closed'); words.push(q[0]); t = q[1]; }
    left += t;
    const num = x => Number(x) / scale, size = /(\d+(?:\.\d+)?)\s*[x×]\s*(\d+(?:\.\d+)?)/.exec(left);
    if (size) { s.w = num(size[1]); s.h = num(size[2]); }
    left = left.replace(/\d+(?:\.\d+)?\s*[x×]\s*\d+(?:\.\d+)?/g, ' ');
    const at = [...left.matchAll(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/g)].map(p => [num(p[1]), num(p[2])]);
    left = left.replace(/-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?/g, ' ').toLowerCase();
    const FILL = /\bfill(?:ed)?(?:\s+with)?[\s:=]+(#[0-9a-f]{3,8}|[a-z]+)/, fill = FILL.exec(left);
    if (fill) s.fill = fill[1];
    left = left.replace(new RegExp(FILL.source, 'g'), ' ');
    const color = /#[0-9a-f]{3,8}\b|\b(?:black|gr[ae]y|white|red|pink|purple|blue|cyan|teal|green|yellow|orange|brown)\b/.exec(left);
    if (color) s.color = color[0];
    const n = /(?:^|\s)(\d{1,3})(?:px)?(?:\s|$)/.exec(left);
    if (n) s.size = Number(n[1]);
    for (const k of ['thick', 'thin', 'dashed', 'round', 'curved', 'closed']) if (left.includes(k)) s[k] = true;
    let need = null;
    if (['rect', 'ellipse', 'diamond'].includes(kind)) need = !at.length || s.w === undefined ? 'x,y and WxH' : null;
    else if (kind === 'text') need = !at.length || !words.length ? 'x,y and "text"' : null;
    else if (kind === 'arrow' && !at.length && words.length > 1) { s.from = words.shift(); s.to = words.shift(); }
    else if (['line', 'arrow', 'pen', 'polygon'].includes(kind)) need = at.length < 2 ? 'two or more places x,y' : null;
    else if (kind === 'erase') need = !words.length ? 'the text of what goes' : null;
    if (need) throw new Error(`draw ${kind} needs ${need}`);
    if (at.length) s.at = at;
    if (words.length) s.text = words[0];
    return s;
  }
  function parse(line, scale) {
    const s = line.trim().replace(/^(?:[-*•]\s+|\d+[.)]\s+)/, '').replace(/^`+|`+$/g, '');
    if (!s || s.startsWith('//')) return null;
    const m = /^([a-z]+)\b:?\s*([\s\S]*)$/i.exec(s);
    if (!m) return { a: 'bad', why: `not an action: ${clip(s, 80)}` };
    const verb = m[1].toLowerCase(), rest = m[2].trim();
    const need = () => { const t = target(rest, scale); if (!t) throw new Error(`${verb} needs an id like c5 or a name in quotes`); return t; };
    const words = () => { const q = quoted(rest); return q && !q[1].trim() ? q[0] : rest; };
    const field = t => t.text ? { label: t.text } : t; // a field goes by its label
    const step = st => ({ a: 'step', step: st });
    try {
      switch (verb) {
        case 'go': case 'open': {
          let u = words().replace(/^</, '').replace(/>$/, '');
          if (!/^https?:\/\//i.test(u)) u = (/^(localhost|127\.|\[::1\])/.test(u) ? 'http://' : 'https://') + u;
          try { return { a: 'go', url: new URL(u).href }; } catch { throw new Error('Invalid URL'); }
        }
        case 'click': case 'dblclick': case 'rightclick': case 'hover': { const t = need()[0]; return step(verb === 'rightclick' ? { action: 'click', button: 'right', target: t } : { action: verb, target: t }); }
        case 'type': case 'fill': case 'paste': {
          let t = null, q = null;
          const first = target(rest, scale), after = first && quoted(first[1]);
          if (after) { t = field(first[0]); q = after; } else q = quoted(rest);
          if (!q) throw new Error('type needs its text in quotes');
          const st = { action: verb === 'paste' ? 'paste' : 'type', text: q[0] };
          if (t) st.target = t;
          if (verb !== 'paste' && /^\s*enter\b/i.test(q[1])) st.submit = true;
          return step(st);
        }
        case 'press': {
          const w = words(), x = /^(.*?)\s+x(\d{1,2})$/i.exec(w), key = (x ? x[1] : w).trim();
          if (!key) throw new Error('press needs a key');
          return step(x ? { action: 'press', key, repeat: Math.min(50, Number(x[2]) || 1) } : { action: 'press', key });
        }
        case 'select': { const [t, r] = need(), q = quoted(r); if (!q) throw new Error('select needs the option in quotes'); return step({ action: 'select', target: field(t), label: q[0] }); }
        case 'check': case 'uncheck': return step({ action: 'check', target: field(need()[0]), checked: verb === 'check' });
        case 'scroll': {
          const u = /^until\b/i.exec(rest), q = u && quoted(rest.slice(u[0].length));
          if (q) return { a: 'until', words: q[0] };
          const t = target(rest, scale), w = /\b(down|up|top|bottom)\b/i.exec(t ? t[1] : rest), way = w && w[1].toLowerCase();
          if (t && !way) return step({ action: 'scroll', target: t[0] });
          const st = { action: 'wheel', dy: way === 'up' ? -700 : way === 'top' ? -30000 : way === 'bottom' ? 30000 : 700, dx: 0 };
          if (t) st.target = t[0];
          return step(st);
        }
        case 'drag': { const [t, r] = need(), to = target(r.replace(/^\s*(to|->|→)\s*/i, ''), scale); if (!to) throw new Error('drag needs: drag <it> to <it>'); return step({ action: 'drag', target: t, to: to[0] }); }
        case 'wait': return step({ action: 'waitFor', target: { text: words() }, timeoutMs: 10000 });
        case 'back': case 'forward': case 'reload': return { a: 'nav', way: verb };
        case 'look': return { a: 'look' };
        case 'see': return { a: 'see' };
        case 'find': return { a: 'find', words: words() };
        case 'js': return { a: 'js', code: rest };
        case 'say': return { a: 'say', words: words() };
        case 'ask': return { a: 'ask', words: words() };
        case 'done': {
          if (/^(?:when|if|once)\s+["“][^"”]+["”]\s*$/i.test(rest)) { const q = quoted(rest.slice(rest.search(/["“]/))), w = q ? q[0].trim() : ''; return { a: 'when', words: w, answer: `The page shows “${w}”.` }; }
          const k = /^(?:when|if|once)\b/i.exec(rest), q = k && quoted(rest.slice(k[0].length));
          return q && q[0].trim() && q[1].trim() ? { a: 'when', words: q[0].trim(), answer: q[1].trim().replace(/^[:\-—\s]+/, '') } : { a: 'done', words: words() };
        }
        case 'same': return { a: 'same' };
        case 'draw': return { a: 'draw', spec: drawing(rest, scale) };
        default: return { a: 'bad', why: `unknown action "${verb}"` };
      }
    } catch (e) { return { a: 'bad', why: e.message }; }
  }

  // ── What changed on the page ──
  function diff(before, after) {
    let a = before.split('\n'), b = after.split('\n'), from = 0, tail = 0;
    while (from < a.length && from < b.length && a[from] === b[from]) from++;
    while (tail < a.length - from && tail < b.length - from && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    const over = from > 0 ? b[from - 1] : null;
    a = a.slice(from, a.length - tail); b = b.slice(from, b.length - tail);
    const n = a.length, m = b.length;
    if (n * m > 1e6) return [after, n + m]; // another page, really
    const w = m + 1, len = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) len[i * w + j] = a[i] === b[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
    const out = [];
    let i = 0, j = 0, changed = 0, gone = 0, inside = false;
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) { i++; j++; inside = false; continue; }
      if (!inside) { const l = j > 0 ? b[j - 1] : over; if (l !== null) out.push(`  after: ${clip(l, 90)}`); }
      inside = true; changed++;
      if (j < m && (i >= n || len[i * w + j + 1] > len[(i + 1) * w + j])) out.push(`+ ${b[j++]}`);
      else if (a[i].startsWith('…') || (++gone > 25)) i++;
      else out.push(`- ${clip(a[i++], 100)}`);
    }
    if (gone > 25) out.push(`- … ${gone - 25} more lines gone`);
    return [out.join('\n'), changed];
  }
  const thin = s => { const o = s.outline; if (typeof o !== 'string') return false; const n = o.length; return n < 400 && /^(loading\b.{0,30}|please wait\b.{0,30}|just a moment\b.{0,30}|…|\.\.\.)$/im.test(o) || n < 12 && !/\[(f\d)?[cl]\d/.test(o); };
  const atRef = (l, r) => { const k = '[' + r; for (let i = l.indexOf(k); i >= 0; i = l.indexOf(k, i + 1)) { const e = i + k.length; if (!/^[\p{L}\p{N}_]/u.test(l.slice(e))) return e; } return -1; };
  const lineOf = (outline, r) => { const l = outline.split('\n').find(x => atRef(x, r) >= 0); return l === undefined ? null : l.replace(/\[(?:f\d)?[cl]\d+/g, '[').replaceAll(' focused]', ']'); };
  function nameOf(outline, r) {
    let m = '';
    for (const l of outline.split('\n')) { const i = atRef(l, r); if (i >= 0) { m = l.slice(i).split(']')[0].trim(); break; } }
    if (!m) return '';
    const q = /^\w+ "([^"]*)"/.exec(m);
    if (q && q[1]) return clip(q[1], 60);
    return clip(m.replace(/^(tab|option|menuitem|switch|combobox) /, '').replace(/ (disabled|selected|focused|open|closed|pressed)$/, '').replace(/^\W{1,3} \((.+)\)$/, '$1'), 60); // "+ (Add lamp)" is "Add lamp"
  }
  function human(it) {
    if (it.a === 'go') { try { return `Opening ${new URL(it.url).host}`; } catch { return 'Opening'; } }
    if (it.a === 'nav') return it.way === 'back' ? 'Going back' : it.way === 'reload' ? 'Reloading' : 'Going forward';
    if (it.a === 'draw') {
      const s = it.spec, t = s.text || s.to || '';
      if (s.kind === 'clear' || s.kind === 'erase') return 'Erasing';
      return `Drawing ${t ? `“${clip(t, 40)}”` : `${s.kind === 'ellipse' || s.kind === 'arrow' ? 'an' : 'a'} ${{ pen: 'stroke', rect: 'box' }[s.kind] || s.kind}`}`;
    }
    if (it.a === 'until') return `Looking for ${clip(it.words, 60)}`;
    if (it.a !== 'step') return '';
    const s = it.step, a = s.action, t = s.target || {};
    const what = a === 'type' || a === 'paste' ? `“${clip(String(s.text ?? '').replace(/\s+/g, ' '), 48)}”` : a === 'press' ? s.key : a === 'select' ? s.label : t.name || t.text || t.label || '';
    const v = a === 'check' && s.checked === false ? 'Unticking' : ({ click: 'Clicking', dblclick: 'Opening', hover: 'Pointing at', type: 'Typing', paste: 'Pasting', select: 'Choosing', check: 'Ticking', press: 'Pressing', drag: 'Moving', scroll: 'Scrolling', wheel: 'Scrolling', waitFor: 'Waiting for' })[a] || a;
    return what ? `${v} ${clip(what, 60)}` : v;
  }
  const readOpts = (more = {}) => ({ outline: true, noText: true, maxLinks: 0, maxControls: 0, maxChars: 9000, ...more });

  // ── The model ──
  // Its words come in pieces; a queue keeps them until they are read.
  class Line {
    constructor() { this.l = []; this.wake = null; }
    push(x) { this.l.push(x); this.wake?.(); }
    async next() { while (!this.l.length) await new Promise(r => { this.wake = r; }); return this.l.shift(); }
    get waiting() { return this.l.length > 0; }
  }
  const brains = new Map();
  let numbers = 0;
  const single = h => ['cursor-agent', 'copilot', 'amp', 'qwen', 'aider'].includes(h); // these answer one question at a time: they are shown everything again with each
  class Brain {
    constructor(who) { this.who = who; this.id = 'b' + ++numbers; this.open = false; this.asked = false; this.used = 0; this.out = null; this.interrupted = false; this.buf = ''; brains.set(this.id, this); }
    forgets() { return single(this.who.harness); }
    warm() {
      if (this.forgets() || this.open) return;
      this.open = true; this.asked = false; this.used = 0;
      app({ pilot: 'open', id: this.id, who: this.who, system: window.__tvPilotSystem });
    }
    fresh() { return this.forgets() || !this.asked; }
    ask(content) {
      const q = this.out = new Line();
      this.interrupted = false;
      if (this.forgets()) {
        const words = Array.isArray(content) ? content.filter(b => b.type === 'text').map(b => b.text).join('') : content;
        const pictures = Array.isArray(content) && content.some(b => b.type === 'image') ? "(You can't be shown pictures here: go by the text.)\n\n" : '';
        app({ pilot: 'once', id: this.id, who: this.who, prompt: `${window.__tvPilotSystem}\n\nYou have no tools here, and need none: do not call any, do not read or write files. Your whole reply is action lines.\n\n${pictures}${words}` });
        return q;
      }
      this.warm();
      this.asked = true;
      app({ pilot: 'write', id: this.id, line: JSON.stringify({ type: 'user', message: { role: 'user', content } }) });
      return q;
    }
    heard(line) {
      const q = this.out;
      if (this.forgets()) { if (q && !this.interrupted) q.push({ text: line + '\n' }); return; }
      let e;
      try { e = JSON.parse(line); } catch { return; }
      if (e.type === 'stream_event' && e.event?.delta?.type === 'text_delta') { if (q && !this.interrupted) q.push({ text: e.event.delta.text || '' }); }
      else if (e.type === 'result' && q) {
        this.out = null;
        this.used = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce((n, k) => n + (e.usage?.[k] || 0), 0);
        q.push({ end: true, error: e.is_error && !this.interrupted ? text(e.result || e.subtype || 'The model failed') : null });
      }
    }
    ended(error) { this.open = false; this.asked = false; const q = this.out; this.out = null; q?.push({ end: true, error: this.interrupted ? null : error }); }
    interrupt() {
      if (!this.out || this.interrupted) return;
      this.interrupted = true;
      if (this.forgets()) { app({ pilot: 'close', id: this.id }); return this.ended(null); }
      app({ pilot: 'write', id: this.id, line: JSON.stringify({ type: 'control_request', request_id: 'stop-' + Date.now(), request: { subtype: 'interrupt' } }) });
      const q = this.out;
      setTimeout(() => { if (this.out === q) this.close(); }, 3000);
    }
    close() { const q = this.out; this.out = null; q?.push({ end: true, error: 'Stopped' }); if (this.open || this.forgets()) app({ pilot: 'close', id: this.id }); this.open = false; this.asked = false; }
  }

  // ── One bar's pilot ──
  class Pilot {
    constructor(page, who) { Object.assign(this, { page, who, brain: new Brain(who), busy: false, stopped: false, steered: false, notes: [], given: [], past: [], unsaid: [], seen: null, url: null, scale: 1, inPlace: false }); }
    event(e) { app({ pilot: 'event', page: this.page, e }); }
    async call(method, params) {
      const r = await tvWant(method, { paneId: this.page, ...params, as: this.who.harness });
      if (r.error) throw new Error(r.error);
      return r.result ?? {};
    }
    off() { return this.stopped || this.steered; }
    halt() { this.brain.interrupt(); this.call('actAbort', {}).catch(() => {}); }
    stop() { this.stopped = true; this.halt(); }
    steer(t) { this.notes.push(t); this.steered = true; this.halt(); }
    show(s, fresh) {
      if (typeof s.outline !== 'string' || s.accessible === false) return `The page cannot be read: ${text(s.reason || s.readError || 'no page is open')}. Use go <url> to open one.`;
      const place = u => u.split(/[#?]/)[0], url = s.url || '', sc = s.scroll || {}, vh = s.viewport?.h || 0, h = sc.h || 0, o = s.outline;
      const head = `Page: ${clip(url, 200)} · "${clip(s.title || '', 100)}"${h > vh + 40 ? ` · scrolled ${sc.y} of ${h - vh}px` : ''}`;
      const d = this.seen !== null && !fresh && this.url !== null && place(this.url) === place(url) ? diff(this.seen, o) : null;
      if (this.url !== url) this.inPlace = false; // steps since then have changed the page without leaving it
      this.seen = o; this.url = url;
      if (!d || d[0].length > o.length * 0.7) return `${head}\n${o || '(empty page)'}`;
      return d[1] === 0 ? `${head}\nNothing changed on the page.` : `${head}\nChanges:\n${d[0]}`;
    }
    async look(settle) {
      const p = { steps: [{ action: 'wait', ms: 0 }], read: readOpts() };
      if (settle) p.settle = settle;
      const r = await this.call('act', p);
      return r.snapshot || { accessible: false, reason: r.readError || r.reason };
    }
    async openPage(p) {
      const r = await this.call('navigate', { ...p, wait: true });
      if (r.navigated === false) throw new Error(r.reason || 'it did not load');
      const end = Date.now() + 8000;
      for (let ms = 1200; ; ms = 1500) {
        const s = await this.look(ms);
        if (!thin(s) && !s.reason || Date.now() > end || this.off()) return s;
        await new Promise(x => setTimeout(x, 100));
      }
    }
    async canvas() {
      const v = (await this.call('evaluate', { expression: `(${window.__tvDraw})([], true)`, timeoutMs: 3000 }).catch(() => null))?.value;
      const a = Array.isArray(v?.area) ? v.area.map(Math.trunc) : [];
      if (a.length !== 4) return null;
      const place = `from ${a[0]},${a[1]} to ${a[2]},${a[3]}`;
      if (v.app === '') return `Canvas ${place}. draw goes on it as strokes of the mouse, with the tool that is picked: pick a pen or brush first if there is one.`;
      const l = (v.items || []).map(text);
      return `${v.app} canvas, free to draw on ${place}. ${l.length ? `On it (${v.count}):\n${l.join('\n')}` : 'It is empty.'}`;
    }

    async run(goal) {
      this.busy = true; this.stopped = false; this.steered = false; this.notes = []; this.inPlace = false;
      this.event({ type: 'busy', on: true });
      let o;
      const t = Date.now();
      try { o = await this.work(goal); } catch (e) { o = { ok: false, report: e.message, steps: 0, turns: 0 }; }
      o.ms = Date.now() - t;
      this.busy = false;
      this.call('act', { finish: true, action: 'release' }).catch(() => {});
      return o;
    }
    /** Lines that need no model, run like its own. */
    play(lines) {
      let n = 0;
      return this.hears({ waiting: false, next: async () => n++ ? { end: true } : { text: lines.join('\n') + '\n' } }, []);
    }
    async work(goal) {
      const o = { ok: false, report: '', turns: 0, steps: 0 };
      const end = (ok, report, more) => Object.assign(o, { ok, report }, more);
      const stopped = () => end(false, 'Stopped by the user', { stopped: true });
      this.brain.warm(); // starts while the page is read
      let now = await this.call('read', readOpts({ browser: true })).catch(e => ({ accessible: false, reason: e.message }));
      let fresh = this.brain.fresh(), failed = null, extra = [], failures = 0, talked = false, started = false, canvasAt = null, canvasThere = false;
      const log = [], kept = [], forgets = this.brain.forgets();
      // What was given with the goal is for the model to see.
      const whole = goal, bare = !this.given.length && !goal.includes('\n\nAttached ') && !goal.includes('\n\nFollow this skill');
      const over = turn => end(false, turn.error, turn.takeover ? { takeover: true } : {});
      // Plain commands need no thinking. From the first part on that does, the model has it.
      if (bare) {
        const parts = tvShort.parts(goal), told = [];
        for (const p of parts) {
          const c = tvShort.plainly(p, now.outline || '');
          if (!c) break;
          this.seen = now.outline || '';
          const turn = await this.play([c[0]]);
          o.steps += turn.ran; fresh = true;
          if (this.stopped) return stopped();
          if (turn.error) return over(turn);
          if (turn.page) now = turn.page;
          failed = turn.failed;
          if (failed !== null || this.steered) break;
          log.push(c[0]); told.push(c[1]);
        }
        if (told.length === parts.length && !this.steered) { const r = told.join(' '); this.unsaid.push([goal, r]); return end(true, r); }
      }
      const list = (head, l) => l.length ? `${head}:\n${l.map(([g, r]) => `- ${clip(g, 200)} → ${clip(r, 300)}`).join('\n')}\n\n` : '';
      const earlier = this.brain.fresh() && this.past.length ? list('Earlier in this session', this.past) : list('Meanwhile, done without you', this.unsaid);
      // A goal that was reached before: what worked then, for as long as the pages are the same.
      const alone = bare && !log.length && failed === null && tvShort.alone(whole, this.past.length > 0);
      let recipe = alone ? tvShort.known(whole, now.url || '', now.outline || '') : null, k = 0, story = alone ? [] : null;
      const tell = (url, page, good) => { if (story && good) { if (good.length) story.push([url, page, good]); } else story = null; };
      while (o.turns < LATE_TURNS) {
        if (this.stopped) return stopped();
        const url = now.url || '', page = now.outline || '';
        // Without the model, if this page is the one from then and nothing in it has to be judged.
        let lines = [];
        if (this.steered) { if (recipe) tvShort.drop(recipe); recipe = null; story = null; }
        if (recipe) {
          if (k >= recipe.turns.length) {
            if (tvShort.ended(recipe, url, page)) { const a = tvShort.answer(recipe); this.unsaid.push([goal, a]); return end(true, a); }
            recipe = null; // the end looks different: it says how it went
          } else {
            const r = tvShort.lines(recipe, k, page);
            if (!r) recipe = null;
            else if (tvShort.at(recipe, k, url, page) && !r[1]) {
              this.seen = page;
              const turn = await this.play(r[0]);
              o.steps += turn.ran; o.turns++; k++; fresh = true; started = false;
              if (this.stopped) { tvShort.drop(recipe); return stopped(); }
              if (turn.error) return over(turn);
              log.push(...turn.said.map(l => clip(l, 300)));
              tell(url, page, turn.good);
              now = turn.page || await this.look().catch(() => now);
              if (turn.failed !== null) { failed = turn.failed; tvShort.drop(recipe); recipe = null; }
              continue;
            } else lines = r[0];
          }
        }
        const steer = this.steered ? this.notes.splice(0).join('\n') : null;
        this.steered = false;
        if (steer !== null && (forgets || !started)) goal += `\nThe person adds, and it counts more: ${steer}`;
        const u = (now.url || '').split(/[?#]/)[0], shown = this.show(now, fresh || forgets), t = [];
        if (steer !== null && started && !forgets) t.push(`The person says: ${steer}`);
        if (forgets || !started) t.push(`${earlier}Goal: ${goal}${log.length ? `\n\nLines that have run for it so far:\n${log.slice(-40).join('\n')}` : ''}`);
        if (failed !== null) { t.push(`FAILED ${failed}\nThe lines after it did not run.`); failed = null; }
        if (lines.length) t.push(`Last time these lines were right here:\n${lines.join('\n')}\nThe page may differ now. If they still do what the goal asks, answer with the one line: same`);
        const pictures = [];
        for (const e of extra.splice(0)) if (typeof e === 'string') t.push(e); else pictures.push(e);
        t.push(shown);
        if (canvasAt !== u || canvasThere) { const c = await this.canvas(); canvasAt = u; canvasThere = c !== null; if (c) t.push(c); }
        let content = t.filter(Boolean).join('\n\n');
        if (pictures.length) content = [...pictures, { type: 'text', text: content }];
        fresh = false; started = true;
        o.turns++;
        const given = this.given.splice(0);
        if (forgets) { kept.push(...given); given.splice(0, 0, ...kept); }
        if (given.length) content = [...(Array.isArray(content) ? content : [{ type: 'text', text: content }]), ...given];
        this.unsaid = [];
        const turn = await this.hears(this.brain.ask(content), lines);
        o.steps += turn.ran;
        if (this.stopped) return stopped();
        if (turn.error) return end(false, turn.error, turn.takeover ? { takeover: true } : {});
        if (turn.same) k++;
        else if (recipe && !(turn.done !== null && turn.said.length === 1)) recipe = null;
        log.push(...turn.said.filter(l => l.toLowerCase() !== 'same').map(l => clip(l, 300)));
        tell(url, page, turn.good);
        if (this.steered) { if (turn.page) now = turn.page; extra = turn.extra; continue; }
        if (turn.ask !== null) return end(true, turn.ask, { ask: true });
        if (turn.done !== null && turn.failed === null) {
          // Kept for the next time, unless it came to nothing.
          if (story?.length) {
            const last = turn.blind ? null : turn.page ? [turn.page.url || '', turn.page.outline || ''] : [url, page];
            const r = tvShort.recipe(whole, story, turn.done, last);
            if (r) tvShort.keep(r);
          }
          return end(true, turn.done);
        }
        if (turn.talk !== null && talked) return end(true, turn.talk);
        talked = turn.talk !== null;
        failures = turn.failed !== null ? failures + 1 : 0;
        if (failures >= 6) return end(false, `It is stuck: ${turn.failed}`);
        if (turn.failed !== null) recipe = null;
        failed = turn.failed; extra = turn.extra;
        if (turn.page) now = turn.page;
      }
      return end(false, 'Not finished after 40 turns');
    }

    /** One answer of the model: its lines run as they come. */
    async hears(rx, offered = []) {
      // good: the lines that worked, by name; null when one of them can't be said again. blind: the answer came with lines before it.
      const o = { said: [], talk: null, ran: 0, extra: [], failed: null, error: null, takeover: false, done: null, ask: null, page: null, good: [], same: false, blind: false };
      const q = [], notes = [], pictures = [];
      let buf = '', ended = false, last = null, odd = null, dirty = false, snap = null;
      const take = l => {
        if (last !== null) { last += '\n' + l; return; }
        const act = parse(l, this.scale);
        if (!act) return;
        // A talkative model: words that are no lines are kept apart.
        if (act.a === 'bad' && this.brain.forgets() && /^(unknown action|not an action)/.test(act.why)) { odd ||= [act.why, '']; odd[1] += l + '\n'; return; }
        o.said.push(l.trim());
        if (act.a === 'same') {
          if (o.same) return;
          o.same = true;
          for (const was of offered) { const a = parse(was, this.scale); if (a) { o.said.push(was); q.push({ act: a, line: was, again: false }); } }
          return;
        }
        if (act.a === 'done' || act.a === 'ask') last = act.words;
        q.push({ act, line: l.trim(), again: false });
      };
      const hear = s => {
        if (s.end) { if (buf.trim()) take(buf); buf = ''; if (s.error) o.error = s.error; ended = true; return; }
        buf += s.text;
        for (let i; (i = buf.indexOf('\n')) >= 0;) { const l = buf.slice(0, i); buf = buf.slice(i + 1); take(l); }
      };
      const rest = async () => { while (!ended) hear(await rx.next()); };
      const step = what => this.event({ type: 'step', text: what });
      while (o.failed === null && !this.off()) {
        while (!ended && (!q.length || rx.waiting)) hear(await rx.next());
        if (this.off() || !q.length) break;
        const line = q[0].line, act = q[0].act;
        try {
          if (act.a === 'step') ({ snap, dirty } = await this.steps(q, ended, o, snap, dirty));
          else if (act.a === 'draw') {
            let n = 1;
            while (n < q.length && n < 80 && q[n].act.a === 'draw') n++;
            const l = q.splice(0, n);
            dirty = true; snap = null; o.good = null;
            await this.draw(l, o, notes);
          } else {
            const it = q.shift();
            switch (it.act.a) {
              case 'done': case 'ask':
                await rest();
                o.blind = o.ran > 0;
                o[it.act.a] = (last || '').trim();
                return o;
              case 'when': {
                const w = it.act.words, has = x => x.toLowerCase().includes(w.toLowerCase()), was = this.seen !== null && has(this.seen), until = Date.now() + (was ? 0 : 6000);
                let hit = false;
                for (;;) {
                  const s = snap && !dirty ? snap : await this.look();
                  hit = !was && typeof s.outline === 'string' && has(s.outline);
                  dirty = false; snap = s;
                  if (hit || this.off() || Date.now() > until) break;
                  dirty = true;
                  await new Promise(x => setTimeout(x, 120));
                }
                if (hit) { await rest(); o.done = it.act.answer; o.page = snap; o.good?.push(`wait ${JSON.stringify(w)}`); return o; }
                notes.push(`"${clip(w, 60)}" did not show up, so it is not done yet.`);
                break;
              }
              case 'bad': throw new Error(it.act.why);
              case 'say': this.event({ type: 'say', text: it.act.words }); break;
              case 'go': case 'nav': {
                if (it.act.a === 'nav' && it.act.way === 'back' && this.inPlace) {
                  snap ||= await this.look();
                  if (snap.url === this.url) { notes.push('back was left out: what you opened is on the same address, so there is nothing to go back from.'); break; }
                }
                this.inPlace = false;
                step(human(it.act));
                snap = await this.openPage(it.act.a === 'go' ? { url: it.act.url } : { action: it.act.way });
                o.ran++; dirty = false;
                break;
              }
              case 'see': {
                const s = snap && !dirty ? snap : await this.look();
                dirty = false;
                notes.push(this.show(s, false));
                snap = s;
                break;
              }
              case 'until': {
                step(human(it.act));
                const w = it.act.words, until = Date.now() + 15000;
                let was = null, hit = false;
                while (Date.now() < until && !this.off()) {
                  const f = await this.call('read', readOpts({ find: w, whole: true, maxChars: 1500, browser: true }));
                  if (f.found) { hit = true; notes.push(`Found "${clip(w, 60)}":\n${f.outline || ''}`); break; }
                  const h = f.scroll?.h || 0, there = `${h},${(f.scroll?.y || 0) >= h - (f.viewport?.h || 0) - 2}`;
                  if (was === there) break; // at the end, and nothing more came
                  was = there;
                  await this.call('act', { steps: [{ action: 'wheel', dy: 30000, dx: 0 }], read: readOpts({ maxChars: 1 }) });
                }
                if (!hit) notes.push(`"${clip(w, 60)}" did not show up, down to the end of the page.`);
                dirty = true; snap = null; o.ran++;
                break;
              }
              case 'look': {
                const s = await this.call('screenshot', { format: 'jpeg', quality: 60, maxWidth: 1280 });
                this.scale = s.scale > 0 ? s.scale : 1;
                pictures.push({ type: 'image', source: { type: 'base64', media_type: s.mimeType, data: s.data } });
                break;
              }
              case 'find': {
                const s = await this.call('read', readOpts({ find: it.act.words, whole: true, maxChars: 4000, browser: true }));
                notes.push(`Lines with "${clip(it.act.words, 60)}":\n${s.outline || '(none on this page)'}`);
                break;
              }
              case 'js': {
                const v = await this.call('evaluate', { expression: it.act.code, timeoutMs: 8000 });
                notes.push(`js: ${clip(v.error ? `error: ${text(v.error)}` : typeof v.value === 'string' ? v.value : JSON.stringify(v.value ?? null), 3000)}`);
                break;
              }
            }
          }
          const what = act.a;
          if (what === 'go' || what === 'nav' || what === 'until' || what === 'see') this.worked(o, line, '');
          if (what === 'js' || what === 'look') o.good = null;
        } catch (e) { o.failed = `${clip(line, 120)}: ${clip(e.message, 300)}`; }
        if (o.error && o.takeover) break;
      }
      if ((o.error || this.off()) && !ended) this.brain.interrupt();
      await rest(); // after a failure the rest was planned for a page that is not there
      if (o.error || this.stopped) return o;
      if (odd && !o.said.length && o.failed === null && !this.off()) { o.failed = `${odd[0]}. Answer with action lines only`; o.talk = odd[1].trim(); }
      o.page = snap && !dirty ? snap : await this.look().catch(e => ({ accessible: false, reason: e.message }));
      o.extra = [...notes, ...pictures];
      this.event({ type: 'turn', ran: o.ran, failed: o.failed || '' });
      return o;
    }
    worked(o, line, page) {
      const l = tvShort.portable(line, page);
      if (l === null) o.good = null; else o.good?.push(l);
    }
    async steps(q, ended, o, snap, dirty) {
      let n = 1;
      while (n < q.length && n < 50 && q[n].act.a === 'step') n++;
      const part = q.splice(0, n), last = ended && !q.length || q[0]?.act.a === 'see', seen = this.seen || '';
      for (const i of part) for (const k of ['target', 'to']) { const t = i.act.step[k]; if (t?.ref) { const name = nameOf(seen, t.ref); if (name) t.name = name; } }
      this.event({ type: 'step', text: human(part[0].act) });
      const send = steps => this.call('act', last ? { steps, read: readOpts() } : { steps, more: true });
      const at = r => typeof r.failedIndex === 'number' ? r.failedIndex : null;
      let r = await send(part.map(i => i.act.step));
      let i = at(r);
      if (i !== null && !r.ok && part[i]?.act.step.action === 'select' && String(r.reason).includes('needs a <select>')) {
        const bad = part[i].act.step;
        r = await send([{ action: 'click', target: bad.target }, { action: 'click', target: { text: bad.label } }, ...part.slice(i + 1).map(x => x.act.step)]);
        if (!r.ok) r.failedIndex = i + Math.max(0, (at(r) || 0) - 1);
      }
      dirty = !last;
      const ok = r.ok ? part.length : Math.min(part.length, at(r) || 0);
      o.ran += ok;
      for (const i of part.slice(0, ok)) this.worked(o, i.line, seen);
      if (ok > 0) this.inPlace = true;
      snap = r.snapshot || null;
      if (r.ok) return { snap, dirty };
      const why = String(r.reason || ''), m = /No visible element with ref (\w+)/.exec(why);
      if (m && ok < part.length && !part[ok].again) {
        const was = lineOf(seen, m[1]);
        if (was !== null) {
          const s = await this.look(), same = lineOf(s.outline || '', m[1]) === was;
          snap = s;
          if (same) { q.unshift(...part.slice(ok)); q[0].again = true; return { snap, dirty: true }; }
        }
      }
      if (/^User (has taken|took) control/.test(why)) { o.error = 'The user took control of the page'; o.takeover = true; return { snap, dirty }; }
      o.failed = `${clip(part[Math.min(ok, part.length - 1)].line, 120)}: ${clip(why || 'failed', 300)}`;
      return { snap, dirty: snap === null };
    }
    async draw(l, o, notes) {
      this.event({ type: 'step', text: human(l[0].act) });
      const r = await this.call('evaluate', { expression: `(${window.__tvDraw})(${JSON.stringify(l.map(i => i.act.spec))}, false)`, timeoutMs: 8000 });
      if (r.error) throw new Error(text(r.error));
      const v = r.value;
      if (v == null) throw new Error('there is no canvas on this page to draw on');
      if (v.strokes?.length) {
        const quick = p => Math.max(90, Math.round(p.length * 20 + p.slice(1).reduce((n, q, i) => n + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0) * 0.12));
        const steps = v.strokes.map(p => ({ action: 'drag', points: p.map(q => ({ x: q[0], y: q[1] })), durationMs: quick(p) }));
        for (let i = 0; i < steps.length; i += 40) {
          const done = await this.call('act', { steps: steps.slice(i, i + 40), more: true });
          if (!done.ok) throw new Error(text(done.reason));
          if (this.off()) return;
        }
      }
      const left = (v.left || []).map(text);
      o.ran += l.length - Math.min(left.length, l.length);
      if (left.length) notes.push(`Not drawn: ${left.join('; ')}`);
    }
  }

  // ── The bars, one for each page that has one ──
  const bars = new Map(), idle = new Map();
  function bar(page, who) {
    let p = bars.get(page);
    if (!p || who && JSON.stringify(p.who) !== JSON.stringify(who) && !p.busy) {
      const past = p?.past || [];
      p?.brain.close();
      p = new Pilot(page, who);
      p.past = past;
      bars.set(page, p);
    }
    clearTimeout(idle.get(page));
    idle.set(page, setTimeout(() => { if (!p.busy) p.brain.close(); }, 300000));
    return p;
  }
  return {
    warm(page, who) { bar(page, who).brain.warm(); },
    // `more`: what is attached, as words; `pictures`: attached pictures as image blocks.
    async say(page, who, said, more, pictures) {
      const p = bar(page, who), t = clip(said, 8000), all = t + (more || '');
      p.given.push(...(pictures || []));
      if (p.busy) { p.steer(all); p.event({ type: 'steered' }); return; }
      const r = await p.run(all);
      p.past.push([t, r.report]);
      if (p.past.length > 6) p.past.shift();
      if (p.brain.used > 60000) p.brain.close(); // a long session gets slow: start over, with what was said
      p.event({ type: 'done', ...r });
      p.event({ type: 'busy', on: false });
      if (bars.get(page) === p) { p.brain.warm(); bar(page, null); }
    },
    stop(page) { const p = bars.get(page); if (p?.busy) p.stop(); },
    close(page) { const p = bars.get(page); if (!p) return; bars.delete(page); if (p.busy) p.stop(); p.brain.close(); },
    busy: () => [...bars.values()].some(p => p.busy),
    line(id, line) { brains.get(id)?.heard(line); },
    // One that is asked anew each time has said all when it ends.
    ended(id, error) { const b = brains.get(id); if (!b) return; if (b.forgets()) { const q = b.out; b.out = null; q?.push({ end: true, error: b.interrupted ? null : error || null }); } else b.ended(error || 'The agent ended'); },
    parse, diff, human,
  };
})();
window.tvPilot = tvPilot;
