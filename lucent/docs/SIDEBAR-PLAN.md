# Sidebar plan: Notes, Player, Downloads on the right edge

Agreed 2026-12-02. Mock-ups (private canvas): https://claude.ai/artifact/1pVqtjwttUtk4NqUBLaUR3,
board **G** is the agreed design; boards A–F were the options.

## What was decided

- The right-edge panel (Lucent Notes, push the pointer against the right edge / Super+J) becomes a
  **sidebar of separate liquid-glass blocks**, stacked from the top (board D's layout).
- **Player** moves out of the top bar into a block **under Notes**. Small (board B's size): only for
  controlling Spotify while it plays. Keeps D's look: album art behind it, darkened, fading into the
  glass. No big card, no visualiser.
- **Downloads** get a slot **pinned to the bottom** of the sidebar (board C's idea), shown only while
  something downloads.
- **Every block sizes itself to its content.** Notes grow with the tasks up to a limit, then scroll;
  the player stays the same size; blocks that have nothing to show are not there at all.
- Later: more widgets as blocks (ideas on board F: clock + next task, machines, focus timer, system,
  week strip, clipboard, quote). Not part of this plan.

Already done (2026-12-02, installed to disk, loads at next login, not committed):
- Notes: the count in the top bar is gone (`ui/indicator.js`, config key `indicator`, its prefs row
  and CSS).
- Tiles: build progress and long-command tracking are gone (`ninja.js`, `notify.js`, `scanTools`).
  The activity tile now holds only downloads and the player; it stays until steps 3–4 replace it.

## Layout and sizes (board G)

```
room     = the monitor's work area, MARGIN 12 px inside it (top edge is below the top bar)
W        = 380 px, every block; GAP = 12 px between blocks
down     = downloads shown ? its natural height : 0          pinned: bottom of room
player   = player shown    ? its natural height : 0          about 170 px, fixed
notesMax = room.h - (player ? player + GAP : 0) - (down ? down + GAP : 0)
notesMin = add line + "All clear" (about 110 px; the old MIN_HEIGHT 240 goes)
notes    = clamp(natural(notes), notesMin, notesMax)          above notesMax: it scrolls

y(notes)  = room.y
y(player) = room.y + notes + GAP        (follows the notes as they grow)
y(down)   = room.y + room.h - down
```

- Size changes ease (220 ms, the panel's SMOOTH curve, as `Panel._resize` does now). A block coming
  or going fades and slides 180 ms; the others ease into their new places.
- Stack is top-anchored (today the side panel is centred vertically: that changes).
- Only the left and right edges make sense for a column. The `edge` setting keeps `left|right`;
  `top|bottom` go away (or fall back to right). Default right.

## Blocks

**Notes**: the current panel content unchanged (add line, Overdue/Today/Upcoming/Someday/Scratch,
view/edit modes, drag, menus). Only its placement moves to the column.

**Player** (`ui/player.js`)
- Radius 24, padding 14/16. Row: art 56 px (radius 12), title 15 px bold (scrolls if long: Marquee),
  artist 13 px, app name 11 px top right. Progress row: elapsed · 4 px track with a 14 px ring handle
  (drag to seek) · length. Controls: shuffle 32 · previous 40 · play/pause 46 solid white · next 40 ·
  repeat 32, mirror-symmetric; a control the player does not support keeps its empty slot.
- Backdrop: the album art at 0.55, fading out towards the bottom (BottomFade shader from tiles
  `media.js`). Paused: backdrop 0.4, art 0.8, "· paused" after the artist.
- Shown while a player is open (playing or paused), the current one = `MprisWatcher.current`.
  Click the art: raise the player's window. Several players: current only (a switch can come later).
- Reuse from tiles: `mpris.js` (watcher, position sync every 2 s while playing, seekHold after our
  own seek), `art.js` (artPath, thumbPath, artStyle), `caps.js` (Spotify ignores Shuffle/Loop Set),
  `marquee.js`, and the seek/drag logic of `GlassSlider` in `media.js`.

**Downloads** (`core/downloads.js` + `ui/downloads.js`)
- Radius 20, padding 12/16. One row per active download (at most 3, then "+N more"): icon, name
  (ellipsized), "1.2 GB · 8.4 MB/s", 3 px bar.
- Browsers' `.part` files give bytes, not the total: the bar is indeterminate (a moving highlight),
  no percentage. A download that stops growing for 15 s is not shown (current rule).
- Finished: the row reads "Downloaded · Show" for 5 s (click opens the folder with the file
  selected), then the block leaves if nothing else downloads.
- Logic moves from tiles `activity.js` (`Downloads` class, 2 s scan of `~/Downloads`), made testable
  with a folder argument.

## How the column works (code)

- `ui/column.js` (new): one St.Widget that the Layer slides in and out (today the Layer moves
  `panel.actor`). Blocks are children placed by a pure function `core/stack.js`
  (`stack(room, naturals, shown) -> rects`) so the sizing rules get unit tests.
- Each block owns its `Glass` (shared `liquid.js`) and follows the column's translation with
  `syncOrigin`, as the panel does now. Watch the frame cost of three glasses with the probe; if it is
  too high, one glass behind the column, cut to the block shapes.
- Layer changes: `_pointerAway` and the "click outside" test use the union of the shown blocks
  (+ EDGE_REACH); `captured-event` on every block. A click on the player while Notes are being
  edited ends the editing session first.
- Colours only through `design/tokens.json` (`make check` rejects colours in stylesheets).

## Steps

Each step ends with `cd ~/Projects/lucent && make check` clean.

1. **Shared modules.** Move `mpris.js`, `art.js`, `caps.js`, `marquee.js` from `extensions/tiles/`
   to `shared/`; list them in both extensions' `build.json` `"shared"` (copied to the extension's
   root, so tiles' `./mpris.js` imports stay; notes imports `../mpris.js`). Tiles behaves the same.
2. **Column + stack.** `core/stack.js` with tests (few tasks / many tasks / player on-off / downloads
   on-off / tiny screen), `ui/column.js`, Panel becomes the Notes block, Layer drives the column,
   top-anchored, edge left/right only.
3. **Player block.** Board G, left and right states.
4. **Downloads block.** Bottom slot, indeterminate bar, finished row.
5. **Tiles cleanup.** Remove the activity tile (`activityblock.js`, `activity.js`, `media.js`,
   `glass.js`, `levels.js`), its layout.json keys (`activityWidth`, `playerBackground`,
   `playerOpen`, `hoverDelayMs`) and prefs rows; README "What the tiles read" (no more `parec`),
   metadata, CHANGELOG. Tiles keeps the system tile, the clock quote and the tray drawer.
6. **Check.** In an isolated headless shell only (XDG_* and `GSETTINGS_BACKEND=keyfile` exported
   BEFORE `dbus-run-session`; compare the md5 of `~/.config/dconf/user` before and after). Never
   enable/disable extensions in the live session. Then `make install EXT=notes` and
   `make install EXT=tiles`, log out and in, and look at it for real: playing / paused / Spotify
   closed, a browser download, many tasks, editing a task while music plays, 1.5x scale.
7. **Commit** in the lucent repo (notes/ is still entirely uncommitted).

## Open, for later

- After how long paused should the player leave (never / 10 min / when Spotify closes)?
- Rename the extension now that it is more than notes (uuid stays `lucent-notes@…` until then)?
- Keyboard while the pointer is over the player: Space play/pause, ←/→ seek?
- Which board F widgets, in what order; a "Widgets" page in the preferences to switch and order them.
