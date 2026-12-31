// PROTUBE - sponsor skipping on the watch page.
// Sources: SponsorBlock's community database + chapters the creator named "Sponsor", "Reklam", ...
(() => {
  'use strict';
  if (window.__yspSkipLoaded) return;
  window.__yspSkipLoaded = true;

  const Y = globalThis.YSP;
  const CAT_LABEL = {
    sponsor: 'sponsor', selfpromo: 'self-promotion', interaction: 'subscribe reminder',
    intro: 'intro', outro: 'outro', chapter: 'sponsor chapter'
  };
  // Chapter titles that mean "sponsored part" (English + Turkish).
  const CHAPTER_RE = /\b(sponsor(ed|lu|lar|umuz)?|sponsorship|reklam(lar)?|ad\s*(break|read|spot)|paid promotion|i\u015fbirli\u011fi|advertisement|advert)\b/i;

  let settings = { ...Y.DEFAULTS };
  let videoId = '';
  let segments = [];          // { start, end, category, allowed }
  let loadToken = 0;
  let ticker = 0;
  let toastTimer = 0;

  const isWatch = () => location.pathname === '/watch';
  const currentId = () => new URLSearchParams(location.search).get('v') || '';
  const player = () => document.getElementById('movie_player');
  const video = () => document.querySelector('#movie_player video.html5-main-video') || document.querySelector('#movie_player video');

  // ---------- loading segments ----------

  async function sha256Prefix(text) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].slice(0, 2).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  function sendMessage(msg) {
    return new Promise(resolve => {
      try {
        const r = Y.api.runtime.sendMessage(msg, res => resolve(res));
        if (r && typeof r.then === 'function') r.then(resolve, () => resolve(null));
      } catch (e) { resolve(null); }
    });
  }

  async function fromSponsorBlock(id) {
    const cats = settings.skipCategories || [];
    if (!cats.length) return [];
    const res = await sendMessage({ type: 'ysp-segments', prefix: await sha256Prefix(id), categories: cats });
    if (!res || !res.ok || !Array.isArray(res.data)) return [];
    const entry = res.data.find(v => v.videoID === id);
    if (!entry) return [];
    return entry.segments
      .filter(s => cats.includes(s.category) && Array.isArray(s.segment) && s.segment[1] > s.segment[0])
      .map(s => ({ start: +s.segment[0], end: +s.segment[1], category: s.category }));
  }

  // Chapters come from timestamps in the description ("05:12 Sponsor: ...").
  function toSeconds(ts) {
    return ts.split(':').reduce((acc, p) => acc * 60 + parseInt(p, 10), 0);
  }

  function chaptersFromDescription(desc) {
    const list = [];
    for (const line of desc.split('\n')) {
      const m = line.match(/^\s*[\[(]?((?:\d{1,2}:)?\d{1,2}:\d{2})[\])]?\s*[-\u2013\u2014:|.]?\s*(.+)$/) ||
                line.match(/^\s*(.+?)\s*[-\u2013\u2014:|]?\s*[\[(]?((?:\d{1,2}:)?\d{1,2}:\d{2})[\])]?\s*$/);
      if (!m) continue;
      const [ts, title] = /\d:\d\d/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
      list.push({ t: toSeconds(ts), title: title.trim() });
    }
    list.sort((a, b) => a.t - b.t);
    // A real chapter list starts at 0:00 and has at least 3 entries.
    if (list.length < 3 || list[0].t !== 0) return [];
    return list;
  }

  async function fromChapters(id) {
    try {
      const res = await fetch('https://www.youtube.com/watch?v=' + encodeURIComponent(id) + '&hl=en', { credentials: 'include' });
      if (!res.ok) return [];
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let html = '';
      let m = null;
      while (html.length < 3000000) {
        const { done, value } = await reader.read();
        if (done) break;
        html += dec.decode(value, { stream: true });
        m = html.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
        if (m) break;
      }
      reader.cancel().catch(() => {});
      if (!m) return [];
      let desc;
      try { desc = JSON.parse('"' + m[1] + '"'); } catch (e) { return []; }
      const ch = chaptersFromDescription(desc);
      const out = [];
      ch.forEach((c, i) => {
        if (CHAPTER_RE.test(c.title)) {
          out.push({ start: c.t, end: i + 1 < ch.length ? ch[i + 1].t : Infinity, category: 'chapter' });
        }
      });
      return out;
    } catch (e) { return []; }
  }

  function merge(list) {
    list = list.filter(s => isFinite(s.start)).sort((a, b) => a.start - b.start);
    const out = [];
    for (const s of list) {
      const last = out[out.length - 1];
      if (last && s.start <= last.end + 0.5) {
        last.end = Math.max(last.end, s.end);
        if (last.category === 'chapter') last.category = s.category;
      } else out.push({ ...s, allowed: false });
    }
    return out;
  }

  async function load() {
    const id = isWatch() ? currentId() : '';
    if (id === videoId) return;
    videoId = id;
    segments = [];
    drawMarkers();
    if (!id || !settings.skipSponsors) { stopTicker(); return; }
    const token = ++loadToken;
    const [sb, ch] = await Promise.all([
      fromSponsorBlock(id).catch(() => []),
      settings.skipChapters ? fromChapters(id) : Promise.resolve([])
    ]);
    if (token !== loadToken) return;          // user moved on to another video
    segments = merge([...sb, ...ch]);
    drawMarkers();
    if (segments.length) startTicker(); else stopTicker();
  }

  // ---------- skipping ----------

  function tick() {
    const v = video();
    const p = player();
    if (!v || !segments.length || v.seeking) return;
    if (p && p.classList.contains('ad-showing')) return;     // never act during YouTube ads
    if (currentId() !== videoId) return;
    const t = v.currentTime;
    for (const s of segments) {
      const end = Math.min(s.end, isFinite(v.duration) ? v.duration : s.end);
      if (!s.allowed && t >= s.start && t < end - 0.3) {
        v.currentTime = end;
        showToast(s, end - t);
        return;
      }
    }
  }

  function startTicker() { if (!ticker) ticker = setInterval(tick, 100); }
  function stopTicker() { if (ticker) { clearInterval(ticker); ticker = 0; } }

  function fmt(sec) {
    sec = Math.max(0, Math.round(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + String(s).padStart(2, '0');
  }

  function showToast(seg, skipped) {
    const p = player();
    if (!p) return;
    let el = p.querySelector('.ysp-toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'ysp-toast';
      p.appendChild(el);
    }
    const text = document.createElement('span');
    text.textContent = `Skipped ${CAT_LABEL[seg.category] || 'segment'} (${fmt(skipped)})`;
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.textContent = 'Undo';
    undo.addEventListener('click', e => {
      e.stopPropagation();
      seg.allowed = true;
      const v = video();
      if (v) v.currentTime = seg.start;
      el.classList.remove('ysp-show');
    });
    el.replaceChildren(text, undo);
    el.classList.add('ysp-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('ysp-show'), 6000);
  }

  // ---------- markers on the progress bar ----------

  function drawMarkers() {
    const bar = document.querySelector('#movie_player .ytp-progress-bar');
    let box = document.querySelector('#movie_player .ysp-markers');
    const v = video();
    const dur = v && isFinite(v.duration) ? v.duration : 0;
    if (!bar || !dur || !segments.length || !settings.skipSponsors) {
      if (box) box.replaceChildren();
      return;
    }
    if (!box || box.parentElement !== bar) {
      if (box) box.remove();
      box = document.createElement('div');
      box.className = 'ysp-markers';
      bar.appendChild(box);
    }
    box.replaceChildren(...segments.map(s => {
      const d = document.createElement('div');
      d.className = 'ysp-marker ysp-cat-' + s.category;
      d.style.left = (100 * s.start / dur) + '%';
      d.style.width = (100 * (Math.min(s.end, dur) - s.start) / dur) + '%';
      d.title = 'Will be skipped: ' + (CAT_LABEL[s.category] || s.category);
      return d;
    }));
  }

  // ---------- wiring ----------

  async function init() {
    settings = await Y.load();
    Y.onChange(async () => {
      const before = JSON.stringify([settings.skipSponsors, settings.skipCategories, settings.skipChapters]);
      settings = await Y.load();
      if (before !== JSON.stringify([settings.skipSponsors, settings.skipCategories, settings.skipChapters])) {
        videoId = '';                      // reload with the new settings
        load();
      }
    });
    document.addEventListener('yt-navigate-finish', () => load());
    // Redraw markers when the video's length becomes known.
    document.addEventListener('loadedmetadata', e => { if (e.target && e.target.tagName === 'VIDEO') drawMarkers(); }, true);
    load();
  }

  window.__yspSkip = { chaptersFromDescription, merge, CHAPTER_RE };
  init();
})();
