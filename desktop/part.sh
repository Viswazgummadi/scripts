# desktop/part.sh — the GNOME desktop look. Sourced by ./install (needs lib/common.sh), defines desktop_install.
#
# Everything here was taken from a working machine by ./capture:
#   packages.txt        system packages the look needs (Fedora names; others are tried and skipped)
#   flatpaks.txt        apps from Flathub (installed for this user)
#   flatpak-overrides/  ~/.local/share/flatpak/overrides (per-app sandbox settings; Spotify: X11 instead of
#                       Wayland, where it draws an old blue window frame of its own)
#   themes.tar.zst      ~/.themes                  (WhiteSur GTK / shell themes)
#   icons.tar.zst       ~/.local/share/icons       (WhiteSur icons and cursors)
#   gtk-4.0.tar.zst     ~/.config/gtk-4.0          (the libadwaita override that makes GTK 4 apps match)
#   wallpaper           ~/.config/background
#   extensions/<uuid>/  GNOME Shell extensions     (everything enabled, except Lucent, which is built from ../lucent)
#   config/             ~/.config files of those extensions and apps
#   bin/                small helpers for ~/.local/bin
#   dconf.ini           the settings: theme, fonts, dock, blur, keys, extension options, enabled list ...
#   dconf.paths         the dconf folders dconf.ini covers (saved before loading, for ./uninstall)

DSRC=$ROOT/desktop
EXT_DIR=$HOME/.local/share/gnome-shell/extensions

untar_into() { # <archive.tar.zst> <dest dir>  — own each top-level entry of the archive, then extract
  local a=$1 dest=$2 e
  [ -f "$a" ] || return 0
  have zstd || { fail "$(basename "$a")"; warn "zstd is needed to unpack $(basename "$a")"; return; }
  while IFS= read -r e; do
    [ -n "$e" ] || continue
    own "$dest/$e"
    [ -e "$dest/$e" ] || [ -L "$dest/$e" ] && do_ rm -rf -- "${dest:?}/$e"
  done < <(zstd -dc "$a" | tar -tf - | sed 's#^\./##; s#/.*##' | sort -u)
  do_ mkdir -p "$dest"
  if [ "$DRY" = 1 ]; then echo "  [dry-run] unpack $(basename "$a") into $dest"; else zstd -dc "$a" | tar -xf - -C "$dest"; fi
  ok "$(basename "$a") -> $dest"
}

desktop_packages() {
  step "Desktop: system packages ($PM)"
  local list
  list=$(grep -v '^\s*#' "$DSRC/packages.txt" | tr -s ' \n' ' ')
  # shellcheck disable=SC2086
  install_pkgs $list
  [ -s "$DSRC/flatpaks.txt" ] || return 0
  step "Desktop: Flatpak apps (Flathub, for this user)"
  have flatpak || { warn "flatpak is not installed: skipped $(tr '\n' ' ' < "$DSRC/flatpaks.txt")"; return; }
  do_ flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
  local app got="" had="" bad=""
  while read -r app; do
    [ -n "$app" ] || continue
    if flatpak info "$app" >/dev/null 2>&1; then had="$had $app"; continue; fi
    if do_ flatpak install --user -y --noninteractive flathub "$app" >/dev/null 2>&1; then
      got="$got $app"; record flatpaks "$app"
    else bad="$bad $app"; fi
  done < "$DSRC/flatpaks.txt"
  [ -n "$had" ] && ok "already there:$had"
  [ -n "$got" ] && ok "installed:$got"
  [ -n "$bad" ] && warn "could not install:$bad"
  return 0
}

