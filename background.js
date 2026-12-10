// Segue — right-click a link, send it to another window.
//
// Why an extension at all: Edge's own "Name window" is not readable from any
// API. chrome.windows exposes a window's id, geometry and tabs, but neither a
// title nor that name; DevTools does not expose it either. It exists only in
// the OS window title. So a script outside the browser can FIND a named window
// but cannot add a row to Edge's context menu, and an extension can add the row
// but cannot see Edge's names. This side of the line is the one worth taking:
// the menu is the whole point, and names are something we can keep ourselves.
//
// Windows are listed by a name you give them (the toolbar button) and fall back
// to the title of their active tab, which is usually enough on its own.

const NAMES_KEY = 'names';

// activateTab and focusWindow are separate because they are separate things:
// a tab can be the active one INSIDE a window that is still behind everything
// else. Selecting the tab without raising the window is the useful middle
// setting - the link is waiting, already open, when you switch over.
const DEFAULTS = {
  activateTab: false,   // make the new tab the active one in its window
  focusWindow: false,   // raise that window to the front
  showDetails: false,   // append window id and size to each menu row
  quickTarget: '',      // window name that Alt-click sends links to
  mirrorTitle: false,   // put the name into the tab title, and so the window title
  urlMode: 'off',       // also show the address there: "off" | "host" | "full"
  markPopup: false,     // add "(Popup)" to the title of tabs in popup windows
  catchExternal: false, // move links opened from other programs to quickTarget
  sameSite: false,      // ...or to a window that already has a tab on that site
  ownWindows: ''        // one per line, "[Name =] address": a window of their own
};

// Options persist across restarts (sync), names do not (session).
//
// That split is deliberate and is what makes Alt-click survive a restart: the
// option holds a NAME, and the name is resolved to a window id at click time,
// creating the window if nothing carries that name yet. Window ids are
// meaningless between sessions, so anything keyed by one has to expire with it.
async function getOptions() {
  try {
    return Object.assign({}, DEFAULTS, await chrome.storage.sync.get(DEFAULTS));
  } catch {
    return Object.assign({}, DEFAULTS);
  }
}

async function loadNames() {
  try {
    const got = await chrome.storage.session.get(NAMES_KEY);
    return got[NAMES_KEY] || {};
  } catch {
    return {};
  }
}

async function setName(windowId, name) {
  const names = await loadNames();
  if (name) names[String(windowId)] = name;
  else delete names[String(windowId)];
  await chrome.storage.session.set({ [NAMES_KEY]: names });
}

// A closed window's name is DELETED by key. The extension this borrows from
// used Array.splice on an array indexed by window id, which shifts every later
// entry down one - so closing a window silently renamed the others.
chrome.windows.onRemoved.addListener(async (windowId) => {
  const names = await loadNames();
  if (names[String(windowId)] !== undefined) {
    delete names[String(windowId)];
    await chrome.storage.session.set({ [NAMES_KEY]: names });
  }
  scheduleRebuild();
});

function label(win, names, showDetails) {
  const named = names[String(win.id)];
  let text = named;
  if (!text) {
    const active = (win.tabs || []).find(t => t.active) || (win.tabs || [])[0];
    text = (active && (active.title || active.url)) || 'Untitled window';
  }
  if (text.length > 60) text = text.slice(0, 59) + '…';
  return showDetails ? `${text}  ·  #${win.id} (${win.width}×${win.height})` : text;
}

let rebuildTimer = null;
function scheduleRebuild() {
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(rebuild, 250);   // tab titles settle as pages load
}

// One rebuild at a time. onInstalled, onStartup and the call at the bottom of
// this file all fire as the worker starts; two rebuilds interleaved each
// cleared the menu and then both created the same ids, which logged a
// "Cannot create item with duplicate id" for every row.
let rebuildChain = Promise.resolve();
function rebuild() {
  rebuildChain = rebuildChain.then(rebuildNow, rebuildNow);
  return rebuildChain;
}

function menuItem(props) {
  chrome.contextMenus.create(props, () => {
    if (chrome.runtime.lastError)
      console.warn('[Segue] menu item', props.id, chrome.runtime.lastError.message);
  });
}

