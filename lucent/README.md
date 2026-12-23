# Lucent

Small GNOME Shell extensions that make a glass desktop readable, quick and calm.
Each one does a single job, has a preferences window, and can be used on its own.

| Extension | What it does |
|---|---|
| **Lucent Launcher** | A keyboard launcher on a sheet of glass: apps, windows, files, calculator, unit and currency conversion, system toggles, timers, definitions, web shortcuts, your own commands. Ranked by what you actually pick. |
| **Lucent Glass** | Keeps glass readable. Menus, the calendar and notifications get a tint calculated to pass WCAG AA over any window; the top bar gets a light smoke so white text survives a bright wallpaper; Quick Settings and the calendar become glass panels in the manner of a phone's Control Centre: every control on its own card, the screen behind blurred and dimmed. Sits on top of [Blur my Shell](https://github.com/aunetx/blur-my-shell); works without it. |
| **Lucent Tiles** | Quiet live tiles for the top bar: CPU and memory (red only at a limit); tray icons tucked behind an arrow; and a short quote in place of the clock at login and wake. |
| **Lucent Dock** | Magnification for Dash to Dock: icons swell under the pointer and their neighbours make room. Everything else stays Dash to Dock's. |
| **Lucent Dissolve** | A closing window drifts away as fine mist (or retro pixels, or a soft blurred fade) instead of shrinking. |
| **Lucent Corner** | Rest the pointer on the top edge above the system menu, or in the corner, and Quick Settings opens. |
| **Lucent Reveal** | The top bar slides away and windows get its space. Push the pointer against the top edge and it slides back; it stays while the pointer is on it, a menu is open or the overview is shown. |
| **Lucent Shelf** | Plan a task in one line (`@dec 9 plan the demo`) from the notes, the launcher or a terminal, and it comes back on its day: tasks sort themselves into Overdue, Today, Upcoming and Someday, a summary arrives once a day, and a task with a time notifies then. A sidebar of liquid-glass blocks that slides in from the screen edge you choose: a calendar with each day's events, the notes, written the way Notion works, with the music that is playing and the downloads in progress under them. Everything is plain Markdown. |
| **Lucent Control** | Quick Settings and the clock menu in the same liquid glass as the Shelf: the buttons, the tiles and the sliders each on their own block; a tile is a disc that switches it and a name that opens its list. A pencil arranges the tiles (hide, add, drag, or the keyboard); holding a tile, right-clicking it or Ctrl+clicking it opens its page in Settings. Adds a Hotspot tile for the hotspot saved in Settings, a Do Not Disturb switch in the clock menu, and glass pop-up notifications. |



## Requirements

- GNOME Shell **51** (the only version these are tested on).
- `gjs` and `glib-compile-schemas` (both come with GNOME) and `python3` to build.

## Install

```sh
git clone https://github.com/Viswazgummadi/scripts.git ~/goldengate
cd ~/goldengate/lucent
./install.sh            # all of them; or: ./install.sh launcher glass
```

Then log out and back in, and switch them on in the **Extensions** app. To remove them: `./install.sh --remove`.

Each release also has one zip per extension, installable with
`gnome-extensions install lucent-launcher@viswazgummadi.github.io.shell-extension.zip`.

## Using the launcher

Press **Super+Space** and type.

| Type | Get |
|---|---|
| `fire` | Firefox, with its actions; files and folders with that name |
| `12*7+3`, `15% of 80`, `sin 30`, `0x1f + 1` | the answer; Enter copies it |
| `5 km in miles`, `72f`, `$20 in eur` | the conversion |
| `today + 3 days`, `days until christmas`, `time in tokyo` | dates and times |
| `> make test` | run a command in a terminal (Ctrl+Enter: in the background) |
| `? gnome shell` | search the web |
| `@dec 9 plan the demo`, `@` alone, `@ demo`, `@ /learn SSA` | plan a task with Lucent Shelf; what is on (Enter ticks it off, Ctrl+Enter puts it off to tomorrow); find one; add to a list |
| `kind:pdf report`, `pdfs from last week`, `notes in:Downloads ext:md` | filtered file search |
| `do not disturb`, `empty trash`, `timer 10 min` | system actions |

