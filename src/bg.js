// Background worker: fetches sponsor segments from the SponsorBlock API.
// (Done here instead of in the page so cross-site requests work the same in Chrome and Firefox.)
const bgApi = globalThis.browser ?? globalThis.chrome;

const SB_URL = 'https://sponsor.ajay.app/api/skipSegments/';
const ALLOWED = new Set(['sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'preview', 'music_offtopic', 'filler']);

bgApi.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'ysp-segments') return false;
  const prefix = String(msg.prefix || '');
  const cats = (msg.categories || []).filter(c => ALLOWED.has(c));
  if (!/^[0-9a-f]{4}$/.test(prefix) || !cats.length) { sendResponse({ ok: false }); return false; }
  const url = SB_URL + prefix + '?categories=' + encodeURIComponent(JSON.stringify(cats)) +
              '&actionTypes=' + encodeURIComponent(JSON.stringify(['skip']));
  fetch(url)
    .then(r => (r.status === 404 ? [] : r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
    .then(data => sendResponse({ ok: true, data }))
    .catch(() => sendResponse({ ok: false }));
  return true; // keep the channel open for the async response
});
