const DEFAULTS = {
  activateTab: false, focusWindow: false, showDetails: false, quickTarget: '',
  mirrorTitle: false, catchExternal: false, urlMode: 'off',
  markPopup: false, sameSite: false, ownWindows: ''
};

const el = id => document.getElementById(id);

function flash(text) {
  el('saved').textContent = text;
  setTimeout(() => { el('saved').textContent = ''; }, 1400);
}

(async () => {
  const o = Object.assign({}, DEFAULTS, await chrome.storage.sync.get(DEFAULTS));
  el('activateTab').checked = !!o.activateTab;
  el('focusWindow').checked = !!o.focusWindow;
  el('showDetails').checked = !!o.showDetails;
  el('mirrorTitle').checked = !!o.mirrorTitle;
  el('catchExternal').checked = !!o.catchExternal;
  el('sameSite').checked = !!o.sameSite;
  el('urlMode').value = o.urlMode || 'off';
  el('markPopup').checked = !!o.markPopup;
  el('quickTarget').value = o.quickTarget || '';
  el('ownWindows').value = o.ownWindows || '';

  // Saved as they change: an options page with four fields and a Save button
  // is a button you will forget to press.
  const save = async () => {
    await chrome.storage.sync.set({
      activateTab: el('activateTab').checked,
      focusWindow: el('focusWindow').checked,
      showDetails: el('showDetails').checked,
      mirrorTitle: el('mirrorTitle').checked,
      catchExternal: el('catchExternal').checked,
      sameSite: el('sameSite').checked,
      urlMode: el('urlMode').value,
      markPopup: el('markPopup').checked,
      quickTarget: el('quickTarget').value.trim(),
      ownWindows: el('ownWindows').value.trim()
    });
    flash('Saved');
  };

  for (const id of ['activateTab', 'focusWindow', 'showDetails', 'mirrorTitle',
                    'catchExternal', 'sameSite', 'urlMode', 'markPopup',
                    'quickTarget'])
    el(id).addEventListener('change', save);
  el('quickTarget').addEventListener('blur', save);
  el('ownWindows').addEventListener('change', save);
  el('ownWindows').addEventListener('blur', save);
})();

// Loaded unpacked, the options page is read from the folder each time it
// opens, but the background script is the one Edge loaded last: after a git
// pull the page shows new settings that nothing acts on. Say so.
(async () => {
  try {
    const running = chrome.runtime.getManifest().version;
    const disk = (await (await fetch('manifest.json', { cache: 'no-store' })).json()).version;
    if (disk && disk !== running) {
      el('staleRun').textContent = running;
      el('staleDisk').textContent = disk;
      el('stale').hidden = false;
      el('reloadNow').addEventListener('click', () => chrome.runtime.reload());
    }
  } catch { /* packed or unreadable: nothing to compare */ }
})();