async function rebuildNow() {
  await chrome.contextMenus.removeAll();
  const [names, options] = await Promise.all([loadNames(), getOptions()]);
  let wins = [];
  try {
    wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
  } catch {
    wins = [];
  }

  // Sorted by id so the order does not shuffle as windows gain focus, which
  // would move a row out from under the pointer between two uses.
  wins.sort((a, b) => a.id - b.id);

  // Two parents rather than a modifier on the click: chrome.contextMenus does
  // NOT report which keys were held, so the only way to offer a choice at the
  // moment of clicking is to offer two rows.
  const groups = [
    { id: 'send', title: 'Send link to window', ctx: ['link'] },
    { id: 'switch', title: 'Send link to window and switch to it', ctx: ['link'] },
    // On the page, not on a link: this one moves the tab you are looking at.
    // Naming the windows is the point - Edge's own "Move tab to" offers them
    // as bare numbers.
    { id: 'move', title: 'Move this tab to window', ctx: ['page'] }
  ];

  for (const g of groups) {
    menuItem({ id: g.id, title: g.title, contexts: g.ctx });
    for (const w of wins) {
      menuItem({
        id: `${g.id}:${w.id}`,
        parentId: g.id,
        title: label(w, names, options.showDetails),
        contexts: g.ctx
      });
    }
    if (wins.length) {
      menuItem({
        id: g.id + ':sep', parentId: g.id, type: 'separator', contexts: g.ctx
      });
    }
    menuItem({
      id: g.id + ':new', parentId: g.id, title: 'New window', contexts: g.ctx
    });
  }
}

// Move a tab to another window and follow it. Unlike a link sent elsewhere,
// which is meant to wait for you, moving the tab you are reading means going
// with it - so this always activates and focuses.
async function moveTabTo(tab, windowId) {
  if (!tab || tab.windowId === windowId) return;
  await chrome.tabs.move(tab.id, { windowId, index: -1 });
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(windowId, { focused: true });
}

async function currentTab() {
  const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return t;
}

// Next/previous in window-id order, wrapping. Id order is stable, unlike
// z-order or focus order, so the same key twice takes you two windows along
// rather than bouncing between the same pair.
async function moveTabStep(delta) {
  const tab = await currentTab();
  if (!tab) return;
  let wins = [];
  try {
    wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
  } catch {
    return;
  }
  if (wins.length < 2) return;
  wins.sort((a, b) => a.id - b.id);
  const at = wins.findIndex(w => w.id === tab.windowId);
  if (at < 0) return;
  const next = wins[(at + delta + wins.length) % wins.length];
  await moveTabTo(tab, next.id);
}

chrome.commands.onCommand.addListener((cmd) => {
  if (cmd === 'move-tab-next') moveTabStep(1);
  else if (cmd === 'move-tab-prev') moveTabStep(-1);
});

// override wins over the saved defaults; undefined falls back to them.
async function openIn(windowId, url, override) {
  const o = await getOptions();
  const activate = override && override.activate !== undefined
    ? override.activate : o.activateTab;
  const focus = override && override.focus !== undefined
    ? override.focus : o.focusWindow;

  // Selecting a tab in ANOTHER window raises that window, whatever
  // tabs.create's documentation says about active not affecting focus. That
  // makes "select the tab but leave the window where it is" impossible to ask
  // for directly, so it is done by putting the focus back afterwards.
  //
  // Only for the combination that actually needs it: with activate off nothing
  // is raised, and with focus on the raise is the point.
  let restore = null;
  if (activate && !focus) {
    try {
      const cur = await chrome.windows.getLastFocused();
      if (cur && cur.id !== windowId) restore = cur.id;
    } catch { /* no focused window to return to */ }
  }

  await chrome.tabs.create({ windowId, url, active: activate });

  if (focus) {
    try { await chrome.windows.update(windowId, { focused: true }); } catch { /* gone */ }
  } else if (restore !== null) {
    try { await chrome.windows.update(restore, { focused: true }); } catch { /* gone */ }
  }
}

