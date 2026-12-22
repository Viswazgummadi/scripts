# Goldengate

Everything custom on my machines, in one repo: the terminal, the GNOME desktop, and the extensions I build
(Lucent). `./install` reproduces all of it on any machine (new or existing), and `./uninstall` reverses it.

```sh
git clone git@github.com:Viswazgummadi/goldengate.git ~/goldengate     # private: add this machine's ssh key to GitHub first
cd ~/goldengate
./install            # everything; or: ./install terminal   /   ./install desktop
```

Then open a new terminal, and log out and back in once (GNOME loads new extensions and themes only at login).

To go back to exactly what you had before:

```sh
~/goldengate/uninstall          # -n to see what it would do first; --packages also removes what was installed
```

Keep the clone: `uninstall` and `capture` live in it, and `git pull && ./install` brings updates.

## What `./install` does

| part | what you get |
|---|---|
| **terminal** | zsh + oh-my-zsh (autosuggestions, syntax highlighting, completions), starship prompt, `cat` → bat (`.md` → glow), `ls` → eza, delta for diff/git, fzf, fd, ripgrep, tldr, btop, aria2 and a few more; tmux (prefix Ctrl+Space, `t` attaches, sessions saved and restored by resurrect/continuum); their configs, kitty's included (ssh inside kitty brings the aliases and helpers along to other machines, without touching shared accounts' ~/.bashrc or ~/.zshrc); an interactive bash hands over to zsh. Works on any Linux (apt, dnf, yum, pacman, zypper, apk) or macOS (brew); without sudo the tools come as binaries in `~/.local/bin`. |
| **desktop** | GNOME Shell (made on Fedora 45 / GNOME 51): WhiteSur GTK theme, icons and cursors, the GTK 4 override, the wallpaper, the extensions (Dash to Dock, Blur my Shell, Just Perfection, Space Bar, Logo Menu, Rounded Corners, Magic Lamp, Clipboard Indicator (Super+V: history at the pointer, pastes what you pick), AppIndicator, User Themes, and my own: Lockscreen Extras, Clipboard Bridge, Skip Miniplayer, Auto Unlock), the whole [Lucent](lucent/README.md) suite built from source, their settings, keyboard shortcuts, kitty as the terminal (Ctrl+Alt+T, Logo Menu, "Open in Terminal" via xdg-terminal-exec), the dock, app folders, and the Flatpak apps. Skipped automatically where there is no GNOME Shell. |

Options (`./install --help`): `--dry-run`, `--no-sudo`, `--user-local`, `--no-packages`, `--no-bashrc`, `--chsh`.

## The Goldengate app

`goldengate` (or Goldengate in the app grid) changes all of it from one window: a live picture of the desktop where a
click on a part opens its settings, and a search that finds and changes any of them (just start typing).

| page | what it changes |
|---|---|
| Dock, Top bar, Launcher, Sidebar, Quick Settings, Windows, Lock screen | the Lucent extensions and the ones around them |
| Terminal | kitty and micro |
| Look, Shortcuts | wallpaper, accent colour, motion; the keys of everything here |
| Extensions | on / off. It takes effect at the next login, because changing the list in a running desktop restarts the others |
| Backup | `./capture`, commit and push, one step at a time |

It keeps no settings of its own: it writes the same dconf keys and `~/.config` files the extensions read, so their own
windows, an editor and `./capture` stay right. A file with a mistake in it is reported and never written over. Ctrl+Z
undoes. `goldengate dock` opens a page directly. Its source is `app/`; `gjs -m app/tests/run.js` runs its checks, and
`app/tests/bench steps.js out/` runs the window in a throwaway home without touching the real settings.

## Your previous state

Before `./install` changes anything in your home folder it saves what was there, on your machine only:

```
~/.local/state/goldengate/saved/
  manifest      every path it touched: present (a copy is in files/) or absent (it will be removed)
  files/        those copies, at their full path
  dconf/        the settings folders it loaded into, as they were
  packages, flatpaks, git-keys   what it added
```

Running `./install` again later never overwrites that first copy, so `./uninstall` always returns to the machine as it was
before the first install. `./uninstall` puts every file and setting back, removes what was added, takes the "start zsh"
block out of `~/.bashrc`, and keeps the used copy as `~/.local/state/goldengate/restored-<time>/`. System packages and
Flatpak apps are only listed unless you pass `--packages` (other programs may rely on them by then).

Auto Unlock is installed but stays off until you set a password length in its preferences.

## Updating it from my machine

```sh
cd ~/goldengate && ./capture   # copies this machine's current terminal + desktop settings into the repo
git add -A && git diff --cached --stat && git commit -m "capture: ..." && git push
```

The repo is private, and `capture` still leaves personal data out: only the dconf folders that make the look are taken,
without play history, locations, window sizes or settings of removed extensions, and the home folder is written as
`@HOME@`. No notes, clipboard, bookmarks, keys or passwords. The archives are reproducible, so an unchanged theme is
not a change in git.

Machine- or project-specific shell settings go in `~/.zshrc.local`, including a `zshrc_post` function for things
that must run last. It is captured too (`terminal/files/zshrc.local`) and installed in place of yours (yours is saved),
so write it to work everywhere: guard project lines (`[[ -d ~/vishwa ]] || return 0`) and keep tokens out of it.
Without it the template `terminal/files/zshrc.local.example` is used, only where there is no `~/.zshrc.local` yet.

## Layout

```
install, uninstall, capture     the three commands
lib/common.sh                   saving / restoring, package managers, output
terminal/part.sh, files/        the terminal part and its config files
desktop/part.sh                 the desktop part; the rest of desktop/ is what capture took
app/                            the Goldengate app (GTK 4, GJS)
lucent/                         Lucent, my GNOME extensions: the source itself, built by ./install (make check, make install)
```
