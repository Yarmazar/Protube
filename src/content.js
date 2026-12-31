// PROTUBE - content script (runs on www.youtube.com)
(() => {
  'use strict';
  if (window.__yspLoaded) return;
  window.__yspLoaded = true;

  const Y = globalThis.YSP;
  const NEWEST_SP = 'CAI=';            // YouTube's own "sort by upload date" parameter
  const INNER_CARD_SEL = [
    'ytd-video-renderer', 'yt-lockup-view-model', 'ytd-rich-item-renderer',
    'ytm-shorts-lockup-view-model', 'ytm-shorts-lockup-view-model-v2',
    'ytd-reel-item-renderer', 'ytd-grid-video-renderer', 'ytd-compact-video-renderer'
  ].join(',');

  let settings = { ...Y.DEFAULTS };
  let blockedKeys = new Set();
  let aiRe = null;
  let reveal = false;
  let managerOpen = false;
  let timer = 0;

  // ---------- helpers ----------

  const isSearch = () => location.pathname === '/results';
  const $ = (sel, root = document) => root.querySelector(sel);

  // Build DOM without innerHTML (YouTube enforces Trusted Types).
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
      else if (k === 'text') el.textContent = v;
      else if (v === true) el.setAttribute(k, '');
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) el.append(kid);
    return el;
  }

  function rebuild() {
    blockedKeys = new Set(settings.blockedChannels.map(Y.channelKey).filter(Boolean));
    aiRe = Y.buildKeywordRegex(settings.aiKeywords);
  }

  // ---------- dates in the query (YouTube supports after:/before:) ----------

  const DATE_TOKEN_RE = /(^|\s)(after|before):\d{4}-\d{2}-\d{2}(?=\s|$)/gi;
  const stripDates = q => q.replace(DATE_TOKEN_RE, ' ').replace(/\s+/g, ' ').trim();
  const shiftDay = (d, n) => {
    const t = new Date(d + 'T00:00:00Z');
    t.setUTCDate(t.getUTCDate() + n);
    return t.toISOString().slice(0, 10);
  };

  function readDates(q) {
    const a = q.match(/(?:^|\s)after:(\d{4}-\d{2}-\d{2})/i);
    const b = q.match(/(?:^|\s)before:(\d{4}-\d{2}-\d{2})/i);
    return { from: a ? a[1] : '', to: b ? shiftDay(b[1], -1) : '' };
  }

  // "To" is inclusive for the user, so before: gets the following day.
  function withDates(q, from, to) {
    q = stripDates(q);
    if (from) q += ' after:' + from;
    if (to) q += ' before:' + shiftDay(to, 1);
    return q.trim();
  }

  const currentQuery = () => new URLSearchParams(location.search).get('search_query') || '';

  function go(mutator) {
    const u = new URL(location.href);
    mutator(u);
    if (u.toString() !== location.href) location.assign(u.toString());
  }

  // Applies "keep dates for new searches" and "newest first" to a fresh search.
  function maybeRedirect() {
    if (!isSearch()) return false;
    const u = new URL(location.href);
    const q = u.searchParams.get('search_query') || '';
    if (!q) return false;
    let changed = false;
    if (settings.stickyDates && (settings.dateFrom || settings.dateTo) && !/(^|\s)(after|before):/i.test(q)) {
      u.searchParams.set('search_query', withDates(q, settings.dateFrom, settings.dateTo));
      changed = true;
    }
    if (settings.sort === 'newest' && !u.searchParams.get('sp')) {
      u.searchParams.set('sp', NEWEST_SP);
      changed = true;
    }
    if (!changed) return false;
    // Loop guard: never redirect the same URL twice in a tab session.
    const key = 'ysp-redirected:' + location.href;
    try {
      if (sessionStorage.getItem(key)) return false;
      sessionStorage.setItem(key, '1');
    } catch (e) { /* ignore */ }
    location.replace(u.toString());
    return true;
  }

  // ---------- reading a result card ----------

  function videoIdOf(href) {
    if (!href) return null;
    let m = href.match(/\/shorts\/([\w-]{5,})/);
    if (m) return { id: m[1], short: true };
    m = href.match(/[?&]v=([\w-]{5,})/);
    if (m) return { id: m[1], short: false };
    return null;
  }

  const CH_HREF_RE = /^(?:https?:\/\/www\.youtube\.com)?\/(@[^/?#]+|channel\/[^/?#]+|c\/[^/?#]+|user\/[^/?#]+)/;

  function readCard(el) {
    const ids = new Map();
    let channelLink = null;
    for (const a of el.querySelectorAll('a[href]')) {
      if (a.closest('.ysp-block')) continue;
      const href = a.getAttribute('href');
      const v = videoIdOf(href);
      if (v) { if (!ids.has(v.id)) ids.set(v.id, v.short); continue; }
      if (!channelLink && CH_HREF_RE.test(href) && a.textContent.trim()) channelLink = a;
    }
    const titleEl = $('#video-title', el) || $('h3', el);
    const title = ((titleEl && (titleEl.getAttribute('title') || titleEl.textContent)) || '').trim();
    const chHref = channelLink ? channelLink.getAttribute('href') : '';
    const chMatch = chHref.match(CH_HREF_RE);
    // Sidebar cards often show the channel as plain text instead of a link.
    let channelName = channelLink ? channelLink.textContent.trim() : '';
    if (!channelName) {
      const t = $('ytd-channel-name #text', el) || $('ytd-channel-name', el) ||
                $('[class*="content-metadata-view-model"] [class*="metadata-text"]', el);
      channelName = t ? t.textContent.trim() : '';
    }
    return {
      ids,
      title,
      duration: durationOf(el),
      views: viewsOf(el),
      channelName,
      channelId: chMatch ? decodeURIComponent(chMatch[1]).replace(/^(channel|c|user)\//, '') : '',
      channelPath: chMatch ? '/' + chMatch[1] : '',
      isChannelCard: el.matches('ytd-channel-renderer') ||
        (ids.size === 0 && !!channelLink && /subscribers|abone/i.test(el.textContent || '')),
      channelLink,
      text: el.textContent || ''
    };
  }

  // Video length from the thumbnail badge ("15:48", "1:09:10"). The badge comes first in the card,
  // so the first text node that is exactly a time is the length (description timestamps come later).
  const DUR_RE = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/;
  function durationOf(el) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let n, i = 0;
    while ((n = w.nextNode()) && i++ < 500) {
      const t = n.nodeValue.trim();
      if (t.length >= 4 && t.length <= 8) {
        const m = t.match(DUR_RE);
        if (m) return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]);
      }
    }
    return null;
  }

  // View count: "40K", "1.2M views", "1,234 views", "No views", "6,5 B", "1,2 Mn g\u00f6r\u00fcnt\u00fcleme" ...
  // In Turkish "B" means bin (thousand); in English it means billion, so the page language decides.
  const VIEWS_NODE_RE = /^\s*(\d[\d.,]*)\s*(k|m|b|bn|mn|mr|bin|milyon|milyar)?\.?\s*(views?|g\u00f6r\u00fcnt\u00fcleme|izlenme)?\s*$/i;
  const NO_VIEWS_RE = /^\s*(no views|g\u00f6r\u00fcnt\u00fcleme yok)\s*$/i;
  const LIVE_RE = /watching|waiting|izliyor|bekliyor|izleyici/i;

  function parseViews(num, unit, trHint) {
    const tr = trHint || /^tr/i.test(document.documentElement.lang || '');
    unit = (unit || '').toLowerCase();
    const mult = { k: 1e3, m: 1e6, bn: 1e9, mn: 1e6, mr: 1e9, bin: 1e3, milyon: 1e6, milyar: 1e9 };
    let m = unit === 'b' ? (tr ? 1e3 : 1e9) : (mult[unit] || 1);
    if (unit) {
      // short form with a decimal part: "1.2M" (English) / "6,5 B" (Turkish)
      const n = parseFloat(tr ? num.replace(/\./g, '').replace(',', '.') : num.replace(/,/g, ''));
      return isNaN(n) ? null : Math.round(n * m);
    }
    const n = parseInt(num.replace(/[.,]/g, ''), 10);     // full count: "1,234,567" / "1.234.567"
    return isNaN(n) ? null : n;
  }

  // Returns the view count, or null if unknown (live streams, premieres, unknown formats).
  function viewsOf(el) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let n, i = 0;
    while ((n = w.nextNode()) && i++ < 500) {
      const t = n.nodeValue.trim();
      if (t) nodes.push(t);
    }
    if (nodes.some(t => t.length < 40 && LIVE_RE.test(t) && /\d/.test(t))) return null;
    // Turkish card? ("\u00f6nce", "g\u00f6r\u00fcnt\u00fcleme") - there "B" means bin (thousand), not billion.
    const tr = nodes.some(t => t.length < 60 && /\d.*\s(\u00f6nce|g\u00f6r\u00fcnt\u00fcleme)/i.test(t));
    // 1) a text that says "views" / "g\u00f6r\u00fcnt\u00fcleme"
    for (const t of nodes) {
      if (NO_VIEWS_RE.test(t)) return 0;
      const m = t.match(VIEWS_NODE_RE);
      if (m && m[3]) return parseViews(m[1], m[2], tr);
    }
    // 2) compact layout: "40K" right before the age ("\u2022 11y ago") in the same row.
    //    (Looking only right before the age avoids thumbnail badges like "4K".)
    const ageIdx = nodes.findIndex(t => AGE_RE.test(t));
    for (let k = ageIdx - 1; k >= 0 && k >= ageIdx - 3; k--) {
      const t = nodes[k].replace(/[\u2022\u00b7]/g, '').trim();
      if (!t) continue;
      const m = t.match(VIEWS_NODE_RE);
      if (m) return parseViews(m[1], m[2], tr);
    }
    // 3) everything in one text: "40K views \u2022 3 days ago" / "40K \u2022 3 days ago"
    for (const t of nodes) {
      const m = t.match(/(\d[\d.,]*)\s*(k|m|b|bn|mn|mr|bin|milyon|milyar)?\.?\s*(?:views?|g\u00f6r\u00fcnt\u00fcleme|izlenme)?\s*[\u2022\u00b7]\s*(?:streamed\s+)?\d/i);
      if (m && AGE_RE.test(t)) return parseViews(m[1], m[2], tr);
    }
    return null;
  }

  // "11y ago", "3mo ago", "2 weeks ago", "Streamed 5 days ago", "3 y\u0131l \u00f6nce", "2 hafta \u00f6nce" ...
  const AGE_RE = /(\d+)\s*(years?|yrs?|y\u0131l|months?|mo|ay|weeks?|wks?|hafta|hf|days?|g\u00fcn|hours?|hrs?|saat|minutes?|mins?|dakika|dk|seconds?|secs?|saniye|sn|sa|y|w|d|h|m|s)\.?\s+(?:ago|\u00f6nce)/i;
  const UNIT_SECONDS = [
    [/^(dakika|dk|min|m$)/i, 60],
    [/^(saniye|sn|sec|s$|second)/i, 1],
    [/^(hafta|hf|w|week|wk)/i, 604800],
    [/^(saat|sa$|h|hour|hr)/i, 3600],
    [/^(g\u00fcn|d|day)/i, 86400],
    [/^(ay|mo|month)/i, 2629800],
    [/^(y\u0131l|y|year|yr)/i, 31557600]
  ];

  function ageSeconds(text) {
    const m = text.match(AGE_RE);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    for (const [re, sec] of UNIT_SECONDS) if (re.test(m[2])) return n * sec;
    return null;
  }

  function isBlocked(info) {
    if (!blockedKeys.size) return false;
    return (info.channelName && blockedKeys.has(Y.channelKey(info.channelName))) ||
           (info.channelId && blockedKeys.has(Y.channelKey(info.channelId)));
  }

  function reasonFor(info) {
    const single = info.ids.size === 1;
    if (settings.hideShorts && single && [...info.ids.values()][0]) return 'Shorts';
    if (isBlocked(info)) return 'Blocked channel';
    if (single && info.duration != null && (settings.durMin || settings.durMax)) {
      if (settings.durMin && info.duration < settings.durMin * 60) return 'Length';
      if (settings.durMax && info.duration > settings.durMax * 60) return 'Length';
    }
    if (single && settings.minViews && info.views != null && !info.ids.get([...info.ids.keys()][0]) &&
        info.views < settings.minViews) return 'Views';
    const key = info.channelId ? Y.channelKey(info.channelId) : '';
    // A channel result shows the channel's description: remember it for that channel's videos.
    if (info.isChannelCard && key) rememberDesc(key, info.text, 'card');
    if (!settings.hideAI) return null;
    if (aiRe && aiRe.test(info.title + ' ' + info.channelName + ' ' + info.text)) return 'AI content';
    // Full video description + tags + YouTube's own "altered or synthetic content" label.
    const vid = single ? [...info.ids.keys()][0] : '';
    if (vid && !info.ids.get(vid)) {
      const v = videoCache[vid];
      if (v) {
        if (v.l) return 'AI label';
        if (v.d && aiRe && aiRe.test(v.d)) return 'AI description';
      } else if (settings.checkVideoDesc) {
        requestVideo(vid);
      }
    }
    if (!aiRe) return null;
    if (key && (single || info.isChannelCard)) {
      if (channelIsAI(key)) return 'AI channel';
      if (single && settings.checkChannelDesc && info.channelPath) requestDesc(key, info.channelPath);
    }
    return null;
  }

  // ---------- channel descriptions (for the AI filter) ----------

  const CACHE_KEY = 'channelDescCache';
  const CACHE_TTL = 14 * 86400e3;
  const CACHE_MAX = 3000;
  let descCache = {};          // channelKey -> { d: description, t: time, src: 'card' | 'page' }
  let cacheTimer = 0;
  const pending = new Set();
  const queue = [];
  let active = 0;
  let pausedUntil = 0;

  async function loadCache() {
    try {
      const r = await Y.api.storage.local.get(CACHE_KEY);
      descCache = (r && r[CACHE_KEY]) || {};
    } catch (e) { descCache = {}; }
  }

  function persistCache() {
    if (cacheTimer) return;
    cacheTimer = setTimeout(async () => {
      cacheTimer = 0;
      const now = Date.now();
      let entries = Object.entries(descCache).filter(([, v]) => now - v.t < CACHE_TTL);
      if (entries.length > CACHE_MAX) entries = entries.sort((a, b) => b[1].t - a[1].t).slice(0, CACHE_MAX);
      descCache = Object.fromEntries(entries);
      try { await Y.api.storage.local.set({ [CACHE_KEY]: descCache }); } catch (e) { /* ignore */ }
    }, 2000);
  }

  function rememberDesc(key, text, src) {
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
    const old = descCache[key];
    if (src === 'card') {
      if (old && old.src === 'page') {
        if (old.d.includes(text)) return;
        text = (old.d + ' ' + text).slice(0, 4000);
        src = 'page';
      } else if (old && old.d === text) return;
    }
    descCache[key] = { d: text, t: Date.now(), src };
    persistCache();
  }

  function channelIsAI(key) {
    const e = descCache[key];
    return !!(e && e.d && aiRe && aiRe.test(e.d));
  }

  function requestDesc(key, path) {
    const e = descCache[key];
    if ((e && e.src === 'page' && Date.now() - e.t < CACHE_TTL) || pending.has(key)) return;
    pending.add(key);
    queue.push({ key, path });
    pump();
  }

  // ---------- full video descriptions (for the AI filter) ----------

  const VCACHE_KEY = 'videoDescCache';
  const VCACHE_MAX = 2000;
  let videoCache = {};         // videoId -> { d: description + tags, l: has AI label, t: time }
  let vcacheTimer = 0;
  const vpending = new Set();
  // YouTube's disclosure for realistic altered / AI-generated content (page fetched with hl=en).
  const AI_LABEL_RE = /Altered or synthetic content|Sound or visuals were significantly edited or digitally generated/i;

  async function loadVideoCache() {
    try {
      const r = await Y.api.storage.local.get(VCACHE_KEY);
      videoCache = (r && r[VCACHE_KEY]) || {};
    } catch (e) { videoCache = {}; }
  }

  function persistVideoCache() {
    if (vcacheTimer) return;
    vcacheTimer = setTimeout(async () => {
      vcacheTimer = 0;
      const now = Date.now();
      let entries = Object.entries(videoCache).filter(([, v]) => now - v.t < CACHE_TTL);
      if (entries.length > VCACHE_MAX) entries = entries.sort((a, b) => b[1].t - a[1].t).slice(0, VCACHE_MAX);
      videoCache = Object.fromEntries(entries);
      try { await Y.api.storage.local.set({ [VCACHE_KEY]: videoCache }); } catch (e) { /* ignore */ }
    }, 2000);
  }

  function requestVideo(id) {
    if (vpending.has(id)) return;
    vpending.add(id);
    queue.push({ kind: 'video', key: id });
    pump();
  }

  function jsonString(s) { try { return JSON.parse('"' + s + '"'); } catch (e) { return s; } }

  function extractVideo(html) {
    const m = html.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
    if (!m) return null;
    let d = jsonString(m[1]);
    const k = html.match(/"keywords":\[((?:"(?:[^"\\]|\\.)*",?)*)\]/);
    if (k) { try { d += ' ' + JSON.parse('[' + k[1] + ']').join(' '); } catch (e) { /* ignore */ } }
    return d;
  }

  async function fetchVideo({ key }) {
    try {
      const res = await fetch('https://www.youtube.com/watch?v=' + encodeURIComponent(key) + '&hl=en', { credentials: 'include' });
      if (res.status === 429 || res.status >= 500) { pausedUntil = Date.now() + 120000; return; }
      if (!res.ok) { videoCache[key] = { d: '', l: false, t: Date.now() }; persistVideoCache(); return; }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let html = '';
      let label = false;
      while (html.length < 3000000) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = dec.decode(value, { stream: true });
        html += chunk;
        if (AI_LABEL_RE.test(html.slice(-chunk.length - 200))) { label = true; break; }
      }
      reader.cancel().catch(() => {});
      const d = extractVideo(html);
      videoCache[key] = { d: (d || '').replace(/\s+/g, ' ').slice(0, 1500), l: label, t: Date.now() };
      persistVideoCache();
      if (label || (aiRe && d && aiRe.test(d))) schedule(0);
    } catch (e) { /* network error: try again next time */ }
  }

  function pump() {
    while (active < 2 && queue.length && Date.now() >= pausedUntil) {
      const job = queue.shift();
      active++;
      (job.kind === 'video' ? fetchVideo(job) : fetchDesc(job)).finally(() => {
        if (job.kind === 'video') vpending.delete(job.key);
        active--;
        pending.delete(job.key);
        setTimeout(pump, 250);
      });
    }
    if (queue.length && Date.now() < pausedUntil) setTimeout(pump, pausedUntil - Date.now() + 50);
  }

  function decodeEntities(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|#39|lt|gt|nbsp);/gi, (m, c) => {
      c = c.toLowerCase();
      if (c[0] === '#') return String.fromCodePoint(c[1] === 'x' ? parseInt(c.slice(2), 16) : parseInt(c.slice(1), 10));
      return { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ' }[c] || m;
    });
  }

  function extractDesc(html) {
    let m = html.match(/<meta[^>]+property="og:description"[^>]+content="([^"]*)"/i) ||
            html.match(/<meta[^>]+name="description"[^>]+content="([^"]*)"/i);
    if (m) return decodeEntities(m[1]);
    m = html.match(/"channelMetadataRenderer":\{"title":"(?:[^"\\]|\\.)*","description":"((?:[^"\\]|\\.)*)"/);
    if (m) { try { return JSON.parse('"' + m[1] + '"'); } catch (e) { return m[1]; } }
    return null;
  }

  async function fetchDesc({ key, path }) {
    try {
      const res = await fetch(new URL(path, location.origin).toString(), { credentials: 'include' });
      if (res.status === 429 || res.status >= 500) { pausedUntil = Date.now() + 120000; return; }
      if (!res.ok) { rememberDesc(key, '', 'page'); return; }
      // Only read until the description shows up (it's in the page <head>).
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let html = '';
      let desc = null;
      while (html.length < 800000) {
        const { done, value } = await reader.read();
        if (done) break;
        html += dec.decode(value, { stream: true });
        desc = extractDesc(html);
        if (desc !== null) break;
      }
      reader.cancel().catch(() => {});
      const old = descCache[key];
      const extra = old && old.src === 'card' ? ' ' + old.d : '';
      rememberDesc(key, (desc || '') + extra, 'page');
      if (channelIsAI(key)) schedule(0);
    } catch (e) { /* network error: try again next time */ }
  }

  function mark(el, reason) {
    if (reason) {
      if (el.getAttribute('data-ysp-hidden') !== reason) el.setAttribute('data-ysp-hidden', reason);
    } else if (el.hasAttribute('data-ysp-hidden')) {
      el.removeAttribute('data-ysp-hidden');
    }
  }

  function ensureBlockButton(card, info) {
    if (!info.channelLink) return;
    if (!card.classList.contains('ysp-card')) card.classList.add('ysp-card');
    if (card.querySelector('.ysp-block')) return;
    const btn = h('button', {
      class: 'ysp-block', type: 'button', 'data-tip': 'Block this channel: its videos will be hidden from search results, the home page and the sidebar. Undo in \u201cBlocked channels\u201d.',
      text: '\u2298 Block',
      on: {
        click: async e => {
          e.preventDefault(); e.stopPropagation();
          const now = readCard(card);          // re-read: YouTube recycles card elements
          const entry = now.channelId || now.channelName;
          if (!entry) return;
          if (!settings.blockedChannels.some(c => Y.channelKey(c) === Y.channelKey(entry))) {
            settings.blockedChannels = [...settings.blockedChannels, entry];
            rebuild(); schedule(0);
            await Y.save({ blockedChannels: settings.blockedChannels });
          }
        },
        mousedown: e => e.stopPropagation()
      }
    });
    info.channelLink.insertAdjacentElement('afterend', btn);
  }

  // ---------- clutter ----------

  // Ads and promoted tiles.
  const AD_SEL = [
    'ytd-ad-slot-renderer', 'ytd-in-feed-ad-layout-renderer', 'ytd-promoted-sparkles-web-renderer',
    'ytd-promoted-video-renderer', 'ytd-compact-promoted-video-renderer', 'ytd-search-pyv-renderer',
    'ytd-banner-promo-renderer', 'ytd-statement-banner-renderer', 'ytd-brand-video-singleton-renderer',
    'ytd-brand-video-shelf-renderer'
  ].join(',');
  // Rows/shelves mixed into results: "People also watched", "For you", "Previously watched",
  // "Searches related to", Shorts rows, news, posts ...
  const SHELF_SEL = [
    'ytd-shelf-renderer', 'ytd-horizontal-card-list-renderer', 'ytd-vertical-list-renderer',
    'ytd-rich-shelf-renderer', 'ytd-rich-section-renderer', 'ytd-reel-shelf-renderer', 'grid-shelf-view-model'
  ].join(',');
  // Single results that happen to contain several video links (playlists, mixes).
  const SINGLE_SEL = [
    'ytd-playlist-renderer', 'ytd-radio-renderer', 'ytd-compact-playlist-renderer', 'ytd-compact-radio-renderer',
    'yt-lockup-view-model', 'ytd-rich-item-renderer', 'ytd-video-renderer', 'ytd-channel-renderer'
  ].join(',');
  const FEED_CARD_SEL = [
    'ytd-rich-item-renderer', 'ytd-compact-video-renderer', 'ytd-compact-radio-renderer', 'ytd-compact-playlist-renderer',
    'yt-lockup-view-model', 'ytd-video-renderer', 'ytd-grid-video-renderer', 'ytm-shorts-lockup-view-model',
    'ytm-shorts-lockup-view-model-v2', 'ytd-reel-item-renderer'
  ].join(',');

  const isAd = el => el.matches(AD_SEL) || !!el.querySelector(AD_SEL);
  const isShelf = (el, info) => !el.matches(SINGLE_SEL) && (el.matches(SHELF_SEL) || info.ids.size > 1);
  const allShorts = info => info.ids.size > 0 && [...info.ids.values()].every(Boolean);

  function shelfReason(info) {
    if (settings.hideShorts && allShorts(info)) return 'Shorts';
    if (settings.hideJunk) return 'Clutter';
    return null;
  }

  // ---------- home page + "Up next" sidebar ----------

  function processFeed(root, enabled) {
    if (!root) return;
    for (const sh of root.querySelectorAll(SHELF_SEL)) {
      if (sh.parentElement.closest(SHELF_SEL)) continue;            // outermost shelves only
      mark(sh, enabled ? shelfReason(readCard(sh)) : null);
    }
    for (const ad of root.querySelectorAll(AD_SEL)) {
      mark(ad.closest('ytd-rich-item-renderer') || ad, enabled && settings.hideJunk ? 'Clutter' : null);
    }
    for (const card of root.querySelectorAll(FEED_CARD_SEL)) {
      if (card.parentElement.closest(FEED_CARD_SEL)) continue;      // outermost cards only
      if (isAd(card)) continue;
      const sh = card.closest(SHELF_SEL);
      if (sh && sh.hasAttribute('data-ysp-hidden')) continue;
      const info = readCard(card);
      mark(card, enabled && info.ids.size <= 1 ? reasonFor(info) : null);
      if (enabled && info.ids.size === 1) ensureBlockButton(card, info);
    }
  }

  // ---------- collecting results ----------

  function topItems() {
    const out = [];
    document.querySelectorAll('ytd-search ytd-item-section-renderer > #contents').forEach(c => {
      for (const k of c.children) {
        if (k.matches('ytd-continuation-item-renderer') || k.id === 'ysp-panel') continue;
        out.push(k);
      }
    });
    if (out.length) return out;
    // Fallback for unexpected layouts: outermost known card elements.
    return [...document.querySelectorAll('ytd-search ' + INNER_CARD_SEL.split(',').join(', ytd-search '))]
      .filter(el => !el.parentElement.closest(INNER_CARD_SEL));
  }

  function processResults() {
    const counts = { total: 0, Shorts: 0, Clutter: 0, Length: 0, Views: 0, 'AI content': 0, 'AI description': 0, 'AI label': 0, 'AI channel': 0, 'Blocked channel': 0 };
    const dated = [];
    const add = r => { if (r) { counts.total++; counts[r]++; } };

    for (const item of topItems()) {
      const info = readCard(item);
      if (isAd(item)) {
        const r = settings.hideJunk ? 'Clutter' : null;
        mark(item, r); add(r);
        dated.push([item, null]);
        continue;
      }
      if (!isShelf(item, info)) {
        // single video / short / channel / playlist card
        const r = reasonFor(info);
        mark(item, r); add(r);
        if (info.ids.size === 1) ensureBlockButton(item, info);
        dated.push([item, info.ids.size === 1 ? ageSeconds(info.text) : null]);
      } else {
        // a shelf (Shorts row, "People also watched", ...)
        const r = shelfReason(info);
        mark(item, r); add(r);
        if (!r) {
          item.querySelectorAll(INNER_CARD_SEL).forEach(card => {
            if (card.parentElement.closest(INNER_CARD_SEL) !== null &&
                item.contains(card.parentElement.closest(INNER_CARD_SEL))) return;
            const ci = readCard(card);
            const cr = ci.ids.size <= 1 ? reasonFor(ci) : null;
            mark(card, cr); add(cr);
            if (ci.ids.size === 1) ensureBlockButton(card, ci);
          });
        }
        dated.push([item, null]);
      }
    }
    applySort(dated);
    return counts;
  }

  // Re-orders results with CSS `order` (no DOM moves, so YouTube's own code is unaffected).
  function applySort(dated) {
    const list = $('ytd-search ytd-section-list-renderer > #contents');
    const mode = settings.sort;
    if (!list || mode === 'relevance' || !dated.length) {
      document.querySelectorAll('.ysp-sort-list').forEach(e => e.classList.remove('ysp-sort-list'));
      document.querySelectorAll('.ysp-sort-flat').forEach(e => e.classList.remove('ysp-sort-flat'));
      document.querySelectorAll('[data-ysp-order]').forEach(e => { e.style.order = ''; e.removeAttribute('data-ysp-order'); });
      return;
    }
    list.classList.add('ysp-sort-list');
    const withIdx = dated.map(([el, age], i) => ({ el, age, i }));
    for (const { el } of withIdx) {
      for (let p = el.parentElement; p && p !== list; p = p.parentElement) p.classList.add('ysp-sort-flat');
    }
    const known = withIdx.filter(x => x.age != null);
    const unknown = withIdx.filter(x => x.age == null);
    known.sort((a, b) => (mode === 'newest' ? a.age - b.age : b.age - a.age) || a.i - b.i);
    known.forEach((x, n) => setOrder(x.el, n + 1));
    unknown.forEach((x, n) => setOrder(x.el, 900000 + n));
  }

  function setOrder(el, n) {
    const v = String(n);
    if (el.style.order !== v) el.style.order = v;
    if (el.getAttribute('data-ysp-order') !== v) el.setAttribute('data-ysp-order', v);
  }

  // ---------- the toolbar above the results ----------

  let panel = null;
  const ui = {};

  const TIPS = {
    brand: 'PROTUBE. Hover over any control to see what it does. More settings: click the extension icon in your browser toolbar.',
    dates: 'Date range: only show videos uploaded between these two days (both included). YouTube does the filtering, so it is exact.',
    from: 'First day to include. Leave empty for \u201cfrom the beginning\u201d.',
    to: 'Last day to include. Leave empty for \u201cup to today\u201d.',
    apply: 'Run this search again with the date range above.',
    clear: 'Remove the date range from this search.',
    sticky: 'Automatically add this date range to every new search you make, until you clear it.',
    sort: 'Order of results. \u201cNewest\u201d uses YouTube\u2019s own upload-date sort. \u201cOldest\u201d re-orders the results loaded so far (YouTube has no oldest-first option).',
    length: 'Video length: hide videos shorter than the first number or longer than the second (in minutes). Leave a box empty for no limit. Live streams have no length and are never hidden by this.',
    views: 'Minimum views: hide videos with fewer views than this number (for example 1000). Leave empty for no limit. Live streams and premieres are never hidden by this.',
    shorts: 'Hide Shorts and rows of Shorts in search results, on the home page and in the sidebar.',
    ai: 'Hide AI-generated videos, detected from the title, description, tags, the channel\u2019s description and YouTube\u2019s own AI label. Edit the keyword list in the extension settings.',
    junk: 'Hide clutter: \u201cPeople also watched\u201d, \u201cFor you\u201d, \u201cPreviously watched\u201d, \u201cSearches related to\u201d, news and post shelves, and sponsored ad tiles.',
    manage: 'Show the list of channels you blocked. Add a channel by name, @handle or link, or click \u00d7 to unblock one.',
    pin: 'Keep this bar visible at the top while you scroll through results.',
    stats: 'How many results were hidden on this page, and why.',
    reveal: 'Show hidden results faded, with the reason, to check the filters aren\u2019t too strict.',
    chInput: 'Type a channel name (as shown on YouTube), an @handle or a channel link. Separate several with commas. Press Enter to add.'
  };

  function numberBox(id, tip) {
    return h('input', { type: 'number', id, min: '0', step: '1', inputmode: 'numeric', placeholder: '\u2013', class: 'ysp-num', 'data-tip': tip });
  }

  function buildPanel() {
    ui.from = h('input', { type: 'date', id: 'ysp-from', 'data-tip': TIPS.from });
    ui.to = h('input', { type: 'date', id: 'ysp-to', 'data-tip': TIPS.to });
    ui.sticky = h('input', { type: 'checkbox', id: 'ysp-sticky' });
    ui.sort = h('select', { id: 'ysp-sort' },
      h('option', { value: 'relevance', text: 'Relevance (YouTube default)' }),
      h('option', { value: 'newest', text: 'Newest \u2192 oldest' }),
      h('option', { value: 'oldest', text: 'Oldest \u2192 newest' }));
    ui.durMin = numberBox('ysp-dmin', 'Minimum length in minutes. Shorter videos are hidden. Empty = no minimum.');
    ui.durMax = numberBox('ysp-dmax', 'Maximum length in minutes. Longer videos are hidden. Empty = no maximum.');
    ui.minViews = h('input', { type: 'number', id: 'ysp-views', min: '0', step: '100', inputmode: 'numeric', placeholder: '\u2013', class: 'ysp-num ysp-num-wide', 'data-tip': TIPS.views });
    ui.shorts = h('input', { type: 'checkbox', id: 'ysp-shorts' });
    ui.ai = h('input', { type: 'checkbox', id: 'ysp-ai' });
    ui.junk = h('input', { type: 'checkbox', id: 'ysp-junk' });
    ui.pin = h('input', { type: 'checkbox', id: 'ysp-pin' });
    ui.stats = h('span', { class: 'ysp-stats', 'data-tip': TIPS.stats });
    ui.reveal = h('button', { type: 'button', class: 'ysp-btn ysp-ghost', 'data-tip': TIPS.reveal });
    ui.manage = h('button', { type: 'button', class: 'ysp-btn ysp-ghost', 'data-tip': TIPS.manage });
    ui.chInput = h('input', { type: 'text', placeholder: 'Channel name, @handle or channel URL (comma separates several)', 'data-tip': TIPS.chInput });
    ui.chList = h('div', { class: 'ysp-chips' });
    ui.manager = h('div', { class: 'ysp-manager', hidden: true },
      h('div', { class: 'ysp-row' }, ui.chInput,
        h('button', { type: 'button', class: 'ysp-btn', text: 'Add', 'data-tip': 'Add the channel(s) typed on the left to your blocked list.', on: { click: addChannels } })),
      ui.chList);

    ui.chInput.addEventListener('keydown', e => { if (e.key === 'Enter') addChannels(); });
    [ui.from, ui.to].forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') applyDates(); }));
    const saveDur = () => saveSetting({
      durMin: Math.max(0, parseInt(ui.durMin.value, 10) || 0),
      durMax: Math.max(0, parseInt(ui.durMax.value, 10) || 0)
    });
    const saveViews = () => saveSetting({ minViews: Math.max(0, parseInt(ui.minViews.value, 10) || 0) });
    ui.minViews.addEventListener('change', saveViews);
    ui.minViews.addEventListener('keydown', e => { if (e.key === 'Enter') saveViews(); });
    [ui.durMin, ui.durMax].forEach(i => {
      i.addEventListener('change', saveDur);
      i.addEventListener('keydown', e => { if (e.key === 'Enter') saveDur(); });
    });

    ui.sticky.addEventListener('change', () => saveSetting({ stickyDates: ui.sticky.checked, dateFrom: ui.from.value, dateTo: ui.to.value }));
    ui.shorts.addEventListener('change', () => saveSetting({ hideShorts: ui.shorts.checked }));
    ui.ai.addEventListener('change', () => saveSetting({ hideAI: ui.ai.checked }));
    ui.junk.addEventListener('change', () => saveSetting({ hideJunk: ui.junk.checked }));
    ui.pin.addEventListener('change', () => saveSetting({ stickyBar: ui.pin.checked }));
    ui.sort.addEventListener('change', onSortChange);
    ui.reveal.addEventListener('click', () => { reveal = !reveal; schedule(0); });
    ui.manage.addEventListener('click', () => { managerOpen = !managerOpen; renderManager(); });

    panel = h('div', { id: 'ysp-panel' },
      h('div', { class: 'ysp-row' },
        h('span', { class: 'ysp-brand', text: 'PROTUBE', 'data-tip': TIPS.brand }),
        h('span', { class: 'ysp-group', 'data-tip': TIPS.dates },
          h('label', { text: 'From ' }, ui.from),
          h('label', { text: 'To ' }, ui.to)),
        h('span', { class: 'ysp-group' },
          h('button', { type: 'button', class: 'ysp-btn', text: 'Apply dates', 'data-tip': TIPS.apply, on: { click: applyDates } }),
          h('button', { type: 'button', class: 'ysp-btn ysp-ghost', text: 'Clear', 'data-tip': TIPS.clear, on: { click: clearDates } }),
          h('label', { class: 'ysp-check', 'data-tip': TIPS.sticky }, ui.sticky, ' Keep for new searches')),
        h('span', { class: 'ysp-group', 'data-tip': TIPS.sort },
          h('label', { text: 'Sort ' }, ui.sort)),
        h('label', { class: 'ysp-check ysp-pin', 'data-tip': TIPS.pin }, ui.pin, ' \ud83d\udccc Pin bar')),
      h('div', { class: 'ysp-row' },
        h('span', { class: 'ysp-group', 'data-tip': TIPS.length },
          h('span', { text: 'Length' }), ui.durMin, h('span', { text: '\u2013' }), ui.durMax, h('span', { text: 'min' })),
        h('span', { class: 'ysp-group', 'data-tip': TIPS.views },
          h('span', { text: 'Min views' }), ui.minViews),
        h('span', { class: 'ysp-group' },
          h('label', { class: 'ysp-check', 'data-tip': TIPS.shorts }, ui.shorts, ' Hide Shorts'),
          h('label', { class: 'ysp-check', 'data-tip': TIPS.ai }, ui.ai, ' Hide AI'),
          h('label', { class: 'ysp-check', 'data-tip': TIPS.junk }, ui.junk, ' Hide clutter'),
          ui.manage)),
      h('div', { class: 'ysp-row ysp-sub' }, ui.stats, ui.reveal),
      ui.manager);
    // Keep YouTube's keyboard shortcuts from firing while typing in the bar.
    panel.addEventListener('keydown', e => e.stopPropagation());
  }

  // The bar sits inside a placeholder ("spacer") above the results. When pinned and scrolled past,
  // the bar itself moves to <body> as position:fixed and the spacer keeps its height, so nothing jumps.
  // (CSS position:sticky is not used: YouTube's page wrappers can silently disable it.)
  let spacer = null;
  let pinned = false;

  function ensurePanel() {
    if (!panel) buildPanel();
    if (!spacer) spacer = h('div', { id: 'ysp-spacer' });
    const list = $('ytd-search ytd-section-list-renderer');
    const host = list ? list.parentElement : $('ytd-search');
    if (!host) return;
    if (spacer.parentElement !== host || (list && spacer.nextElementSibling !== list)) {
      host.insertBefore(spacer, list || host.firstChild);
    }
    if (!pinned && panel.parentElement !== spacer) spacer.appendChild(panel);
  }

  function mastheadBottom() {
    const m = $('#masthead-container') || $('ytd-masthead') || $('#masthead');
    const b = m ? m.getBoundingClientRect().bottom : 0;
    return b > 0 && b < 200 ? b : 56;
  }

  function setPinned(on) {
    if (on === pinned) return;
    pinned = on;
    if (on) {
      spacer.style.height = panel.offsetHeight + 'px';
      panel.classList.add('ysp-fixed');
      document.body.appendChild(panel);
    } else {
      panel.classList.remove('ysp-fixed');
      panel.style.top = panel.style.left = panel.style.width = '';
      if (spacer) { spacer.appendChild(panel); spacer.style.height = ''; }
    }
  }

  function updatePin() {
    if (!panel || !spacer) return;
    const want = !!settings.stickyBar && isSearch() && spacer.isConnected;
    if (!want) { setPinned(false); return; }
    const top = mastheadBottom() + 6;
    const r = spacer.getBoundingClientRect();
    if (r.width === 0) { setPinned(false); return; }        // results page hidden (e.g. mini-player)
    setPinned(r.top < top);
    if (pinned) {
      const t = top + 'px', l = r.left + 'px', w = r.width + 'px';
      if (panel.style.top !== t) panel.style.top = t;
      if (panel.style.left !== l) panel.style.left = l;
      if (panel.style.width !== w) panel.style.width = w;
    }
  }

  let pinFrame = 0;
  function schedulePin() {
    if (pinFrame) return;
    pinFrame = requestAnimationFrame(() => { pinFrame = 0; updatePin(); });
  }

  function setText(el, t) { if (el.textContent !== t) el.textContent = t; }
  function setVal(el, v) { if (document.activeElement !== el && el.value !== v) el.value = v; }
  function setChecked(el, v) { if (el.checked !== v) el.checked = v; }

  function syncPanel(counts) {
    const d = readDates(currentQuery());
    setVal(ui.from, d.from);
    setVal(ui.to, d.to);
    setChecked(ui.sticky, !!settings.stickyDates);
    setVal(ui.sort, settings.sort);
    setChecked(ui.shorts, !!settings.hideShorts);
    setChecked(ui.ai, !!settings.hideAI);
    setChecked(ui.junk, !!settings.hideJunk);
    setChecked(ui.pin, !!settings.stickyBar);
    setVal(ui.minViews, settings.minViews ? String(settings.minViews) : '');
    setVal(ui.durMin, settings.durMin ? String(settings.durMin) : '');
    setVal(ui.durMax, settings.durMax ? String(settings.durMax) : '');
    setText(ui.manage, `Blocked channels (${settings.blockedChannels.length}) ${managerOpen ? '\u25b4' : '\u25be'}`);
    const parts = ['Shorts', 'Clutter', 'Length', 'Views', 'AI content', 'AI description', 'AI label', 'AI channel', 'Blocked channel'].filter(k => counts[k]).map(k => `${k}: ${counts[k]}`);
    let stats = counts.total ? `Hidden ${counts.total} result${counts.total === 1 ? '' : 's'} (${parts.join(', ')})` : 'Nothing hidden on this page';
    const checking = pending.size + vpending.size;
    if (checking) stats += ` \u00b7 Checking ${checking} description${checking === 1 ? '' : 's'} for AI\u2026`;
    if (settings.sort === 'oldest') stats += ' \u00b7 Oldest-first sorts the results loaded so far \u2014 scroll to load more';
    setText(ui.stats, stats);
    ui.reveal.hidden = !counts.total;
    setText(ui.reveal, reveal ? 'Hide them again' : 'Show hidden');
  }

  function renderManager() {
    ui.manager.hidden = !managerOpen;
    ui.chList.replaceChildren(...(settings.blockedChannels.length
      ? settings.blockedChannels.map(c => h('span', { class: 'ysp-chip' }, c,
          h('button', { type: 'button', 'data-tip': 'Unblock this channel', text: '\u00d7', on: { click: () => removeChannel(c) } })))
      : [h('span', { class: 'ysp-muted', text: 'No blocked channels yet. Use \u201c\u2298 Block\u201d next to a channel name, or add one above.' })]));
    setText(ui.manage, `Blocked channels (${settings.blockedChannels.length}) ${managerOpen ? '\u25b4' : '\u25be'}`);
  }

  async function addChannels() {
    const entries = Y.splitList(ui.chInput.value).map(Y.normalizeChannel).filter(Boolean);
    const keys = new Set(settings.blockedChannels.map(Y.channelKey));
    const next = [...settings.blockedChannels];
    for (const e of entries) if (!keys.has(Y.channelKey(e))) { keys.add(Y.channelKey(e)); next.push(e); }
    ui.chInput.value = '';
    await saveSetting({ blockedChannels: next });
  }

  async function removeChannel(c) {
    await saveSetting({ blockedChannels: settings.blockedChannels.filter(x => x !== c) });
  }

  async function saveSetting(patch) {
    Object.assign(settings, patch);
    rebuild();
    renderManager();
    schedule(0);
    await Y.save(patch);
  }

  async function applyDates() {
    let from = ui.from.value, to = ui.to.value;
    if (from && to && from > to) [from, to] = [to, from];
    await Y.save({ dateFrom: from, dateTo: to });
    settings.dateFrom = from; settings.dateTo = to;
    go(u => u.searchParams.set('search_query', withDates(u.searchParams.get('search_query') || '', from, to)));
  }

  async function clearDates() {
    ui.from.value = ''; ui.to.value = '';
    await Y.save({ dateFrom: '', dateTo: '' });
    settings.dateFrom = ''; settings.dateTo = '';
    go(u => u.searchParams.set('search_query', stripDates(u.searchParams.get('search_query') || '')));
  }

  async function onSortChange() {
    const mode = ui.sort.value;
    await saveSetting({ sort: mode });
    go(u => {
      const sp = u.searchParams.get('sp');
      if (mode === 'newest' && !sp) u.searchParams.set('sp', NEWEST_SP);
      if (mode !== 'newest' && sp === NEWEST_SP) u.searchParams.delete('sp');
    });
  }

  // ---------- main loop ----------

  // Dark theme: YouTube sets <html dark>; as a fallback, measure the page background.
  function detectDark() {
    const html = document.documentElement;
    let dark = html.hasAttribute('dark');
    if (!dark) {
      for (const el of [$('ytd-app'), document.body, html]) {
        if (!el) continue;
        const m = getComputedStyle(el).backgroundColor.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/);
        if (!m || (m[4] !== undefined && parseFloat(m[4]) === 0)) continue;   // transparent: look further up
        dark = (0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3]) < 128;
        break;
      }
    }
    if (html.classList.contains('ysp-dark') !== dark) html.classList.toggle('ysp-dark', dark);
  }

  function run() {
    timer = 0;
    detectDark();
    document.documentElement.classList.toggle('ysp-reveal', reveal && isSearch());
    const path = location.pathname;
    if (path === '/') processFeed($('ytd-browse[page-subtype="home"]'), settings.filterHome);
    if (path === '/watch') processFeed($('ytd-watch-next-secondary-results-renderer'), settings.filterSidebar);
    if (!isSearch()) {
      setPinned(false);
      if (panel && panel.isConnected) panel.remove();
      if (spacer && spacer.isConnected) spacer.remove();
      return;
    }
    ensurePanel();
    const counts = processResults();
    syncPanel(counts);
    updatePin();
  }

  function schedule(delay = 150) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, delay);
  }

  async function init() {
    settings = await Y.load();
    rebuild();
    if (maybeRedirect()) return;
    Y.enableTooltips(document);
    window.addEventListener('scroll', schedulePin, { passive: true, capture: true });
    window.addEventListener('resize', schedulePin, { passive: true });
    await loadCache();
    await loadVideoCache();
    Y.onChange(async changes => {
      if (changes.channelDescCache && !changes.channelDescCache.newValue) descCache = {};
      if (changes.videoDescCache && !changes.videoDescCache.newValue) videoCache = {};
      settings = await Y.load();
      rebuild();
      if (panel) renderManager();
      schedule(0);
    });
    document.addEventListener('yt-navigate-finish', () => { if (!maybeRedirect()) schedule(0); });
    new MutationObserver(() => schedule()).observe(document.documentElement, { childList: true, subtree: true });
    schedule(0);
  }

  // Exposed for automated tests only.
  window.__ysp = { ageSeconds, readDates, withDates, stripDates, run, viewsOf };

  init();
})();
