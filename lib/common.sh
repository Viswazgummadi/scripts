# lib/common.sh — shared by ./install, ./uninstall and ./capture. Sourced, never run on its own.
#
# The saved state. Before ./install changes anything in $HOME it records what was there, once:
#
#   ~/.local/state/goldengate/saved/
#     manifest        one line per path we touched:  present<TAB>/abs/path   or   absent<TAB>/abs/path
#                     (mkdir<TAB>/abs/dir: a folder created on the way; removed by ./uninstall only if empty)
#     files/<path>    a copy of every path that was present (same layout as /, e.g. files/home/you/.zshrc)
#     dconf.paths     the dconf directories we loaded settings into
#     dconf/<n>.ini   what each of those held before (dconf dump, re-rooted so it loads at /)
#     git-keys        `git config --global` keys we added (they did not exist before)
#     packages        system packages we installed (they were not installed before)
#     flatpaks        flatpak apps we installed
#     info            when, from which commit
#
# Only the FIRST install writes a path's entry: running ./install again later keeps the original copy,
# so ./uninstall always goes back to the machine as it was before any install. It lives only on this
# machine (nothing is sent anywhere) and is moved to restored-<time>/ once ./uninstall has used it.

ROOT=${ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}
STATE_DIR=${XDG_STATE_HOME:-$HOME/.local/state}/goldengate
# (called env-setup before the repo was named Goldengate)
[ -d "${STATE_DIR%/*}/env-setup" ] && [ ! -e "$STATE_DIR" ] && mv "${STATE_DIR%/*}/env-setup" "$STATE_DIR"
SAVE=$STATE_DIR/saved
BIN=$HOME/.local/bin
DRY=${DRY:-0}

if [ -t 1 ]; then B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; Z=$'\033[0m'; else B=; G=; Y=; R=; Z=; fi
FAILED=""
step() { printf '\n%s== %s%s\n' "$B" "$*" "$Z"; }
ok()   { printf '  %s✓%s %s\n' "$G" "$Z" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$Z" "$*"; }
fail() { printf '  %s✗%s %s\n' "$R" "$Z" "$*"; FAILED="$FAILED $1"; }
have() { command -v "$1" >/dev/null 2>&1; }
do_()  { if [ "$DRY" = 1 ]; then printf '  [dry-run] %s\n' "$*"; else "$@"; fi; }

# Only paths inside $HOME are ever saved or restored.
in_home() { case $1 in "$HOME"/?*) return 0 ;; *) return 1 ;; esac; }

save_begin() {   # make the saved-state folder (once)
  [ "$DRY" = 1 ] && return 0
  mkdir -p "$SAVE/files" "$SAVE/dconf"
  touch "$SAVE/manifest" "$SAVE/dconf.paths" "$SAVE/git-keys" "$SAVE/packages" "$SAVE/flatpaks"
  [ -s "$SAVE/info" ] || printf 'saved: %s\nrepo: %s @ %s\n' "$(date -Is)" "$ROOT" \
    "$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo '?')" > "$SAVE/info"
}

# own <path>...  — call before changing <path>: remembers what was there (only the first time).
own() {
  local p
  [ "$DRY" = 1 ] && return 0
  for p; do
    in_home "$p" || { warn "not saving $p (outside \$HOME)"; continue; }
    awk -F'\t' -v p="$p" '$2 == p { f = 1 } END { exit !f }' "$SAVE/manifest" && continue
    if [ -e "$p" ] || [ -L "$p" ]; then
      mkdir -p "$SAVE/files$(dirname "$p")"
      cp -a "$p" "$SAVE/files$p"
      printf 'present\t%s\n' "$p" >> "$SAVE/manifest"
    else
      # folders that do not exist yet and will be created for it: ./uninstall removes them again, if empty
      local d=$(dirname "$p") missing=""
      while in_home "$d" && [ ! -e "$d" ]; do missing="$d${missing:+$'\n'}$missing"; d=$(dirname "$d"); done
      [ -n "$missing" ] && printf '%s\n' "$missing" | while IFS= read -r d; do
        awk -F'\t' -v p="$d" '$2 == p { f = 1 } END { exit !f }' "$SAVE/manifest" || printf 'mkdir\t%s\n' "$d" >> "$SAVE/manifest"
      done
      printf 'absent\t%s\n' "$p" >> "$SAVE/manifest"
    fi
  done
}

# put <src> <dst>  — own <dst>, then replace it with a copy of <src> (file, folder or link)
put() {
  local src=$1 dst=$2
  if [ -f "$src" ] && [ -f "$dst" ] && [ ! -L "$dst" ] && cmp -s "$src" "$dst"; then return 0; fi
  own "$dst"
  do_ mkdir -p "$(dirname "$dst")"
  [ -e "$dst" ] || [ -L "$dst" ] && do_ rm -rf -- "$dst"
  do_ cp -a "$src" "$dst"
}