// Resolve a NAME to a window, creating one if nothing carries it. This is what
// lets Alt-click keep working after a restart, when every id has changed.
async function openInNamed(name, url, override) {
  const names = await loadNames();
  const hit = Object.keys(names).find(id => names[id] === name);
  console.log('[Segue] target', JSON.stringify(name), '->',
    hit ? 'window ' + hit : 'no window has this name; creating one',
    '| known names:', JSON.stringify(names));
  if (hit) {
    try {
      await openIn(Number(hit), url, override);
      return;
    } catch { /* the window closed; fall through and make a new one */ }
  }
  const win = await chrome.windows.create({ url });
  await setName(win.id, name);
  scheduleRebuild();
}

// A link clicked in Word, Outlook, a PDF - anything outside the browser -
// reaches Edge as "msedge.exe <url>", and Chromium drops it in the window that
// happened to be focused last. That is the whole of "it opens in the wrong
// window": nothing chose that window, it was simply the most recent one.
//
// Such a tab cannot be identified with certainty, so it is identified by what
// it looks like at the moment of creation:
//
//   - no openerTabId  - a link clicked inside Edge has one
//   - active          - "open in new tab" from a bookmark or a menu opens in
//                       the background, so this excludes those
//   - a real http(s) url already  - Ctrl+T then typing starts at the new tab
//                       page and navigates afterwards, so it is excluded too
//
// Together those are specific enough to be worth having, and the option is off
// until asked for. Wrongly caught: a bookmark opened straight into the
// foreground by some other route.
//
// Two ways to pick the window, tried in this order:
//   - sameSite: a window that already has a tab on the same host. A script
//     that opens one record after another in the same web app (LIMS assistant
//     opening a sample in Scout) then keeps them together, wherever focus was.
//   - catchExternal: the window named as the Alt-click target.
chrome.tabs.onCreated.addListener(async (tab) => {
  const o = await getOptions();
  const byName = o.catchExternal && o.quickTarget;
  if (!o.sameSite && !byName) return;
  if (tab.openerTabId !== undefined || !tab.active) return;
  const url = tab.pendingUrl || tab.url || '';
  if (!/^https?:/i.test(url)) return;
  // an address with a window of its own goes there instead (see below)
  if (ownEntryFor(o, url)) return;

  let targetId = o.sameSite ? await windowWithSite(tab, url) : null;
  if (targetId === null && byName) {
    const names = await loadNames();
    const target = Object.keys(names).find(id => names[id] === o.quickTarget);
    if (target) targetId = Number(target);
  }
  if (targetId === null) return;             // nowhere better to put it
  if (tab.windowId === targetId) return;     // already where it belongs

  try {
    await chrome.tabs.move(tab.id, { windowId: targetId, index: -1 });
    // A link opened from another program is meant to be READ, so this one path
    // always shows it - unlike the menu, where leaving it waiting is the point.
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(targetId, { focused: true });
  } catch (err) {
    console.warn('[Segue] could not move external tab:', err);
  }
});

// The window that already holds a tab on url's host, or null. The tab's own
// window wins if it qualifies, so a link already beside its site stays put;
// otherwise the window of the most recently used such tab.
async function windowWithSite(tab, url) {
  let host;
  try { host = new URL(url).host.toLowerCase(); } catch { return null; }
  let tabs = [];
  try { tabs = await chrome.tabs.query({ windowType: 'normal' }); } catch { return null; }

  let best = null;
  for (const t of tabs) {
    if (t.id === tab.id) continue;
    let h;
    try { h = new URL(t.pendingUrl || t.url || '').host.toLowerCase(); } catch { continue; }
    if (h !== host) continue;
    if (t.windowId === tab.windowId) return tab.windowId;
    if (!best || (t.lastAccessed || 0) > (best.lastAccessed || 0)) best = t;
  }
  console.log('[Segue] same site', host, '->',
    best ? 'window ' + best.windowId : 'no other window has it');
  return best ? best.windowId : null;
}

// ── Addresses with a window of their own ─────────────────────────────────────
// Some web apps open one record after another (Scout, from LIMS assistant or
// from a link in another intranet page). Left alone, each record lands as a tab
// in whatever window it was opened from, mixed in with unrelated tabs, and that
// window's title is whichever tab happens to be active - so nothing outside the
// browser (a window manager, a rule that mirrors a window to another PC) can
// tell it apart or move it as a unit.
//
// Listed addresses therefore get a window of their own: a tab whose address
// starts with one is split off from the window it opened in and gathered with
// the others of the same entry. The window is created the first time and found
// again afterwards; a window holding only such tabs is adopted after a restart.
// An entry may carry a name ("Scout = mtcmdpgm01.lund.skane.se/onkogenetik/"),
// given to the window like one set from the toolbar, so that with "Show the
// window name in the title bar" the window title ends in [Scout].
//
// Unlike "keep with their site" this applies to every tab, whatever opened it,
// and also when a tab navigates to such an address.
const OWN_KEY = 'ownWindows';