Tab completes the grey suggestion. Settings are in the extension's preferences; the tables (web
shortcuts, quick keys, projects) live in `~/.config/lucent-launcher/config.json`, which is reloaded
when you save it.

### What the launcher touches

- **Clipboard.** It keeps a history of what you copy (in memory only, unless you switch on saving) and
  can paste from it.
- **Commands.** It runs what you type after `>`, and nothing else.
- **Network.** A currency rate table from the European Central Bank when you convert money; a
  dictionary lookup when you ask for a definition; and, only if you switch it on, search suggestions.
- Every one of these can be switched off under *Privacy* and *Sources* in its preferences.

### What the tiles read

- `/proc`, for CPU, memory and temperature. Nothing else.

## Using Quick Settings (Lucent Control)

- **A tile**: the disc switches it; the name opens its list (Wi-Fi networks, power modes). From the
  keyboard: Enter switches, Shift+Enter opens the list.
- **Its Settings page**: hold the tile for half a second (a ring fills), right-click it or Ctrl+click
  it; from the keyboard, the Menu key or Shift+F10.
- **Arranging**: the pencil opens the Goldengate app, where everything here is dragged into place (the
  pencil too: it is one of the round buttons). Right-click the pencil, or have no app, and the tiles
  can be arranged in the menu itself: a red − hides a tile, a blue + (or a click) brings one back from
  *More tiles*, and a tile can be dragged to its place or dropped into More. With the keyboard:
  Delete hides, Enter adds, Ctrl+arrows move, Escape is done. *Reset* goes back to the default set.
  A tile this computer gains later (a new extension's, say) is shown at the end.
- **Hotspot**: switches the hotspot saved in Settings > Wi-Fi on and off. With none saved, it opens
  that page; the network name and password are only ever set there. Wi-Fi stays connected meanwhile,
  on cards that can do both: the hotspot runs on the same channel as the network, so it stops working
  if Wi-Fi moves to another channel (switch it off and on), and on 5 GHz many cards refuse it. This
  needs a small service, put in place once with `sudo desktop/hotspot/setup` (Goldengate's `./install`
  does it; run it again after an update that changes it); without it the hotspot takes the card and
  Wi-Fi goes off. The switch in Settings always
  does that.
- **Sizes, shapes and icons**: in the Goldengate app, Quick Settings page. A tile is small (only its
  disc: a tap switches it, holding it opens its page), medium or wide; the disc is a circle, soft or
  square; any icon of the icon theme, or a picture, can stand in for its own. The round buttons at the
  top right can be reordered, hidden and given icons too.
- Everything (the tile order too) is kept in `~/.config/lucent-control/config.json`; the
  preferences window edits the same file.

## Arranging the top bar

In the Goldengate app, Top bar page: drag anything that is on the bar (the clock, CPU and memory, the
tray's arrow, Quick Settings, other extensions' items) to the left, the middle or the right, in any
order, and the icons of apps in and out of the tray. Kept as `bar` in
`~/.config/lucent-tiles/layout.json`; `null` puts everything back where it was.

## Arranging the sidebar

In the Goldengate app, Sidebar page: drag the notes, the player and the downloads into any order or
out of the sidebar, and pull a bottom edge to size one (how much of the screen the notes may take; the
player with or without its seek line; how many downloads show). The sidebar's width, and whether it
sits at the top, middle or bottom of the screen, are under it. The same settings are in
`~/.config/lucent-shelf/config.json`: `order`, `notes`, `player`, `downloads`, `width`, `align`,
`notesHeight`, `playerSize`, `downloadRows`.

## Using the notes

Push the pointer against the right side of the screen (the way a hidden dock comes up) and the
notes slide in; move away and they leave. Overdue, Today, Upcoming, Someday, your lists and Scratch
are one block; Overdue, Someday and the lists show only while they hold something.

The notes are the top block of a sidebar. Under them, only while there is something to show:

- **Player**: the music that is playing or paused (Spotify, a browser, any MPRIS player), with its
  album art behind the glass. Seek by dragging the ring; click the cover to bring up the player.
- **Downloads**, pinned to the bottom: what the browser is downloading into `~/Downloads`, with its
  size and speed (browsers do not say the total, so there is no percentage), then "Downloaded · Show"
  for a few seconds. Click a row to see the file in Files.

The notes grow with their tasks until they reach the blocks below, then scroll.

### Planning in one line

Type a line and it is filed on the page its day belongs on. The same words work in the line at the
top of the notes (**Super+J** puts the caret there), in the launcher after `@`, and in a terminal
after `note` (`tools/note`; link it into your `PATH`).

| Type | Get |
|---|---|
| `@ buy milk`, `buy milk` | a task for today, with no day attached |
| `@fri send slides` | due the coming Friday; also `@tmr`, `@mon`, `@next fri`, `@eow` (Friday), `@eom` |
| `@dec 9 plan the demo` | due on a date; also `@9 dec`, `@9/12`, `@2026-12-09`, `@15th`, `@+3`, `@+2w` |
| `@tmr 6pm call the bank` | with a time: a notification then (`10:00`, `6:30pm`, `18h`, `noon`, `at 6pm`) |
| `review notes @thu ^2d` | a heads-up two days before (`d`, `w`; `h`, `m` for a task with a time) |
| `standup @mon 9:30 every weekday` | repeats: ticking it off plans the next (`day`, `week`, `month`, `year`, `mon`, `15th`, `2 weeks`) |
| `renew passport @someday` | no day: it waits in Someday |
| `fix the build !` | important, set in bold |
| `/learn register allocation !` | no plan at all: an item on the list Learn (see below) |

The plan can come first or last. The file keeps the date itself (`@fri` is written as
`@2026-12-04`), so a task never slides to the next Friday; a task whose day has passed moves to
Overdue and stays there, red, until it is ticked off or put off. Editing a line by hand works the
same way: the task moves to its page when editing ends.

### Lists

For things to keep track of that have no day (topics to learn, things to read), put `/name` in the
line: `/learn SSA form` adds "SSA form" to the list **Learn**, and a name no list has yet makes a new
list. In the line at the top, typing `/` opens a menu of your lists that narrows as you type; Tab or
Enter completes the name. `!` sets an item in bold and puts it with the other important ones at the
top; any other item goes at the end. Ticked items stay in the list, struck through, and the bar
under its title shows how far along it is; nothing in a list ever moves to `Done.md`. The arrow on
a list's title folds it to that one line. A block's menu and the `/` menu in the notes also offer
"Move to" each list (a task moved there leaves its day behind). In `Notes.md` a list is a part of
its own, `# Learn <!--list-->`: add, rename or delete one there by hand too.

**Coming to you, so the notes work without opening them:** once a day (at the first login, or at
midnight) a notification sums up what is overdue, due today and coming up; a task with a time
notifies then, with **Done**, **+1 hour** and **Tomorrow**. Each new day, completed tasks move to `Done.md`
under the day they were done. All of these can be switched off in the preferences.

### Editing

- **Viewing:** read, tick boxes, open and close folders. **Double-click** to start editing: on a
  line to write in it, on empty space to add one at the end of that page.
- **Editing:** drag a line by its grip. Drop it between lines to reorder, or onto a line to put
  it inside as a subtask; **Tab** and **Shift+Tab** do the same from the keyboard. Subtasks move
  with their parent. **Escape** or a click outside goes back to viewing.
- Ticking a task ticks its subtasks, and the last subtask ticks its parent.

**Super+J** brings the notes out with the caret in the line at the top. The panel comes from the
right edge; the preferences can move it.

| Type | Get |
|---|---|
| `/` | the block menu: to-do, text, heading, list, quote, divider, a due date, move to another page |
| the grip's menu | turn into another kind, put off (tomorrow, next week), move to another page, duplicate, delete |
| `[] ` `# ` `- ` `> ` `---` at the start of a line | a to-do, a heading, a list item, a quote, a divider |
| `@tmr` `@thu 10:00` `every mon` at the end of a task | its plan, shown as a chip (`Thu 10:00 ↻`) |
| Enter, Shift+Enter | a new block (a to-do makes a to-do); a line break inside it |
| Backspace at the start | back to plain text, then joined to the line above |
| Alt+↑ / Alt+↓, Ctrl+Enter, Ctrl+D | move the block; tick it; duplicate it |
| Ctrl+Z, Ctrl+Shift+Z | undo, redo |

All the pages are in `~/Documents/Notes/Notes.md`, completed tasks in `Done.md` beside it; edit
them anywhere and the panel follows. The notes are offered on the session bus (for the launcher and
`note`), and a small summary of today is kept in `~/.cache/lucent-shelf/agenda.json` for a lock-screen
widget to show. While the sidebar is out it reads the media players on the session bus and the
names and sizes of partial downloads in `~/Downloads`. Nothing is sent anywhere.

## How it is built

- `design/tokens.json` is the only place a colour, radius or duration is written. The build turns
  each `stylesheet.in.css` into the real stylesheet, and fails if a pair of text and material falls
  below the contrast it promises. See [docs/DESIGN.md](docs/DESIGN.md).
- `make check` builds everything and runs every rule a release has to pass: metadata and schema
  validity, the GNOME Shell extension review rules that can be checked mechanically, a syntax check
  of every module, and the unit tests.
- `make pack` writes the release zips into `dist/`.
- `dev/probe` is a development-only extension that loads a build into the running shell, drives it
  and takes screenshots, so changes are tested without logging out.
  See [CONTRIBUTING.md](CONTRIBUTING.md).

## Limits, plainly

- Tested on one machine: Fedora 45, GNOME Shell 51, Wayland, Intel graphics, one monitor at 150 %.
- The launcher's terminal support is tested with Ptyxis only; GNOME Console, GNOME Terminal and
  xterm are wired up but untried. Any other terminal can be named in the settings file.
- Lucent Corner sits on the primary monitor. With another monitor beside that corner, the pointer
  is not stopped by the screen edge and the corner has to be aimed at.
- Lucent Glass decides dark or light per surface from the text the theme draws. With the stock light
  theme and Blur my Shell, the volume slider in Quick Settings is hard to see; that comes from the
  theme's own colours.
- Lucent Glass puts Alt+Tab on liquid glass. Blur my Shell blurs switchers too; turn that off in its
  Popups settings (switchers), or the two glasses stack and the edges no longer match.
- Lucent Dock needs Dash to Dock (or Ubuntu Dock). The dock's background widens with the grown
  icons; a glass drawn by another extension follows it when that extension tracks the background's
  transformed size, as Blur my Shell does.
- Lucent Shelf stays on the primary monitor, and an edge with another monitor beyond it does not
  respond. Its `/` menu has no pages or tables: it is for lists and notes, not documents. Reminders
  need the shell running: while the screen is locked, extensions are stopped, so a reminder due then
  arrives on unlocking (up to two hours late; later than that, the day's summary covers it).
- Lucent Control restyles GNOME's own Quick Settings and clock menu, so a tile from another extension
  keeps working and takes the same look. While it is on, the clock menu leaves out the media player
  (Lucent Shelf has one; a switch brings it back). Power Mode is GNOME's tile and is there only with a
  power-profiles service (power-profiles-daemon or tuned-ppd); Hotspot only with a Wi-Fi card that
  can be an access point.
- User-visible text is English; the strings in the preferences are marked for translation, the ones
  in the shell are not yet.

## Licence

GPL-3.0-or-later. See [LICENSE](LICENSE).
