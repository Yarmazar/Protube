(async () => {
  'use strict';
  const Y = globalThis.YSP;
  const $ = id => document.getElementById(id);

  // Popup vs. full-tab options page styling
  if (window.innerWidth < 500 || new URLSearchParams(location.search).has('popup')) {
    document.documentElement.setAttribute('data-popup', '');
  }

  let s = await Y.load();

  function render() {
    $('hideShorts').checked = !!s.hideShorts;
    $('hideAI').checked = !!s.hideAI;
    $('hideJunk').checked = !!s.hideJunk;
    $('filterHome').checked = !!s.filterHome;
    $('filterSidebar').checked = !!s.filterSidebar;
    $('stickyBar').checked = !!s.stickyBar;
    if (document.activeElement !== $('minViews')) $('minViews').value = s.minViews ? s.minViews : '';
    if (document.activeElement !== $('durMin')) $('durMin').value = s.durMin ? s.durMin : '';
    if (document.activeElement !== $('durMax')) $('durMax').value = s.durMax ? s.durMax : '';
    $('skipSponsors').checked = !!s.skipSponsors;
    $('skipChapters').checked = !!s.skipChapters;
    document.querySelectorAll('.skipCat').forEach(c => { c.checked = (s.skipCategories || []).includes(c.value); c.disabled = !s.skipSponsors; });
    $('skipChapters').disabled = !s.skipSponsors;
    $('checkVideoDesc').checked = !!s.checkVideoDesc;
    $('checkVideoDesc').disabled = !s.hideAI;
    $('checkChannelDesc').checked = !!s.checkChannelDesc;
    $('checkChannelDesc').disabled = !s.hideAI;
    $('sort').value = s.sort;
    $('dateFrom').value = s.dateFrom || '';
    $('dateTo').value = s.dateTo || '';
    $('stickyDates').checked = !!s.stickyDates;
    $('chCount').textContent = s.blockedChannels.length ? `(${s.blockedChannels.length})` : '';
    const list = $('chList');
    list.replaceChildren();
    if (!s.blockedChannels.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'No blocked channels yet.';
      list.append(li);
    }
    for (const c of s.blockedChannels) {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = c;
      const del = document.createElement('button');
      del.textContent = '\u00d7';
      del.title = 'Unblock';
      del.addEventListener('click', () => save({ blockedChannels: s.blockedChannels.filter(x => x !== c) }));
      li.append(name, del);
      list.append(li);
    }
    if (document.activeElement !== $('aiKeywords')) $('aiKeywords').value = s.aiKeywords.join('\n');
  }

  async function save(patch) {
    Object.assign(s, patch);
    render();
    await Y.save(patch);
  }

  $('hideShorts').addEventListener('change', e => save({ hideShorts: e.target.checked }));
  $('hideAI').addEventListener('change', e => save({ hideAI: e.target.checked }));
  $('skipSponsors').addEventListener('change', e => save({ skipSponsors: e.target.checked }));
  $('skipChapters').addEventListener('change', e => save({ skipChapters: e.target.checked }));
  document.querySelectorAll('.skipCat').forEach(c => c.addEventListener('change', () =>
    save({ skipCategories: [...document.querySelectorAll('.skipCat:checked')].map(x => x.value) })));
  $('checkVideoDesc').addEventListener('change', e => save({ checkVideoDesc: e.target.checked }));
  $('checkChannelDesc').addEventListener('change', e => save({ checkChannelDesc: e.target.checked }));
  $('clearCache').addEventListener('click', async e => {
    e.preventDefault();
    await Y.api.storage.local.remove(['channelDescCache', 'videoDescCache']);
    e.target.textContent = 'Forgotten \u2713';
  });
  $('sort').addEventListener('change', e => save({ sort: e.target.value }));
  $('hideJunk').addEventListener('change', e => save({ hideJunk: e.target.checked }));
  $('filterHome').addEventListener('change', e => save({ filterHome: e.target.checked }));
  $('filterSidebar').addEventListener('change', e => save({ filterSidebar: e.target.checked }));
  $('stickyBar').addEventListener('change', e => save({ stickyBar: e.target.checked }));
  for (const id of ['durMin', 'durMax', 'minViews']) {
    $(id).addEventListener('change', e => save({ [id]: Math.max(0, parseInt(e.target.value, 10) || 0) }));
  }
  $('stickyDates').addEventListener('change', e => save({ stickyDates: e.target.checked }));
  for (const id of ['dateFrom', 'dateTo']) {
    $(id).addEventListener('change', () => {
      let from = $('dateFrom').value, to = $('dateTo').value;
      if (from && to && from > to) [from, to] = [to, from];
      save({ dateFrom: from, dateTo: to });
    });
  }

  function addChannels() {
    const keys = new Set(s.blockedChannels.map(Y.channelKey));
    const next = [...s.blockedChannels];
    for (const e of Y.splitList($('chInput').value).map(Y.normalizeChannel).filter(Boolean)) {
      const k = Y.channelKey(e);
      if (!keys.has(k)) { keys.add(k); next.push(e); }
    }
    $('chInput').value = '';
    save({ blockedChannels: next });
  }
  $('chAdd').addEventListener('click', addChannels);
  $('chInput').addEventListener('keydown', e => { if (e.key === 'Enter') addChannels(); });

  function flash(msg) {
    $('aiMsg').textContent = msg;
    setTimeout(() => { $('aiMsg').textContent = ''; }, 1800);
  }
  $('aiSave').addEventListener('click', async () => {
    const words = [...new Set($('aiKeywords').value.split('\n').map(w => w.trim()).filter(Boolean))];
    await save({ aiKeywords: words });
    flash('Saved');
  });
  $('aiReset').addEventListener('click', async () => {
    $('aiKeywords').blur();
    await save({ aiKeywords: [...Y.DEFAULT_AI_KEYWORDS] });
    flash('Restored defaults');
  });

  Y.onChange(async () => { s = await Y.load(); render(); });
  Y.enableTooltips(document);
  render();
})();
