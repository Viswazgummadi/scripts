# Changelog

## 0.1.0 (unreleased)

First version, for GNOME Shell 51.

- **Lucent Launcher**: keyboard launcher with apps, windows, files, calculator, conversions, system
  actions, timers, definitions, web shortcuts and commands; preferences window; dark and light.
- **Lucent Glass**: readable tints for menus, the calendar and notifications, chosen per surface
  from the text the theme draws; four levels of top-bar smoke; text shadow; Quick Settings and calendar as Control Centre-style glass panels, with the screen behind blurred and dimmed.
- **Lucent Tiles**: system and tray-drawer tiles for the top bar, with a clock quote at login and
  wake; preferences window. (The activity tile and its player card moved into Lucent Notes' sidebar.)
- **Lucent Dock**: magnification for Dash to Dock, drawn by clones above the dock so the dock
  itself is never modified; size, reach and settle time.
- **Lucent Dissolve**: mist, pixels and soft-fade window-close animations; follows reduced motion.
- **Lucent Corner**: hot corner for Quick Settings with a dwell setting.
- **Lucent Notes**: tasks planned in one line (`@dec 9 plan the demo`, `@fri 10am`, `every
  weekday`, `^2d`, `@someday`, `!`) from a line at the top of the panel, the launcher's `@` mode or
  the `note` command; Overdue, Today, Upcoming and Someday kept by date (dates written out in full,
  so `@fri` never slides); a daily summary, reminders at a task's time with Done / +1 hour / Tomorrow;
  repeating tasks planned again when ticked off; completed tasks moved
  to `Done.md` each new day; the notes offered on the session bus. One scrolling liquid-glass panel
  that slides in from the chosen edge, with Notion-style editing (/ menu, Markdown shortcuts, nested
  tasks, folding, drag to reorder, undo); everything kept in Markdown; preferences window. The
  panel is the top block of a sidebar: a small player (album art behind the glass, seek ring, five
  controls) under the notes while something plays, and the downloads in progress pinned to the
  bottom; every block as tall as its content, the notes scrolling when they reach the others.
- **Lucent Launcher**: `@` plans and lists tasks with Lucent Notes.
- Design tokens with build-time contrast checks; release checks; development probe.
