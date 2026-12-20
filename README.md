# Clipboard History & Emoji (GNOME Shell 50 and 51)

A Windows 11 style clipboard history and emoji panel for GNOME.

| Shortcut | Opens |
| --- | --- |
| **Super+V** | Clipboard history |
| **Super+.** / **Super+;** | Emoji panel |

GNOME binds Super+V to the notification list. While this extension is on it
borrows that key and gives it back when the extension is turned off (setting:
*Take over Super+V*).

## Features

Clipboard history (Windows 11 parity)
- Text, images (thumbnail) and copied files (icon or image thumbnail, name,
  size, folder; multi-file selections show the count and the first names)
- 25 items by default; pinned items are never removed and don't count
- `…` (See more) on each item: **Delete**, **Pin / Unpin**
- **Clear all** keeps pinned items; *Clear clipboard data* in preferences
- Choosing an item pastes it into the app you were in (Shift+Ctrl+V in terminals)
- Pasting moves the item to the top; copying something already in the list moves it up
- Unpinned items are cleared on reboot, like Windows (optional: keep them)
- Items larger than 4 MB are skipped (configurable)
- "Clipboard history is off — Turn on" and empty states
- Content that password managers mark secret (KeePassXC, etc.) is never saved

Emoji panel
- Tabs: Most recently used, Emoji, GIF, Kaomoji, Symbols, Clipboard
- Emoji in the six Windows categories, global skin tone picker
- Kaomoji (18 categories) and symbols (punctuation, currency, Latin, geometric, math, supplemental, language)
- Search by name and keyword; typing anywhere in the panel searches
- Inserts through the input method so your clipboard is untouched; the panel stays open for several picks

GIF (optional, off by default)
- Windows uses Tenor, whose public API closed on 2026-06-30. This extension uses
  **KLIPY** (Tenor-compatible API, the default) or **GIPHY**. Both need your own free
  API key: KLIPY at <https://partner.klipy.com/> (100 requests an hour in testing mode),
  GIPHY at <https://developers.giphy.com/dashboard/>
- Turn it on in Preferences → GIF, choose the service and paste the key
- Trending GIFs when the search box is empty, search as you type, endless scrolling
- Still previews in two columns; the GIF under the pointer or keyboard focus plays
- Choosing a GIF pastes its link (chat apps such as Discord, Slack and Telegram show
  it as a GIF) or, if you prefer, the GIF image itself
- Content filter (off, low, medium, strict)
- Only this tab uses the network: it sends your search words, language and IP address
  to the chosen service. Downloaded previews are kept in
  `~/.cache/clipboard-emoji@johanan.in/gifs/` and deleted when the extension is turned off

Panel
- Opens next to the text cursor (caret) when the app reports it, otherwise next to the mouse pointer
- Arrow keys / Tab to move, Enter to choose, Delete to remove an item, Escape or click outside to close
- Light and dark styles follow the GNOME style

## Not included

- **Built-in GIF key**: you bring your own KLIPY or GIPHY key; none is shipped.
- **Cloud sync across devices** and **suggested actions**: no GNOME equivalent.
- **Keep formatting (HTML/RTF)**: GNOME Shell can only offer one format per clipboard
  item from an extension, so text is pasted as plain text and files as `text/uri-list`.

## Files

```
extension/          the extension (installed as clipboard-emoji@johanan.in)
  extension.js      keybindings, paste/insert glue, top bar icon
  prefs.js          preferences (Adwaita)
  lib/store.js      history, persistence, reboot detection
  lib/monitor.js    watches the clipboard
  lib/inserter.js   Ctrl+V and input-method typing
  lib/panel.js      popup, tabs, search, keyboard, placement
  lib/pages.js      clipboard list, emoji/kaomoji/symbol grids, recents
  lib/gif.js        KLIPY / GIPHY client, download cache
  lib/gifPage.js    GIF tab: masonry grid, animation on hover, paging
  data/             generated emoji/symbol tables, kaomoji list
tools/              data and stylesheet generators
tests/              headless GNOME Shell test runner and driver
```

History is stored in `~/.local/share/clipboard-emoji@johanan.in/` (mode 0600/0700).

## Preflight (the gate before merge, release and upload)

The test kit from [gnome-extension-skill](https://github.com/johanan-23/gnome-extension-skill)
runs every check in one command. CI runs the same script once per GNOME version in
`shell-version` (50 on Fedora 44, 51 on Fedora 45).

```bash
npm install
pip install shexli==0.2.1
bash tools/preflight.sh            # ESLint, ShellCheck, schema, zip, EGO rules + shexli, CI matrix, UI tests
bash tools/preflight.sh --no-ui    # without GNOME Shell installed
```

- `tools/pack.sh` builds `dist/clipboard-emoji@johanan.in.shell-extension.zip`, the
  file to upload. The UI suite installs that zip, not the working tree.
- `npm run test:ui` runs `tests/ui/*.test.js` in a throwaway headless GNOME Shell with
  real keyboard and mouse input: lifecycle (clean disable, ten fast cycles, lock screen),
  preferences (a row for every setting), and the panel (Super+V, Super+., Escape,
  the top-bar icon, giving Super+V back). Screenshots land in `tests/ui/output/`.
- `tools/headless-shell.sh start|shot|click|key|log|stop` drives that shell by hand.
- `tools/mutation-check.py` plants the bugs in `tests/mutants.json` and checks that a
  test catches each one (slow: one shell per bug).

Upload, once preflight passes (asks for the password at the prompt):

```bash
gnome-extensions upload --user johanan --accept-tos dist/clipboard-emoji@johanan.in.shell-extension.zip
```

## Build, install, test

```bash
python3 tools/build-data.py      # emoji.json, symbols.json from system Unicode data
python3 tools/build-css.py       # stylesheet-dark.css, stylesheet-light.css
cd extension && gnome-extensions pack --force --extra-source=lib --extra-source=data -o ../dist .
gnome-extensions install --force ../dist/clipboard-emoji@johanan.in.shell-extension.zip
```

On Wayland, log out and back in after the first install, then
`gnome-extensions enable clipboard-emoji@johanan.in`.

Headless tests (isolated shell, no effect on your session). Each prints PASS/FAIL
lines and `DONE failures=N`; screenshots land in `$TEST_TMP/out`.

```bash
TEST_TMP=/tmp/ce-test tests/run-headless.sh tests/tester 60          # clipboard, emoji, panel
TEST_TMP=/tmp/ce-test tests/run-headless.sh tests/gif-tester 100     # GIF tab (offline mock API)
TEST_TMP=/tmp/ce-test tests/run-headless.sh tests/prefs-tester 30    # every preferences page
CLIENT=$PWD/tests/ime-tester/client.py TEST_TMP=/tmp/ce-test tests/run-headless.sh tests/ime-tester 45
grep TESTER /tmp/ce-test/shell.log
```

The GIF tests never reach KLIPY or GIPHY: `tests/gif-mock/server.py` answers in both
formats on localhost with the GIFs in `tests/gif-mock/media/` (`make-media.py` rebuilds them).

GNOME Shell 50: `tests/run-gs50.sh` runs the same testers inside the `localhost/gs50`
podman image (Fedora 44, gnome-shell 50), with a system bus and `tests/fake-logind.js`:

```bash
TEST_TMP=/tmp/ce-test50 tests/run-gs50.sh tests/gif-tester 100
```
