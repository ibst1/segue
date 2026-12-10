# Segue

Right-click a link in Edge and send it to another browser window.

## Install

Edge will not install this from a folder on its own, and it has to be repeated
on each machine.

1. Open `edge://extensions`
2. Turn on **Developer mode**
3. **Load unpacked**, and point it at this folder (or at the unpacked zip from
   the latest [release](https://github.com/ibst1/segue/releases/latest))
4. Disable *Open in specific window* if it is installed — otherwise two
   near-identical rows appear in the context menu

After reloading the extension, **reload the pages you want to use it on**:
content scripts are injected at page load, so tabs that were already open keep
running the previous version. That alone explains most of "it stopped working".

## Use

**Right-click a link** for two submenus, each listing every open window:

- *Send link to window* — uses the defaults from the options
- *Send link to window and switch to it* — overrides them for that one click

Two submenus rather than a modifier on the click, because `chrome.contextMenus`
does not report which keys were held. A choice at the moment of clicking has to
be a second row.

**Alt-click a link** to send it straight to a chosen window, no menu.
**Alt+Shift-click** inverts the defaults for that click.

**The toolbar button** names the current window and marks it as the Alt-click
target. Windows you have not named are listed by the title of their active tab.

## Options

**Select the new tab in its window** / **Bring the target window to the front**
are separate because they are separate things: a tab can be the active one
inside a window that is still behind everything else.

**Show the window name in the title bar** appends `[Name]` to the title of every
tab in a named window, which is what the title bar and taskbar show. At the end
rather than the front, so a narrow or vertical tab list truncates the name away
and leaves the page title readable. This is the only way a
name set here reaches anything outside the browser — with it on, a script can
find the window by that name:

```ahk
SetTitleMatchMode 2
h := WinExist("[Reading] ahk_class Chrome_WidgetWin_1")
```

Pages where extensions cannot run (`edge://`, the new tab page, PDFs) keep their
own title.

**Mark popup windows with (Popup)** adds `(Popup)` to the title of pages in a
popup window — one without tabs or an address bar — so that it can be told
apart from a normal window in the taskbar. It has a switch of its own and works
without the one above.

**Move this tab to window** appears on right-clicking the page rather than a
link, and lists the same named windows — which is the difference from Edge's own
"Move tab to", where the windows are bare numbers. `Alt+Shift+Right` and
`Alt+Shift+Left` move the tab to the next and previous window, wrapping. The
order follows window ids, not focus order, so two presses take you two windows
along instead of bouncing between the same pair. Unlike a link sent elsewhere,
you follow the tab: it is activated and its window raised.

**Catch links opened from other programs** fixes links from Word or Outlook
landing in the wrong window. They reach Edge as `msedge.exe <url>` and Chromium
drops them in whichever window was focused last — nothing chooses it. The tab is
moved to the target window afterwards and brought to the front.

Such a tab cannot be identified with certainty, so it is identified by shape: no
`openerTabId`, already active, and already carrying a real http(s) address. A
bookmark opened straight into the foreground looks the same and would be moved
too.

**Keep links from other programs with their site** moves the same kind of tab
to a window that already has a tab on the same host instead. A script that opens
one record after another in a web app (`Run "http://scout/.../{SID}"` from
LIMS assistant) then lands each one beside the others, whichever window had
focus. If the tab's own window already has the site it stays; among several
windows the one with the most recently used matching tab wins. With no match,
*Catch links opened from other programs* applies if it is on.

**A window of their own** takes a list of rules, one per line, optionally
named: `Scout = mtcmdpgm01.lund.skane.se/onkogenetik/`. A tab whose address
matches is split off from the window it opened in — whatever opened it (another
program, a link inside the browser, a script), and also when a tab navigates
there. Popups are left alone.

The pattern is matched against the address without its scheme:

| Pattern | Matches |
| --- | --- |
| `mtcmdpgm01.lund.skane.se/onkogenetik/` | addresses that start with this; also the server's short name (`mtcmdpgm01/onkogenetik/`) and the path without its closing `/` |
| `*.skane.se` | that domain and every subdomain, any path (not `skane.se.example.com`) |
| `intra.*/scout/*/sample` | `*` stands for anything |
| `re:^scout/(case\|sample)/` | a regular expression (case-insensitive) |

When several rules match, the most specific (longest, wildcards not counted)
wins, so a specific rule can sit beside a broad one.

Two modes:

- **Shared** (default): the tabs of a rule are gathered in one window. The
  window is created the first time and found again afterwards; after a restart
  a window holding only such tabs is adopted.
- **Separate**, `Name = separate: pattern`: every matching tab gets a new
  window of its own. A tab already alone in its window stays.

With a name the window is named like one from the toolbar, and its title ends
in `[Scout]` even with *Show the window name in the title bar* off. That is
what lets a window manager (DalSegno) find the window and move or mirror it as
a unit: mixed in with other tabs, its title is whatever tab happens to be
active. Any number of rules can have names, and in separate mode several
windows carry the same name, so one DalSegno rule on `[Name]` catches them
all. A name you gave a window yourself from the toolbar is not overwritten. A
matching rule takes precedence over *Keep links from other programs with their
site*.

## What it cannot do

Edge's own **Name window** is invisible to it. `chrome.windows` gives a window's
id, geometry and tabs, but neither a title nor that name; DevTools does not
expose it either. The name exists only in the OS window title — which is why the
extension keeps names of its own, and why *Show the window name in the title
bar* exists to push them back out.

The **precise** fix for external links would be to intercept before Edge sees
the URL: register a script as the https handler, have it activate the named
window (findable thanks to the title option), then hand the URL to Edge, which
adds the tab to the focused window. That is exact, because it knows the link
came from outside. It costs making a program of your own the default browser,
which on Windows 11 needs a ProgId, capabilities and a `RegisteredApplications`
entry before it even appears in Default apps. Choosy and BrowserSelector already
do this if the heuristic above proves too blunt.

## How names and settings are stored

Settings live in `chrome.storage.sync` and persist. Window names live in
`chrome.storage.session` and do not.

That split is what makes Alt-click survive a restart: the setting holds a
**name**, resolved to a window id at click time, and a window is created and
given the name if nothing carries it. Window ids mean nothing between sessions,
so anything keyed by one has to expire with the session.

After restarting Edge, no window has a name until you give one. The popup says
so — *no window has this name yet* — rather than leaving Alt-click to open a
stray window without explanation.

## Notes

`tabs.create` documents that `active` does not affect window focus. It does:
selecting a tab in another window raises that window. "Select the tab but leave
the window where it is" is therefore done by restoring focus afterwards, which
can flash briefly.

Failures are logged. The service worker's console (`edge://extensions` → Segue →
**Service worker**) shows which window a name resolved to; a page's own console
shows only whether an Alt-click failed to reach the service worker.

## Publishing

The extension is published on the Chrome Web Store, which is the only way to
install it without *Load unpacked* on every machine. Edge installs from there
too, once *Allow extensions from other stores* is on.

- `build.ps1` writes the store package to `dist\segue-<version>.zip` (the
  version is read from `manifest.json`; nothing but the extension files goes
  in).
- Pushing a tag `v<version>` matching `manifest.json` (e.g. `v1.4.0`) builds
  the same zip on GitHub Actions and attaches it to a release; that zip is
  the one to upload to the store.
- `tools\Make-Icons.ps1` regenerates `icons\`, `store\logo-300.png` and the
  Chrome promo tile `store\promo-440x280.png`.
- `docs\store-listing.md` holds the listing texts, the permission
  justifications for the reviewers and the submission checklists;
  `PRIVACY.md` is the privacy statement the listing links to.
