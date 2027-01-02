// How the pilot gets by without a model, or with less of one. Plain commands ("open github.com", "click Save") are read
// here and done at once. A goal that was reached before is done again with the lines that worked, as long as the page is
// the one they were written for.
const tvShort = (() => {
  const MARK = '\u0001', SLOT = '\u0002', NOT = '\u0003';
  // What a control is called, without its id and what it holds now; and the id.
  function controls(outline) {
    const l = [];
    for (const line of outline.split('\n')) {
      for (const m of line.matchAll(/\[((?:f\d)?([a-z])\d+)(?: ((?:"[^"]*"|[^\]"])*))?\]/g)) {
        const rest = m[3] ?? '', q = /^(\w+) "([^"]*)"/.exec(rest);
        const [kind, name] = q ? [q[1], q[2]] : rest === '' ? ['row', [...line.slice(m.index + m[0].length).split('[')[0].trim()].slice(0, 60).join('')]
          : [m[2], rest.replace(/( (disabled|selected|focused|open|closed|pressed|on|off|empty))+$/, '')];
        l.push([m[1], kind, name]);
      }
    }
    return l;
  }
  /** A line that can be said again on another drawing of the page: ids become names. null: it points at a place. */
  function portable(line, outline) {
    line = line.trim().replace(/^(?:[-*•]\s+|\d+[.)]\s+)/, '').replace(/^`+|`+$/g, '');
    const verb = line.split(/[ :]/)[0].toLowerCase();
    if (!verb && !line) return null;
    if (verb === 'js' || verb === 'look') return null;
    const all = controls(outline);
    const mark = id => {
      const c = all.find(c => c[0] === id && c[2]);
      if (!c) return null;
      const n = all.filter(x => x[1] === c[1] && x[2] === c[2]).findIndex(x => x[0] === id);
      return n < 0 ? null : `${MARK}${c[1]}|${c[2]}${MARK}${n}${MARK}`;
    };
    const m = !/^(go|open|press|say|wait|find)$/.test(verb) && /^([A-Za-z]+:?\s+)\[?((?:f\d)?[a-z]\d+)(?:\]|\b)([\s\S]*)$/.exec(line);
    if (!m) return /^[a-z]+\s+\d+(\.\d+)?\s*,\s*\d/.test(line) ? null : line;
    let rest = m[3];
    if (verb === 'drag') {
      const t = /^(\s*(?:to|->|→)?\s*)\[?((?:f\d)?[a-z]\d+)\]?\s*$/.exec(rest), b = t && mark(t[2]);
      if (!b) return null;
      rest = t[1] + b;
    }
    const a = mark(m[2]);
    return a === null ? null : m[1] + a + rest;
  }
  // The line for the page as it is now. null: what it uses isn't there.
  function here(line, outline) {
    const all = controls(outline);
    let ok = true;
    const t = line.replace(/\u0001([^\u0001|]*)\|([^\u0001]*)\u0001(\d+)\u0001/g, (_, k, name, n) => {
      const c = all.filter(c => c[1] === k && c[2] === name)[Number(n)];
      if (!c) { ok = false; return ''; }
      return c[0];
    });
    return ok ? t : null;
  }

  // ── Goals reached before ──
  const MASK = (1n << 64n) - 1n;
  function hash(s) {
    let h = 0xcbf29ce484222325n;
    for (const b of new TextEncoder().encode(s)) h = ((h ^ BigInt(b)) * 0x100000001b3n) & MASK;
    return h.toString(16).padStart(16, '0');
  }
  const word = c => c !== undefined && /^[\p{L}\p{N}]$/u.test(c);
  // `v` as a word of its own, not inside another.
  function swap(s, v, to) {
    if (!v) return s;
    const low = s.toLowerCase();
    v = v.toLowerCase();
    if (low.length !== s.length) return s.split(v).join(to);
    let out = '', at = 0;
    for (let i; (i = low.indexOf(v, at)) >= 0;) {
      const e = i + v.length;
      const own = !(word(low[i - 1]) && word(v[0])) && !(word(low[e]) && word(v[v.length - 1]));
      out += s.slice(at, i) + (own ? to : s.slice(i, e));
      at = e;
    }
    return out + s.slice(at);
  }
  const slots = (s, values) => values.reduce((s, v, i) => swap(s, v, SLOT + i + SLOT), s);
  const filled = (s, values) => values.reduce((s, v, i) => s.split(SLOT + i + SLOT).join(v), s);
  // A page as the model saw it, without ids and focus, which differ between two drawings of the same thing.
  const page = (url, outline, values) => hash(slots(`${url.split('#')[0]}\n${outline.replace(/\[(?:f\d)?[a-z]\d+/g, '[').split(' focused]').join(']')}`, values));
  // The values of a goal: what of it was typed or chosen, and its numbers that stand in a line.
  function values(goal, lines) {
    const l = [];
    const add = v => { v = v.trim(); if (v && [...v].length < 60 && !l.some(x => x.toLowerCase() === v.toLowerCase()) && swap(goal, v, NOT) !== goal) l.push(v); };
    for (const t of lines) { const m = /^(?:type|fill|paste|select)\b[\s\S]*"((?:[^"\\]|\\.)*)"/i.exec(t); if (m) add(m[1]); }
    for (const m of goal.matchAll(/\d[\d.,:\/-]*\d|\d/g)) if (lines.some(t => swap(t, m[0], NOT) !== t)) add(m[0]);
    return l.sort((a, b) => b.length - a.length); // "blue lamp" before "blue"
  }
  const plain = s => s.trim().replace(/[.! ]+$/, '').replace(/\s+/g, ' ').toLowerCase();
  /** False: it points at what was said before, or holds what must not be kept. */
  function alone(goal, past) {
    if ([...goal].length > 600 || /\b(password|passcode|mot de passe|contraseña|cvv|pin code|secret|token|credit card|card number)\b/i.test(goal)) return false;
    return !past || [...goal].every(c => c.codePointAt(0) < 0x250) && !/\b(it|its|that|this|these|those|them|they|again|other|others|another|next|previous|same|also|more|one|ones|too|instead|continue|autre|suivante?|encore|même|ça|celui|celle|le précédent|lui|aussi)\b/i.test(goal);
  }
  /** `turns`: [address, page, its lines]. `last`: address and page the answer was read from. */
  function recipe(goal, turns, done, last) {
    goal = plain(goal);
    const l = [];
    for (const t of turns.filter(t => t[2].length)) {
      // Back where it was before: what lies between led nowhere.
      const i = l.findIndex(x => page(x[0], x[1], []) === page(t[0], t[1], []));
      if (i >= 0) l.length = i;
      l.push(t);
    }
    if (!l.length || l.length > 25 || [...done].length > 2000) return null;
    const v = values(goal, l.flatMap(t => t[2]));
    // One that begins with the address of a site it names does not depend on where it is said.
    const anywhere = (i, t) => {
      if (i !== 0 || !t[0].startsWith('go ')) return false;
      try { return goal.includes(new URL(t[0].slice(3)).hostname.replace(/^www\./, '').split('.')[0]); } catch { return false; }
    };
    return {
      turns: l.map((t, i) => ({ page: anywhere(i, t[2]) ? '*' : page(t[0], t[1], v), raw: page(t[0], t[1], []), lines: t[2].map(x => slots(x, v)) })),
      done: slots(done, v), last: last ? page(last[0], last[1], v) : '', goal: slots(goal, v), values: v, at: Date.now(),
    };
  }
  const JOINS = /(,|;|\b(and|then|or|et|puis|ou|y|und)\b)/i;
  // The same recipe for this goal, if it is one of its kind.
  function fits(r, goal) {
    const g = plain(goal);
    if (g === filled(r.goal, r.values).toLowerCase()) return r;
    if (!r.values.length) return null;
    let pat = '^';
    const order = [];
    const parts = r.goal.split(SLOT);
    for (let i = 0; i < parts.length; i++) {
      if (i % 2 === 0) { pat += parts[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
      const n = Number(parts[i]);
      if (order.includes(n) || r.values[n] === undefined) return null; // said twice
      order.push(n);
      pat += /^\d/.test(r.values[n]) ? '(\\d[\\d.,:\\/-]*)' : '(.+?)';
    }
    const m = new RegExp(pat + '$', 'u').exec(g);
    if (!m) return null;
    const v = [...r.values], words = s => s.split(/\s+/).filter(Boolean).length;
    for (let i = 0; i < order.length; i++) {
      const n = order[i], now = m[i + 1];
      if (words(now) > words(v[n]) + 2 || JOINS.test(now) && !JOINS.test(v[n])) return null;
      // As it was written, with its capitals.
      const at = goal.toLowerCase().indexOf(now);
      v[n] = at >= 0 ? goal.slice(at, at + now.length) : now;
    }
    return { ...r, values: v, other: true };
  }
  const at = (r, i, url, outline) => { const t = r.turns[i]; return !!t && (t.page === '*' || t.raw === page(url, outline, []) || t.page === page(url, outline, r.values)); };
  const ended = (r, url, outline) => !r.last || r.last === page(url, outline, r.values);
  const answer = r => filled(r.done, r.values);
  /** The lines of a turn on this page, and whether another value picks what is used: then they are to be checked. */
  function lines(r, i, outline) {
    const t = r.turns[i];
    if (!t) return null;
    const picks = !!r.other && t.lines.some(l => (l.split(MARK)[1] || '').includes(SLOT) || /^(click|dblclick|rightclick|hover|check|uncheck|scroll|drag)\s+["“][^"”]*\u0002/i.test(l));
    const l = t.lines.map(l => here(filled(l, r.values), outline));
    return l.includes(null) ? null : [l, picks];
  }

  // ── Kept between starts of the app ──
  const MONTH = 30 * 86400000;
  let kept = [];
  const save = () => __tvHands(JSON.stringify({ pilot: 'recipes', list: kept }));
  const load = l => { if (Array.isArray(l)) kept = l.filter(r => r && Array.isArray(r.turns) && Array.isArray(r.values)); };
  /** How a goal was reached before; of several, the one that starts on this page. */
  function known(goal, url, outline) {
    const now = Date.now();
    const l = [...kept].reverse().filter(r => now - r.at < MONTH).map(r => fits(r, goal)).filter(Boolean);
    return l.find(r => at(r, 0, url, outline)) || l.find(r => lines(r, 0, outline)) || null;
  }
  const first = r => r.turns[0]?.page;
  function keep(r) {
    kept = kept.filter(x => x.goal !== r.goal || first(x) !== first(r));
    kept.push(r);
    if (kept.length > 200) kept.splice(0, kept.length - 200);
    save();
  }
  // It was wrong, or the person stopped it.
  function drop(r) { const n = kept.length; kept = kept.filter(x => x.goal !== r.goal); if (kept.length !== n) save(); }

  // ── Plain commands ──
  const VERBS = 'open|go|goto|visit|click|press|tap|hit|push|search|look|find|type|enter|write|scroll|reload|refresh|select|choose|pick|check|tick|fill|book|buy|add|tell|show|give|read|say|summarize|summarise|list|compare|sort|filter|download|upload|send|save|log|sign|close|play|copy|make|get|create|delete|remove|set|switch|change|use|come|return|ouvre|ouvrir|va|aller|clique|cliquer|cherche|chercher|écris|écrire|défile|dis|donne|montre|recharge';
  /** "open x.com and search for y": its parts. An "and" only parts it in front of something to do. */
  function parts(goal) {
    goal = goal.trim();
    const l = [], next = new RegExp(`^(?:${VERBS})(?![\\p{L}\\p{N}_])`, 'iu');
    let from = 0;
    for (const m of goal.matchAll(/\s*[,;.]?\s+(?:and then|then|and|puis|et puis|et|&)\s+|\s*[,;]\s+|\n+/gi)) {
      const open = (goal.slice(0, m.index).split('"').length - 1) % 2 === 1;
      if (next.test(goal.slice(m.index + m[0].length)) && !open && m.index > from) { l.push(goal.slice(from, m.index)); from = m.index + m[0].length; }
    }
    l.push(goal.slice(from));
    return l;
  }
  const SITES = { google: ['https://www.google.com/', 'search?q='], youtube: ['https://www.youtube.com/', 'results?search_query='], github: ['https://github.com/', 'search?q='], wikipedia: ['https://www.wikipedia.org/', 'w/index.php?search='], gmail: ['https://mail.google.com/', ''], 'google maps': ['https://www.google.com/maps/', 'search/'], reddit: ['https://www.reddit.com/', 'search/?q='], facebook: ['https://www.facebook.com/', ''], instagram: ['https://www.instagram.com/', ''], linkedin: ['https://www.linkedin.com/', ''], amazon: ['https://www.amazon.com/', 's?k='], duckduckgo: ['https://duckduckgo.com/', '?q='], bing: ['https://www.bing.com/', 'search?q='], 'stack overflow': ['https://stackoverflow.com/', 'search?q='], npm: ['https://www.npmjs.com/', 'search?q='], whatsapp: ['https://web.whatsapp.com/', ''] };
  const FIELDS = /^(input|textarea|select|searchbox|combobox|textbox|editor|field|password)$/;
  /** One plain command: its line, and what to say once it is done. null: this needs a model. */
  function plainly(part, outline) {
    let s = part.trim().replace(/^(?:(?:please|pls|plz|can you|could you|just|now|ok|okay|hey|s'il te pla[iî]t|stp)[\s,]+)+/i, '');
    s = s.replace(/[\s,]*(?:\b(?:please|pls|plz|for me|stp)\b)?[\s.!]*$/i, '');
    if (!s || s.length > 160 || s.includes(MARK)) return null;
    const all = controls(outline);
    const bare = t => t.trim().replace(/^["“”'«» ]+|["“”'«» ]+$/g, '').replace(/\s+/g, ' ');
    // The one control of that name.
    const one = (t, fields) => {
      const want = bare(t).toLowerCase();
      const l = all.filter(c => c[2] && c[2].toLowerCase() === want && (!fields || FIELDS.test(c[1])));
      return l.length === 1 ? [l[0][0], l[0][2]] : null;
    };
    const said = t => JSON.stringify(t);
    const q = t => new URLSearchParams([['', t]]).toString().slice(1);
    let m = /^(?:scroll|go|défile|descends|page)\s*(?:to the |to |vers le |en |a little |a bit )?(down|up|top|bottom|bas|haut)(?: of (?:the )?page)?$/i.exec(s);
    if (m) {
      const x = m[1].toLowerCase(), w = x === 'bas' ? 'down' : x === 'haut' ? 'up' : x;
      return [`scroll ${w}`, w === 'top' || w === 'bottom' ? `At the ${w} of the page.` : `Scrolled ${w}.`];
    }
    if (/^(?:go |come |va |retourne )?(?:back|en arrière)(?: to the (?:last|previous) page)?$/i.test(s)) return ['back', 'Went back.'];
    if (/^(?:go )?forward$/i.test(s)) return ['forward', 'Went forward.'];
    if (/^(?:reload|refresh|recharger?|actualiser?)(?: (?:the |this |la )?(?:page|tab|site))?$/i.test(s)) return ['reload', 'Reloaded the page.'];
    m = /^(?:press|hit)(?: the)? (enter|escape|esc|tab|space|backspace|(?:ctrl|cmd|shift|alt)\+[\w+]+|arrow ?(?:up|down|left|right))(?: key)?$/i.exec(s);
    if (m) { const k = m[1].toLowerCase() === 'esc' ? 'Escape' : m[1].replace(/ /g, ''); return [`press ${k}`, `Pressed ${k}.`]; }
    m = /^(?:search|look|google|cherche|chercher|recherche)(?: (?:for|up))?\s+(.+?)(?:\s+(?:on|in|sur|dans)\s+([\w .]+))?$/i.exec(s);
    if (m) {
      const what = bare(m[1]), by = s.toLowerCase().startsWith('google');
      if (what.split(/\s+/).length > 8 || /^(at|into|like|how|what|why|which|the (?:cheap|best|new|near)\w*|a|an|in|on)\b/i.test(what)) return null;
      let site = m[2]?.trim().toLowerCase();
      if (site && /^(this page|this site|the page|the site|here|page)$/.test(site)) site = undefined;
      site ||= by ? 'google' : undefined;
      if (site) {
        const name = site.replace(/(\.com)+$/, ''), x = SITES[name];
        return x && Object.hasOwn(SITES, name) && x[1] ? [`go ${x[0]}${x[1]}${q(what)}`, `Searched ${name} for ${what}.`] : null;
      }
      const l = all.filter(c => /^(input|searchbox|combobox|textarea)$/.test(c[1]) && /(?<![\p{L}\p{N}_])(search|recherche|rechercher|chercher|buscar|suche|find)(?![\p{L}\p{N}_])|بحث/iu.test(c[2]));
      return l.length === 1 ? [`type ${l[0][0]} ${said(what)} enter`, `Searched for ${what}.`] : null;
    }
    m = /^(?:type|enter|write|put|fill|écris|écrire)\s+(["“«'].+?["”»']|\S+)\s+(?:in|into|in the|into the|to|dans|dans le)\s+(.+?)(?:\s+(?:field|box|input|champ))?$/i.exec(s);
    if (m) {
      const c = one(m[2].replace(/^(the|le|la)\s+/i, ''), true);
      return c ? [`type ${c[0]} ${said(bare(m[1]))}`, `Typed it into ${c[1]}.`] : null;
    }
    m = /^(open|go to|goto|go|visit|navigate to|take me to|ouvre|ouvrir|va sur|aller sur|aller à|click(?: on)?|press|tap(?: on)?|hit|clique(?: sur)?|cliquer sur)\s+(.+)$/i.exec(s);
    if (m) {
      const verb = m[1].toLowerCase(), what = bare(m[2]), press = /^(click|press|tap|hit|cliq)/.test(verb);
      if (!press && /^(https?:\/\/\S+|localhost(:\d+)?(\/\S*)?|(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/\S*)?|([\w-]+\.)+[a-z]{2,}(:\d+)?(\/\S*)?)$/i.test(what)
        && !/^[^/]*\.(pdf|txt|js|ts|css|html|py|rs|md|json|png|jpe?g|zip|csv|xlsx?|docx?)$/i.test(what))
        return [`go ${what}`, `Opened ${what.replace(/^https:\/\//, '').replace(/^http:\/\//, '').replace(/\/+$/, '')}.`];
      const short = what.replace(/^(?:the|le|la|les)\s+|\s+(?:button|link|tab|menu|page|section|item|bouton|lien|onglet)$/gi, '');
      const c = one(what, false) || one(short, false);
      if (c) return [`click ${c[0]}`, press ? `Clicked ${c[1]}.` : `Opened ${c[1]}.`];
      const w = short.toLowerCase();
      if (!press && Object.hasOwn(SITES, w)) return [`go ${SITES[w][0]}`, `Opened ${short}.`];
    }
    return null;
  }
  return { parts, plainly, portable, alone, recipe, fits, at, ended, answer, lines, known, keep, drop, load };
})();
window.tvShort = tvShort;
