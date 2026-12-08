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
lucent/                         Lucent, my GNOME extensions: the source itself, built by ./install (make check, make install)
```