desktop_files() {
  step "Desktop: themes, icons, wallpaper"
  untar_into "$DSRC/themes.tar.zst" "$HOME/.themes"
  untar_into "$DSRC/icons.tar.zst" "$HOME/.local/share/icons"
  untar_into "$DSRC/gtk-4.0.tar.zst" "$HOME/.config/gtk-4.0"
  if [ -f "$DSRC/wallpaper" ]; then put "$DSRC/wallpaper" "$HOME/.config/background" && ok "wallpaper -> ~/.config/background"; fi

  step "Desktop: extension settings and helpers"
  local f rel
  if [ -d "$DSRC/config" ]; then
    while IFS= read -r f; do
      rel=${f#"$DSRC/config/"}
      put "$f" "$HOME/.config/$rel" && ok "~/.config/$rel"
    done < <(find "$DSRC/config" -type f | sort)
  fi
  if [ -d "$DSRC/flatpak-overrides" ]; then
    for f in "$DSRC"/flatpak-overrides/*; do
      rel=.local/share/flatpak/overrides/$(basename "$f")
      put "$f" "$HOME/$rel" && ok "~/$rel"
    done
  fi
  if [ -d "$DSRC/bin" ]; then
    for f in "$DSRC"/bin/*; do put "$f" "$BIN/$(basename "$f")" && ok "~/.local/bin/$(basename "$f")"; done
  fi
}

desktop_extensions() {
  step "Desktop: GNOME Shell extensions -> $EXT_DIR"
  local d uuid n=0
  for d in "$DSRC"/extensions/*/; do
    uuid=$(basename "$d")
    put "${d%/}" "$EXT_DIR/$uuid"; n=$((n+1))
  done
  ok "$n extensions copied"

  local major supported
  major=$(gnome-shell --version 2>/dev/null | grep -oE '[0-9]+' | head -1)
  supported=$(python3 -c "
import json, glob
print(' '.join(sorted({v for f in glob.glob('$ROOT/lucent/extensions/*/metadata.json') for v in json.load(open(f))['shell-version']})))" 2>/dev/null)
  case " $supported " in
    *" $major "*) ;;
    *) warn "Lucent is made for GNOME Shell $supported, this is $major: Lucent skipped"; return ;;
  esac
  local uuids
  uuids=$(python3 -c "
import json, glob
for f in sorted(glob.glob('$ROOT/lucent/extensions/*/metadata.json')): print(json.load(open(f))['uuid'])")
  for uuid in $uuids; do own "$EXT_DIR/$uuid"; done
  if [ "$DRY" = 1 ]; then echo "  [dry-run] build and install Lucent ($(echo $uuids | wc -w) extensions)"
  elif (cd "$ROOT/lucent" && python3 tools/lucent.py install >/dev/null); then ok "Lucent built and installed ($(echo $uuids | wc -w) extensions)"
  else fail "lucent"; fi
  [ -f "$ROOT/lucent/tools/note" ] && put "$ROOT/lucent/tools/note" "$BIN/note" && ok "~/.local/bin/note (Lucent Shelf tasks from a terminal)"
  return 0
}

# The Hotspot tile can keep Wi-Fi connected only with a service that root adds (desktop/hotspot).
desktop_hotspot() {
  step "Desktop: hotspot beside Wi-Fi"
  if cmp -s "$DSRC/hotspot/lucent-hotspot@.service" /etc/systemd/system/lucent-hotspot@.service; then ok "already there"; return; fi
  if [ "${NO_SUDO:-0}" = 1 ]; then warn "needs root, once: sudo $DSRC/hotspot/setup"; return; fi
  if do_ $SUDO "$DSRC/hotspot/setup"; then ok "the Hotspot tile keeps Wi-Fi connected"
  else warn "not set up; try: sudo $DSRC/hotspot/setup"; fi
}

# The Goldengate app: one window for all of the above. Its code is copied, so the clone can move or change.
desktop_app() {
  step "Desktop: the Goldengate app"
  have gjs || { fail "goldengate-app"; warn "gjs is not installed: the app is skipped"; return; }
  local id=io.github.viswazgummadi.Goldengate f share=$HOME/.local/share units=$HOME/.config/systemd/user
  own "$share/goldengate" "$HOME/.config/goldengate"
  do_ mkdir -p "$share/goldengate/app"
  for f in main.js apply.js style.css src data; do put "$ROOT/app/$f" "$share/goldengate/app/$f"; done
  [ "$DRY" = 1 ] || printf '%s\n' "$ROOT" > "$share/goldengate/app/repo"
  put "$ROOT/app/data/goldengate" "$BIN/goldengate"
  # with the full path: GNOME Shell's own PATH has no ~/.local/bin, and it hides an app it cannot find
  own "$share/applications/$id.desktop"
  if [ "$DRY" = 1 ]; then echo "  [dry-run] write $share/applications/$id.desktop"; else
    mkdir -p "$share/applications"
    sed "s#@BIN@#$BIN#g" "$ROOT/app/data/$id.desktop" > "$share/applications/.$id.new" && mv "$share/applications/.$id.new" "$share/applications/$id.desktop"
  fi
  put "$ROOT/app/data/icons/hicolor/scalable/apps/$id.svg" "$share/icons/hicolor/scalable/apps/$id.svg"
  # applies extension switches made in the app at the next login, before GNOME Shell reads them
  put "$ROOT/app/data/goldengate-extensions.service" "$units/goldengate-extensions.service"
  own "$units/graphical-session-pre.target.wants/goldengate-extensions.service"
  do_ mkdir -p "$units/graphical-session-pre.target.wants"
  do_ ln -sfn ../goldengate-extensions.service "$units/graphical-session-pre.target.wants/goldengate-extensions.service"
  # a cache already there would hide the new icon
  [ -f "$share/icons/hicolor/icon-theme.cache" ] && have gtk-update-icon-cache && do_ gtk-update-icon-cache -qtf "$share/icons/hicolor" 2>/dev/null
  have systemctl && do_ systemctl --user daemon-reload 2>/dev/null
  have update-desktop-database && do_ update-desktop-database -q "$share/applications" 2>/dev/null
  ok "Goldengate (in the app grid, or: goldengate)"
}

desktop_dconf() {
  step "Desktop: settings (dconf)"
  have dconf || { fail "dconf"; warn "dconf is not installed: settings not loaded"; return; }
  local d
  while read -r d; do [ -n "$d" ] && own_dconf "$d"; done < "$DSRC/dconf.paths"
  if [ "$DRY" = 1 ]; then echo "  [dry-run] dconf load / < desktop/dconf.ini"; return; fi
  # @HOME@ stands for the home folder of whoever runs this
  if sed "s#@HOME@#$HOME#g" "$DSRC/dconf.ini" | dconf load /; then
    ok "loaded $(grep -c '^\[' "$DSRC/dconf.ini") settings groups (theme, dock, blur, keys, extensions, enabled list)"
  else fail "dconf"; fi
}

desktop_install() {
  if ! have gnome-shell; then warn "GNOME Shell is not installed here: desktop part skipped"; return; fi
  [ "${NO_PKGS:-0}" = 0 ] && desktop_packages
  desktop_files
  desktop_extensions
  desktop_hotspot
  desktop_app
  desktop_dconf
  step "Desktop: done"
  ok "log out and back in once: GNOME Shell loads new extensions and themes only at login"
}
