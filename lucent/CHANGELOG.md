# Changelog

## 0.1.0 (unreleased)

First version, for GNOME Shell 51.

- **Lucent Launcher**: keyboard launcher with apps, windows, files, calculator, conversions, system
  actions, timers, definitions, web shortcuts and commands; preferences window; dark and light.
- **Lucent Glass**: readable tints for menus, the calendar and notifications, chosen per surface
  from the text the theme draws; four levels of top-bar smoke; text shadow; Quick Settings and calendar as Control Centre-style glass panels, with the screen behind blurred and dimmed.
- **Lucent Tiles**: system and tray-drawer tiles for the top bar, with a clock quote at login and
  wake; preferences window. (The activity tile and its player card moved into Lucent Shelf' sidebar.)
- **Lucent Dock**: magnification for Dash to Dock, drawn by clones inside the dock, on its
  glass, so icons and glass grow, settle and slide as one object; size, reach and settle time. The icon size follows the monitor.
- **Smooth on a laptop**: menus, the launcher, the dock and the Shelf take less work per frame, with the
  same look: the glass behind a menu stays put while the menu zooms open, results keep their rows,
  and starting a helper program no longer stops the desktop for a moment. With Blur my Shell's dock
  glass off, or paused in Power Saver, the dock gets a plain ground. `tools/smooth` measures it all.
- **Quicker lock and unlock**: Lucent Glass and Lucent Control put on and take off all their style
  classes in one change; each one apart made the shell restyle everything on screen.
- **On a laptop**: the battery is a pill in the Quick Settings header, as high as the round buttons
  beside it, with its percentage in full; the dock's apps icon is drawn once under WhiteSur with Blur
  my Shell; a dock icon that has no place yet can no longer freeze the shell.
- **Hotspot beside Wi-Fi**: with one Wi-Fi card, switching the Hotspot tile on no longer takes Wi-Fi off
  its network; it also keeps clear of the network's addresses when that is another hotspot.
- **Every monitor**: the launcher and the dock's icons keep their share of the screen on any
  resolution, scale or shape (`shared/fit.js`); nothing changes on a 2560 x 1440 desktop.
- **Lucent Dissolve**: mist, pixels and soft-fade window-close animations; follows reduced motion.
- **Lucent Corner**: hot corner for Quick Settings with a dwell setting.
- **Lucent Shelf**: tasks planned in one line (`@dec 9 plan the demo`, `@fri 10am`, `every
  weekday`, `^2d`, `@someday`, `!`) from a line at the top of the panel, the launcher's `@` mode or
  the `note` command; Overdue, Today, Upcoming and Someday kept by date (dates written out in full,
  so `@fri` never slides); a daily summary, reminders at a task's time with Done / +1 hour / Tomorrow;
  repeating tasks planned again when ticked off; completed tasks moved
  to `Done.md` each new day; lists without days (`/learn SSA form !` makes or fills the list Learn;
  `/` in the line at the top offers your lists as you type; items are bullets that stay until you
  delete them, important ones bold at the top; folding, "Move to" a list); tasks without check boxes
  (click the words to tick, again to untick); one-line page headers (title, and the date or item
  count); the notes offered on the session bus. One scrolling liquid-glass panel
  that slides in from the chosen edge, with Notion-style editing (/ menu, Markdown shortcuts, nested
  tasks, folding, drag to reorder, undo); everything kept in Markdown; preferences window. The
  panel is the top block of a sidebar: a small player under the notes while something plays, laid
  out like One UI's media card (the album art fills it under a scrim; where the sound goes and the
  app on top; one scrolling line of title, artists and album with the app's icon at the seam; a
  wavy seek line with a glow that ripples while the music plays, its dot in the art's colour; the
  times under it; shuffle, previous, play, next and repeat in five even slots), and the downloads in progress under it; every
  block as tall as its content, the stack centred on the edge and re-centred as content changes,
  the notes scrolling when the screen is full.
- **Lucent Control**: Quick Settings and the clock menu as separate blocks of liquid glass, in the
  Shelf's look, dark and light; tiles as a disc (switches) and a name (opens the list); edit mode
  behind a pencil (hide, add from More tiles, drag, keyboard, reset), saved in one config file;
  hold / right-click / Ctrl+click / Menu key opens the tile's Settings page; a Hotspot tile for the
  hotspot saved in Settings, with a top-bar icon while it runs; a Do Not Disturb switch in the
  clock menu, the media player left out of it; glass pop-up notifications; keyboard focus ring and
  Tab in on-screen order; preferences window. GNOME's own widgets are restyled, not replaced, and
  are put back exactly when it is turned off.
  Tiles in three sizes, icons on a circle, soft or square disc, any icon in place of a tile's or a
  button's own, the header's buttons in any order. **Lucent Shelf**: its blocks in any order and size,
  the sidebar's width and place. **Lucent Tiles**: every item of the top bar on any side, in any order,
  app icons in or out of the tray. All of it arranged by dragging in the Goldengate app, which the
  pencil in Quick Settings opens.
- **Lucent Shelf**: a Calendar block at the top of the sidebar: a month, a line under each day with
  something on, and the picked day's events (from GNOME's calendars) and tasks. A click on the day opens it in Google
  Calendar, or Notion Calendar or the system's app (`calendarApp`). A line under it adds an event on
  that day (`3-4pm review`, `call Sam 6pm for 20m`, or no time for all day) to the account online. A switch turns it off;
  Lucent Control's `hideCalendar` takes the calendar out of the clock menu instead.
- **Lucent Launcher**: `@` plans and lists tasks with Lucent Shelf.
- Design tokens with build-time contrast checks; release checks; development probe.