// One entry per line:
//
//   [Name =] [separate:] pattern
//
// pattern, matched against the address without its scheme:
//   mtcmdpgm01.lund.skane.se/onkogenetik/   starts with this (as before)
//   *.skane.se                              this domain and every subdomain,
//                                           any path
//   intra.*/scout/*/sample                  * stands for anything
//   re:^scout/(case|sample)/                a regular expression
//
// "separate:" gives every matching tab a window of its own instead of
// gathering them in one shared window. Either way a name is given to the
// window(s), so several windows can carry the same name and several entries
// can each have theirs.
function parseOwnWindows(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    // "=" inside an address (a query) or a regex is not a name: names come
    // first and contain no "/", "." or ":"
    let name = '', spec = line;
    if (eq > 0 && !/[/.:]/.test(line.slice(0, eq))) {
      name = line.slice(0, eq).trim();
      spec = line.slice(eq + 1).trim();
    }
    let separate = false;
    const sep = /^separate:\s*/i.exec(spec);
    if (sep) { separate = true; spec = spec.slice(sep[0].length); }
    const m = makeMatcher(spec);
    if (m) out.push({ key: (separate ? 'separate:' : '') + m.key, name, separate,
                      test: m.test, weight: m.weight });
  }
  return out;
}

function globToRegex(glob) {
  let src = '^';
  let rest = glob;
  // a leading "*." is "this domain or any subdomain of it", not "anything"
  if (rest.startsWith('*.')) { src += '(?:[^/?#]*\\.)?'; rest = rest.slice(2); }
  src += rest.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  // a bare host ends at the host: *.skane.se must not match skane.se.example.com
  if (!/[/?#]/.test(rest)) src += '(?=[/:?#]|$)';
  return new RegExp(src);
}

function makeMatcher(spec) {
  spec = spec.trim();
  if (!spec) return null;
  if (/^re:/i.test(spec)) {
    const src = spec.slice(3).trim();
    try {
      const re = new RegExp(src, 'i');
      return { key: 're:' + src, test: u => re.test(u), weight: src.length };
    } catch (err) {
      console.warn('[Segue] bad regular expression in "A window of their own":', src, err);
      return null;
    }
  }
  const addr = spec.replace(/^https?:\/\//i, '').toLowerCase();
  if (!addr) return null;
  if (addr.includes('*')) {
    const re = globToRegex(addr);
    // wildcards are less specific than the same length of plain text
    return { key: addr, test: u => re.test(u), weight: addr.replace(/\*/g, '').length };
  }
  return { key: addr, test: u => prefixMatch(addr, u), weight: addr.length };
}

// "Starts with", forgiving in the two ways intranet addresses differ from what
// gets copied out of the address bar:
//   - the same server by its short name: a rule on mtlucmds1.lund.skane.se
//     also matches http://mtlucmds1/... (and the reverse)
//   - a path written with a closing "/" also matches without it, so
//     .../coyote3/ matches .../coyote3 and .../coyote3?sample=1
function prefixMatch(addr, u) {
  if (u.startsWith(addr)) return true;
  const split = x => { const i = x.search(/[/?#]/); return i < 0 ? [x, ''] : [x.slice(0, i), x.slice(i)]; };
  const [aHost, aRest] = split(addr);
  const [uHost, uRest] = split(u);
  const short = h => h.replace(/^([^.:]+)\.[^:]*/, '$1');   // drop the domain, keep a port
  if (aHost !== uHost && short(aHost) !== short(uHost)) return false;
  if (aHost !== uHost && aHost.includes('.') && uHost.includes('.')) return false;
  if (uRest.startsWith(aRest)) return true;
  if (aRest.endsWith('/')) {
    const stem = aRest.slice(0, -1);
    return uRest.startsWith(stem) && /^(?:$|[/?#])/.test(uRest.slice(stem.length));
  }
  return false;
}

function bareUrl(url) {
  return String(url || '').replace(/^https?:\/\//i, '').toLowerCase();
}

// The entry a url belongs to, or null. The most specific (longest) pattern
// wins, so a specific entry can sit beside a broad one; on a tie the earlier
// line.
function ownEntryFor(o, url) {
  if (!/^https?:/i.test(url || '')) return null;
  const u = bareUrl(url);
  let best = null;
  for (const e of parseOwnWindows(o.ownWindows))
    if (e.test(u) && (!best || e.weight > best.weight)) best = e;
  return best;
}

async function loadOwn() {
  try { return (await chrome.storage.session.get(OWN_KEY))[OWN_KEY] || {}; }
  catch { return {}; }
}

async function saveOwn(map) {
  try { await chrome.storage.session.set({ [OWN_KEY]: map }); } catch { /* ignore */ }
}

// The window kept for an entry: the remembered one if it is still a normal
// window, else a normal window whose tabs all belong to the entry (adopted -
// ids do not survive a restart, the window does).
async function ownWindowOf(entry, o, exceptTabId) {
  const map = await loadOwn();
  const id = map[entry.key];
  if (id !== undefined) {
    try {
      const w = await chrome.windows.get(id);
      if (w.type === 'normal') return id;
    } catch { /* closed */ }
  }
  let wins = [];
  try { wins = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }); }
  catch { return null; }
  for (const w of wins) {
    const tabs = (w.tabs || []).filter(t => t.id !== exceptTabId);
    if (tabs.length && tabs.every(t => {
      const e = ownEntryFor(o, t.pendingUrl || t.url);
      return e && e.key === entry.key;
    })) {
      map[entry.key] = w.id;
      await saveOwn(map);
      return w.id;
    }
  }
  return null;
}

// Windows named by an entry here, windowId -> name. Their name reaches the
// title bar even with "Show the window name in the title bar" off: being
// findable from outside (DalSegno) is the point of naming them.
const OWN_TAGGED_KEY = 'ownTagged';

async function loadTagged() {
  try { return (await chrome.storage.session.get(OWN_TAGGED_KEY))[OWN_TAGGED_KEY] || {}; }
  catch { return {}; }
}

async function tagOwnWindow(entry, windowId) {
  if (!entry.name) return;
  const [names, tagged] = await Promise.all([loadNames(), loadTagged()]);
  const id = String(windowId);
  // a name you gave the window yourself stays; one an entry gave it follows
  // the entry (a separate window navigating to another entry's address)
  if (names[id] && names[id] !== tagged[id]) return;
  if (names[id] === entry.name && tagged[id] === entry.name) return;
  tagged[id] = entry.name;
  await chrome.storage.session.set({ [OWN_TAGGED_KEY]: tagged });
  await setName(windowId, entry.name);
}

async function claimOwnWindow(entry, windowId) {
  if (!entry.separate) {
    const map = await loadOwn();
    if (map[entry.key] !== windowId) {
      map[entry.key] = windowId;
      await saveOwn(map);
    }
  }
  await tagOwnWindow(entry, windowId);
}

const ownBusy = new Set();   // tabs being moved: their own events must not recurse

async function gatherOwn(tab, url) {
  if (!tab || tab.id === undefined || ownBusy.has(tab.id)) return;
  const o = await getOptions();
  const entry = ownEntryFor(o, url);
  if (!entry) return;
  let here;
  try { here = await chrome.windows.get(tab.windowId, { populate: true }); }
  catch { return; }
  // popups (sign-in dialogs, an app's own small windows) stay as they are
  if (here.type !== 'normal') return;

  ownBusy.add(tab.id);
  try {
    const follow = !!tab.active;
    const alone = (here.tabs || []).length === 1;

    if (entry.separate) {
      // every tab its own window: one alone in its window is there already
      if (alone) { await claimOwnWindow(entry, here.id); return; }
      const win = await chrome.windows.create({ tabId: tab.id, focused: follow });
      await claimOwnWindow(entry, win.id);
      console.log('[Segue] separate window for', entry.key, '-> new window', win.id);
      return;
    }

    const target = await ownWindowOf(entry, o, tab.id);
    if (target === tab.windowId) {
      // adopted after a restart, say: make sure it carries its name again
      await claimOwnWindow(entry, here.id);
      return;
    }
    // a window of its own already: this one, if nothing else is in it
    if (target === null && alone) {
      await claimOwnWindow(entry, here.id);
      return;
    }
    if (target === null) {
      const win = await chrome.windows.create({ tabId: tab.id, focused: follow });
      await claimOwnWindow(entry, win.id);
      console.log('[Segue] own window for', entry.key, '-> new window', win.id);
      return;
    }
    await chrome.tabs.move(tab.id, { windowId: target, index: -1 });
    if (follow) {
      await chrome.tabs.update(tab.id, { active: true });
      await chrome.windows.update(target, { focused: true });
    }
    console.log('[Segue] own window for', entry.key, '-> window', target);
  } catch (err) {
    console.warn('[Segue] could not gather tab into its own window:', err);
  } finally {
    ownBusy.delete(tab.id);
  }
}

// One at a time: two records opened together must not each create a window.
let ownQueue = Promise.resolve();
function queueGather(tabId, url) {
  ownQueue = ownQueue.then(async () => {
    let tab;
    try { tab = await chrome.tabs.get(tabId); } catch { return; }   // closed meanwhile
    await gatherOwn(tab, url);
  }).catch(() => {});
}

chrome.tabs.onCreated.addListener((tab) => {
  const url = tab.pendingUrl || tab.url || '';
  if (url) queueGather(tab.id, url);
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change.url) queueGather(id, change.url);
});
chrome.windows.onRemoved.addListener(async (windowId) => {
  const map = await loadOwn();
  let changed = false;
  for (const k of Object.keys(map))
    if (map[k] === windowId) { delete map[k]; changed = true; }
  if (changed) await saveOwn(map);
  const tagged = await loadTagged();
  if (tagged[String(windowId)] !== undefined) {
    delete tagged[String(windowId)];
    await chrome.storage.session.set({ [OWN_TAGGED_KEY]: tagged });
  }
});

// After a restart window ids and names are gone, and restored tabs may not
// all pass through onCreated while the service worker wakes. Walk them once,
// so windows of their own are found and named again.
async function sweepOwn() {
  const o = await getOptions();
  if (!parseOwnWindows(o.ownWindows).length) return;
  let tabs = [];
  try { tabs = await chrome.tabs.query({ windowType: 'normal' }); } catch { return; }
  for (const t of tabs) queueGather(t.id, t.pendingUrl || t.url || '');
}
chrome.runtime.onStartup.addListener(sweepOwn);
// a rule just added or changed applies to the tabs already open, not only to
// the next one: otherwise nothing seems to happen until a tab navigates
chrome.storage.sync.onChanged.addListener((changes) => {
  if (changes.ownWindows) {
    console.log('[Segue] rules for windows of their own changed; sorting open tabs');
    sweepOwn();
  }
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const id = String(info.menuItemId);

  if (id.startsWith('move')) {
    if (id === 'move:new') {
      // a window of its own: move, do not copy, so the tab is not duplicated
      if (tab) await chrome.windows.create({ tabId: tab.id, focused: true });
      return;
    }
    const mv = /^move:(\d+)$/.exec(id);
    if (mv && tab) {
      try { await moveTabTo(tab, Number(mv[1])); }
      catch (err) { console.warn('[Segue] could not move tab:', err); }
    }
    return;
  }

  if (!info.linkUrl) return;
  const group = id.startsWith('switch') ? 'switch' : 'send';
  const override = group === 'switch' ? { activate: true, focus: true } : undefined;

  if (id.endsWith(':new')) {
    chrome.windows.create({ url: info.linkUrl, focused: group === 'switch' });
    return;
  }

  const m = /^(?:send|switch):(\d+)$/.exec(id);
  if (!m) return;

  try {
    await openIn(Number(m[1]), info.linkUrl, override);
  } catch {
    // the window closed between building the menu and clicking it
    chrome.windows.create({ url: info.linkUrl });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.action === 'whatIsMyName') {
    (async () => {
      const [names, o] = await Promise.all([loadNames(), getOptions()]);
      const id = sender.tab && sender.tab.windowId;
      let popup = false;
      if (o.markPopup && id) {
        try { popup = (await chrome.windows.get(id)).type === 'popup'; }
        catch { /* window gone already */ }
      }
      const tagged = await loadTagged();
      sendResponse({
        name: id ? titleName(o, names, tagged, id) : '',
        urlMode: o.mirrorTitle ? o.urlMode : 'off',
        popup
      });
    })();
    return true;
  }
  if (!msg || msg.action !== 'quickOpen' || !msg.url) return;
  (async () => {
    const o = await getOptions();
    console.log('[Segue] quickOpen', msg.url, '| quickTarget:',
      JSON.stringify(o.quickTarget));
    // Alt+Shift inverts whatever the defaults say, so both behaviours are one
    // click away without a trip to the options page.
    const override = msg.invert
      ? { activate: !o.activateTab, focus: !o.focusWindow }
      : undefined;
    if (o.quickTarget) await openInNamed(o.quickTarget, msg.url, override);
    else await chrome.windows.create({ url: msg.url });   // no target chosen yet
    sendResponse({ ok: true });
  })();
  return true;   // keep the channel open for the async reply
});

// EVERY tab of each window carries the name, not only the active one.
//
// Tagging just the active tab is enough for the title bar and keeps the tab
// strip clean, and that is how this started - but it made the name depend on a
// message arriving in time for each tab you switch to. Tabs whose content
// script predates an extension reload, tabs Edge had put to sleep, and any tab
// the message simply lost the race with showed no name at all; the name would
// then appear out of nowhere on opening a new tab, whose content script asks
// for it on its own. Tagging every tab means the title is already right before
// the tab is shown, at the cost of the name appearing on each tab in the strip
// - which is why it goes at the END of the title, where a narrow or vertical
// tab list truncates it away and leaves the page title readable.
// The name a window's tab titles end in: every name with the title switch on,
// and without it still the names that "A window of their own" gave.
function titleName(o, names, tagged, windowId) {
  const n = names[String(windowId)] || '';
  if (o.mirrorTitle) return n;
  return n && tagged[String(windowId)] === n ? n : '';
}

async function syncTitles() {
  const [names, o, tagged] = await Promise.all([loadNames(), getOptions(), loadTagged()]);
  // Popups are included so that they can be marked as such. Windows are
  // queried rather than tabs because a tab does not say what kind of window
  // holds it.
  let windows = [];
  try {
    windows = await chrome.windows.getAll({ populate: true,
      windowTypes: ['normal', 'popup'] });
  } catch {
    return;
  }
  for (const w of windows) {
    // The URL is shown independently of whether the window has a name, but
    // both are governed by the same master switch. The popup mark has a
    // switch of its own.
    const name = titleName(o, names, tagged, w.id);
    const urlMode = o.mirrorTitle ? o.urlMode : 'off';
    const popup = !!o.markPopup && w.type === 'popup';
    for (const t of w.tabs || []) {
      try {
        // An empty name clears a suffix left behind, so turning the option
        // off, renaming a window or moving a tab out of one does not strand
        // the old text in the title.
        chrome.tabs.sendMessage(t.id, { action: 'setTag', name, urlMode, popup },
          () => void chrome.runtime.lastError);   // no content script here: fine
      } catch { /* ditto */ }
    }
  }
}

function scheduleSync() {
  scheduleRebuild();
  syncTitles();
}

// The menu is a snapshot, so it is rebuilt whenever what it lists can change.
chrome.runtime.onInstalled.addListener(rebuild);
chrome.runtime.onStartup.addListener(rebuild);
chrome.windows.onCreated.addListener(scheduleSync);
chrome.tabs.onActivated.addListener(scheduleSync);
// a moved tab belongs to a different window now, and to a different name
chrome.tabs.onAttached.addListener(scheduleSync);
chrome.tabs.onDetached.addListener(scheduleSync);
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.title) scheduleRebuild();
  // a finished navigation means a fresh content script with nothing applied yet
  if (change.status === 'complete') syncTitles();
  // and an address that changed without a reload leaves a stale URL in the title
  else if (change.url) syncTitles();
});
chrome.storage.session.onChanged.addListener(scheduleSync);
chrome.storage.sync.onChanged.addListener(scheduleSync);

rebuild();
syncTitles();