# dconf_dump_rooted <dir>  — dump one dconf dir with section names made absolute, so it loads at "/"
dconf_dump_rooted() {
  dconf dump "$1" | awk -v p="${1#/}" '
    /^\[.*\]$/ { s = substr($0, 2, length($0) - 2)
                 if (s == "/") s = substr(p, 1, length(p) - 1); else s = p s
                 print "[" s "]"; next }
    { print }'
}

# own_dconf <dir>...  — remember what a dconf dir holds before we load settings into it
own_dconf() {
  local d n
  [ "$DRY" = 1 ] && return 0
  for d; do
    grep -qxF "$d" "$SAVE/dconf.paths" && continue
    n=$(( $(wc -l < "$SAVE/dconf.paths") + 1 ))
    dconf_dump_rooted "$d" > "$SAVE/dconf/$n.ini"
    printf '%s\n' "$d" >> "$SAVE/dconf.paths"
  done
}

record() { # record <file in $SAVE> <line>  — append once
  [ "$DRY" = 1 ] && return 0
  grep -qxF "$2" "$SAVE/$1" 2>/dev/null || printf '%s\n' "$2" >> "$SAVE/$1"
}

# ------------------------------------------------------------------ package managers
detect_pm() {
  local p
  for p in apt-get dnf yum pacman zypper apk brew; do have $p && { echo $p; return; }; done
  echo none
}
PM=$(detect_pm)

pkg_installed() { # name
  case $PM in
    apt-get) dpkg -s "$1" >/dev/null 2>&1 ;;
    dnf|yum|zypper) rpm -q "$1" >/dev/null 2>&1 ;;
    pacman)  pacman -Q "$1" >/dev/null 2>&1 ;;
    apk)     apk info -e "$1" >/dev/null 2>&1 ;;
    brew)    brew list "$1" >/dev/null 2>&1 ;;
    *) return 1 ;;
  esac
}
pm_install() {
  case $PM in
    apt-get) DEBIAN_FRONTEND=noninteractive $SUDO apt-get install -y -qq "$@" ;;
    dnf)     $SUDO dnf install -y -q "$@" ;;
    yum)     $SUDO yum install -y -q "$@" ;;
    pacman)  $SUDO pacman -S --noconfirm --needed "$@" ;;
    zypper)  $SUDO zypper --non-interactive install "$@" ;;
    apk)     $SUDO apk add --quiet "$@" ;;
    brew)    brew install "$@" ;;
  esac
}
pm_remove() {
  case $PM in
    apt-get) $SUDO apt-get remove -y "$@" ;; dnf) $SUDO dnf remove -y "$@" ;; yum) $SUDO yum remove -y "$@" ;;
    pacman) $SUDO pacman -R --noconfirm "$@" ;; zypper) $SUDO zypper --non-interactive remove "$@" ;;
    apk) $SUDO apk del "$@" ;; brew) brew uninstall "$@" ;; *) return 1 ;;
  esac
}
pm_remove_cmd() {
  case $PM in
    apt-get) echo "sudo apt-get remove" ;; dnf) echo "sudo dnf remove" ;; yum) echo "sudo yum remove" ;;
    pacman) echo "sudo pacman -R" ;; zypper) echo "sudo zypper remove" ;; apk) echo "sudo apk del" ;;
    brew) echo "brew uninstall" ;; *) echo "remove" ;;
  esac
}

SUDO=""
pick_sudo() {   # sets SUDO, or NO_SUDO=1 when root is not available
  [ "${NO_SUDO:-0}" = 1 ] && return
  [ "$(id -u)" = 0 ] && return
  [ "$PM" = brew ] && return
  if have sudo && { sudo -n true 2>/dev/null || [ -t 0 ]; }; then SUDO=sudo; else NO_SUDO=1; fi
}

# install_pkgs <name>...  — each tried on its own; unknown names are skipped. New ones are recorded.
install_pkgs() {
  local p got="" skip="" had=""
  if [ "$PM" = none ]; then warn "no supported package manager found"; return; fi
  if [ "${NO_SUDO:-0}" = 1 ] && [ "$PM" != brew ]; then warn "no usable sudo: skipping system packages"; return; fi
  for p; do
    if pkg_installed "$p"; then had="$had $p"; continue; fi
    if [ "$DRY" = 1 ]; then printf '  [dry-run] %s install %s\n' "$PM" "$p"; continue; fi
    if pm_install "$p" >/dev/null 2>&1; then got="$got $p"; record packages "$p"; else skip="$skip $p"; fi
  done
  [ -n "$had" ]  && ok "already there:$had"
  [ -n "$got" ]  && ok "installed:$got"
  [ -n "$skip" ] && warn "not available from $PM:$skip"
  return 0
}
