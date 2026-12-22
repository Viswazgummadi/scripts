# terminal/part.sh — the shell environment. Sourced by ./install (needs lib/common.sh), defines terminal_install.
#
#   shell      zsh + oh-my-zsh + autosuggestions / syntax-highlighting / completions / fzf-tab, starship prompt
#   editor     micro with VS Code keys (tabs, Ctrl+Shift+Up/Down copy line, Ctrl+P fzf, Ctrl+B file tree)
#   viewing    bat (cat -> bat, .md -> glow), eza (ls), delta (diff / git pager), fzf, fd, ripgrep
#   extras     tldr, watchexec, ncdu, dust, duf, hyperfine, shellcheck, sd, btop, aria2   (best effort)
#   configs    files/*  ->  ~/.zshrc  ~/.config/{starship.toml,bat/config,glow/glow.yml,nano/llvm.nanorc}  ~/.nanorc
#              micro/{settings,bindings}.json, init.lua, syntax/ (LLVM IR, TableGen, RISC-V asm, OpenCL, .def),
#              colorschemes/ (gg-vscode, gg-gnome, gg-onedark), snippets/ (Tab templates) -> ~/.config/micro; plugins fzf, filemanager, detectindent
#              kitty/{kitty,ssh}.conf, kitty/remote/ (the shell setup kitten ssh brings to other machines) -> ~/.config/kitty
#              tmux.conf -> ~/.config/tmux (kitty itself: desktop/packages.txt)
#   tmux       tpm + plugins (sensible, resurrect, continuum) in ~/.config/tmux/plugins
#              + delta settings in `git config --global` (only keys not set yet)
#   bash       an interactive bash hands over to zsh (a marked block at the end of ~/.bashrc)
#
# Packages come from the system package manager when sudo works; anything still missing is fetched as a
# prebuilt binary into ~/.local/bin (no root needed). zsh itself must come from the package manager.

TSRC=$ROOT/terminal/files

terminal_pkgs() {   # package names per manager; each is tried on its own, unknown ones are skipped
  case $PM in
    apt-get) echo "zsh git curl less nano tmux fzf ripgrep bat fd-find eza git-delta glow starship tealdeer micro watchexec ncdu hyperfine shellcheck duf du-dust sd btop aria2" ;;
    dnf|yum) echo "zsh git curl less nano tmux fzf ripgrep bat fd-find eza git-delta starship tealdeer micro watchexec ncdu hyperfine ShellCheck duf dust sd btop aria2" ;;
    pacman)  echo "zsh git curl less nano tmux fzf ripgrep bat fd eza git-delta glow starship tealdeer micro watchexec ncdu hyperfine shellcheck duf dust sd btop aria2" ;;
    zypper)  echo "zsh git curl less nano tmux fzf ripgrep bat fd eza delta starship tealdeer micro watchexec ncdu hyperfine ShellCheck duf dust sd btop aria2" ;;
    apk)     echo "zsh git curl less nano tmux fzf ripgrep bat fd eza delta glow starship tealdeer micro watchexec ncdu hyperfine shellcheck duf dust sd btop aria2" ;;
    brew)    echo "zsh git curl less nano tmux fzf ripgrep bat fd eza git-delta glow starship tealdeer micro watchexec ncdu hyperfine shellcheck duf dust sd btop aria2" ;;
  esac
}

# present = usable now (under --user-local only what we put in ~/.local/bin counts)
present() { if [ "${USER_LOCAL:-0}" = 1 ]; then [ -x "$BIN/$1" ]; else have "$1"; fi; }

# Debian/Ubuntu ship these under other names; give them the usual ones in ~/.local/bin
fix_renamed_tools() {
  have bat || { have batcat && { own "$BIN/bat"; do_ mkdir -p "$BIN"; do_ ln -sf "$(command -v batcat)" "$BIN/bat"; }; }
  have fd  || { have fdfind && { own "$BIN/fd";  do_ mkdir -p "$BIN"; do_ ln -sf "$(command -v fdfind)" "$BIN/fd"; }; }
}

# ------------------------------------------------------------------ prebuilt binaries (no root)
case $(uname -m) in
  x86_64|amd64)  GOARCH=amd64; GLOWARCH=x86_64; TRIP_MUSL=x86_64-unknown-linux-musl;  TRIP_RG=x86_64-unknown-linux-musl ;;
  aarch64|arm64) GOARCH=arm64; GLOWARCH=arm64;  TRIP_MUSL=aarch64-unknown-linux-musl; TRIP_RG=aarch64-unknown-linux-gnu ;;
  *)             GOARCH=; GLOWARCH=; TRIP_MUSL=; TRIP_RG= ;;
esac

fetch() { # url dest
  if have curl; then curl -fsSL --retry 2 -o "$2" "$1"; elif have wget; then wget -q -O "$2" "$1"; else return 1; fi
}
latest_tag() { # owner/repo -> v1.2.3
  curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$1/releases/latest" 2>/dev/null | sed 's#.*/tag/##'
}

# bin_install <tool>  — download the tool's release tarball and drop the binary in ~/.local/bin
bin_install() {
  local tool=$1 repo tag url exe=$1 tmp f
  case $tool in
    starship) repo=starship/starship ;; bat) repo=sharkdp/bat ;; fd) repo=sharkdp/fd ;;
    rg) repo=BurntSushi/ripgrep ;; fzf) repo=junegunn/fzf ;; delta) repo=dandavison/delta ;;
    glow) repo=charmbracelet/glow ;; eza) repo=eza-community/eza ;;
    tldr) repo=tealdeer-rs/tealdeer ;; watchexec) repo=watchexec/watchexec ;; micro) repo=zyedidia/micro ;;
    *) return 1 ;;
  esac
  [ -n "$GOARCH" ] && [ "$(uname -s)" = Linux ] || { warn "$tool: no prebuilt binary for $(uname -s)/$(uname -m)"; return 1; }
  if [ "$DRY" = 1 ]; then printf '  [dry-run] download %s release -> %s/%s\n' "$repo" "$BIN" "$exe"; return 0; fi
  tag=$(latest_tag "$repo")
  [ -n "$tag" ] || { warn "$tool: cannot reach github.com"; return 1; }
  local base=https://github.com/$repo/releases/download/$tag
  case $tool in
    starship) url=$base/starship-$TRIP_MUSL.tar.gz ;;
    bat)      url=$base/bat-$tag-$TRIP_MUSL.tar.gz ;;
    fd)       url=$base/fd-$tag-$TRIP_MUSL.tar.gz ;;
    rg)       url=$base/ripgrep-$tag-$TRIP_RG.tar.gz ;;
    fzf)      url=$base/fzf-${tag#v}-linux_$GOARCH.tar.gz ;;
    delta)    url=$base/delta-$tag-$TRIP_RG.tar.gz ;;
    glow)     url=$base/glow_${tag#v}_Linux_$GLOWARCH.tar.gz ;;
    eza)      url=https://github.com/$repo/releases/latest/download/eza_$TRIP_RG.tar.gz ;;
    tldr)     url=$base/tealdeer-linux-${TRIP_MUSL%%-*}-musl ;;          # a bare binary, no archive
    watchexec) url=$base/watchexec-${tag#v}-$TRIP_MUSL.tar.xz ;;
    micro)    case $GOARCH in amd64) url=$base/micro-${tag#v}-linux64-static.tar.gz ;;
                              *)     url=$base/micro-${tag#v}-linux-$GOARCH.tar.gz ;; esac ;;
  esac
  tmp=$(mktemp -d) || return 1
  if [ "$tool" = tldr ]; then
    if fetch "$url" "$tmp/$exe"; then
      own "$BIN/$exe"
      mkdir -p "$BIN" && install -m 755 "$tmp/$exe" "$BIN/$exe" && { rm -rf "$tmp"; return 0; }
    fi
    rm -rf "$tmp"; return 1
  fi
  if fetch "$url" "$tmp/a.tar" && tar -xf "$tmp/a.tar" -C "$tmp"; then   # tar picks gz / xz itself
    f=$(find "$tmp" -type f -name "$exe" | head -1)
    if [ -n "$f" ]; then
      own "$BIN/$exe"
      mkdir -p "$BIN" && install -m 755 "$f" "$BIN/$exe" && { rm -rf "$tmp"; return 0; }
    fi
  fi
  rm -rf "$tmp"; return 1
}

install_binaries() {
  step "Prebuilt binaries -> $BIN (for anything the package manager did not provide)"
  local t got="" bad=""
  for t in starship bat fd rg fzf delta glow eza tldr watchexec micro; do
    present $t && continue
    if bin_install $t; then got="$got $t"; else bad="$bad $t"; fi
  done
  [ -n "$got" ] && ok "downloaded:$got"
  [ -n "$bad" ] && fail "binaries:$bad"
  [ -z "$got$bad" ] && ok "nothing to fetch, all tools present"
  return 0
}

# ------------------------------------------------------------------ oh-my-zsh + plugins
clone() { # url dir
  [ -d "$2/.git" ] && { ok "$(basename "$2") present"; return 0; }
  have git || { fail "$(basename "$2")"; warn "git missing"; return 1; }
  own "$2"
  if do_ git clone --depth 1 -q "$1" "$2"; then ok "cloned $(basename "$2")"; else fail "$(basename "$2")"; fi
}
install_omz() {
  step "oh-my-zsh and plugins"
  local pl=$HOME/.oh-my-zsh/custom/plugins
  clone https://github.com/ohmyzsh/ohmyzsh.git "$HOME/.oh-my-zsh"
  clone https://github.com/zsh-users/zsh-autosuggestions "$pl/zsh-autosuggestions"
  clone https://github.com/zsh-users/zsh-syntax-highlighting "$pl/zsh-syntax-highlighting"
  clone https://github.com/zsh-users/zsh-completions "$pl/zsh-completions"
  clone https://github.com/Aloxaf/fzf-tab "$pl/fzf-tab"
}

# ------------------------------------------------------------------ micro plugins
install_micro_plugins() {   # after deploy_configs; micro fetches them from its own plugin channel
  step "micro plugins (fzf = Ctrl+P, filemanager = Ctrl+B, detectindent)"
  local plug=$HOME/.config/micro/plug p miss=""
  have micro || [ -x "$BIN/micro" ] || { warn "micro not installed, plugins left for later (micro -plugin install fzf filemanager detectindent)"; return; }
  for p in fzf filemanager detectindent; do [ -d "$plug/$p" ] || miss="$miss $p"; done
  [ -n "$miss" ] || { ok "fzf, filemanager, detectindent present"; return; }
  own "$plug"   # the whole folder, so ./uninstall also takes what micro downloads
  if [ "$DRY" = 1 ]; then echo "  [dry-run] micro -plugin install$miss"; return; fi
  # shellcheck disable=SC2086
  if PATH="$BIN:$PATH" micro -plugin install $miss >/dev/null 2>&1; then ok "installed:$miss"; else warn "micro could not fetch:$miss (later: micro -plugin install$miss)"; fi
}

# ------------------------------------------------------------------ tmux plugins
install_tmux_plugins() {   # after deploy_configs: tpm reads the plugin list from ~/.config/tmux/tmux.conf
  step "tmux plugins (tpm)"
  local tpm=$HOME/.config/tmux/plugins/tpm
  own "$HOME/.config/tmux/plugins"   # the whole folder, so ./uninstall also takes the plugins tpm fetches
  clone https://github.com/tmux-plugins/tpm "$tpm"
  have tmux || { warn "tmux not installed, plugins left for later (prefix I inside tmux)"; return; }
  [ -x "$tpm/bin/install_plugins" ] || return
  if [ "$DRY" = 1 ]; then echo "  [dry-run] $tpm/bin/install_plugins"; return; fi
  if "$tpm/bin/install_plugins" >/dev/null 2>&1; then ok "plugins installed"; else warn "tpm could not install the plugins (inside tmux: prefix I)"; fi
}

# ------------------------------------------------------------------ config files
deploy() { # <file under files/> <destination>
  [ -f "$TSRC/$1" ] || { fail "missing $TSRC/$1"; return; }
  if [ -f "$2" ] && [ ! -L "$2" ] && cmp -s "$TSRC/$1" "$2"; then ok "$2 (already identical)"; return; fi
  put "$TSRC/$1" "$2" && ok "$2"
}
deploy_configs() {
  step "Config files (copied into \$HOME; what was there is saved for ./uninstall)"
  deploy zshrc "$HOME/.zshrc"
  deploy starship.toml "$HOME/.config/starship.toml"
  deploy bat-config "$HOME/.config/bat/config"
  if [ -d "$TSRC/bat" ]; then   # languages bat-config names; terminal_finish builds bat's cache from them
    deploy bat/micro-to-bat.py "$HOME/.config/bat/micro-to-bat.py"
    put "$TSRC/bat/syntaxes/micro" "$HOME/.config/bat/syntaxes/micro" && ok "$HOME/.config/bat/syntaxes/micro"
  fi
  deploy glow.yml "$HOME/.config/glow/glow.yml"
  deploy nano/llvm.nanorc "$HOME/.config/nano/llvm.nanorc"
  deploy aria2.conf "$HOME/.config/aria2/aria2.conf"
  deploy btop.conf "$HOME/.config/btop/btop.conf"
  deploy kitty/kitty.conf "$HOME/.config/kitty/kitty.conf"
  deploy kitty/ssh.conf "$HOME/.config/kitty/ssh.conf"
  local r; for r in rc.sh zshenv zprofile zshrc; do deploy "kitty/remote/$r" "$HOME/.config/kitty/remote/$r"; done   # sent by kitten ssh
  deploy tmux.conf "$HOME/.config/tmux/tmux.conf"
  local m; for m in settings.json bindings.json init.lua; do deploy "micro/$m" "$HOME/.config/micro/$m"; done
  for m in "$TSRC"/micro/syntax/*.yaml "$TSRC"/micro/colorschemes/*.micro "$TSRC"/micro/snippets/*.snippets; do
    m=${m#"$TSRC"/}; deploy "$m" "$HOME/.config/$m"
  done
  # nano errors on an include with no match, so drop it where nano ships no syntax files
  if ls /usr/share/nano/*.nanorc >/dev/null 2>&1 || ls /usr/local/share/nano/*.nanorc >/dev/null 2>&1; then
    deploy nano/nanorc "$HOME/.nanorc"
  else
    local t; t=$(mktemp); grep -v '^include "/usr/share/nano' "$TSRC/nano/nanorc" > "$t"
    put "$t" "$HOME/.nanorc"; rm -f "$t"; ok "$HOME/.nanorc (without the system syntax include)"
  fi
  # my own per-machine settings when the repo has them (they guard themselves, e.g. only where ~/vishwa exists);
  # otherwise the template, and only where there is no ~/.zshrc.local yet
  if [ -f "$TSRC/zshrc.local" ]; then
    deploy zshrc.local "$HOME/.zshrc.local"
  elif [ ! -e "$HOME/.zshrc.local" ]; then
    put "$TSRC/zshrc.local.example" "$HOME/.zshrc.local" && ok "~/.zshrc.local (template: per-machine settings go here)"
  else
    ok "~/.zshrc.local kept (it is yours)"
  fi
}

# delta pager settings, only where the key is not set yet (never overrides your own choices)
git_delta_config() {
  step "git: delta settings"
  have git || { warn "git missing"; return; }
  local k v n=0
  [ -e "$HOME/.gitconfig" ] || [ -e "${XDG_CONFIG_HOME:-$HOME/.config}/git/config" ] || record git-keys "#created ~/.gitconfig"
  while IFS='=' read -r k v; do
    [ -z "$k" ] && continue
    if [ -z "$(git config --global --get "$k" 2>/dev/null)" ]; then
      do_ git config --global "$k" "$v"; record git-keys "$k"; n=$((n+1))
    fi
  done <<'EOF'
delta.line-numbers=true
delta.navigate=true
delta.side-by-side=false
delta.syntax-theme=Monokai Extended
delta.file-style=bold yellow
delta.file-decoration-style=yellow ol ul
delta.hunk-header-style=file line-number syntax
delta.hunk-header-decoration-style=blue box
EOF
  ok "$n delta setting(s) added"
}

BASHRC_MARK="# >>> terminal-setup: start zsh >>>"
BASHRC_END="# <<< terminal-setup <<<"
setup_bashrc() {   # make an interactive bash hand over to zsh (guarded; `NO_ZSH=1 bash` skips it)
  step "bash -> zsh"
  local rc=$HOME/.bashrc
  if [ "${BASHRC:-1}" = 0 ]; then ok "~/.bashrc untouched (--no-bashrc)"; return; fi
  if ! have zsh && [ ! -x "$BIN/zsh" ]; then warn "zsh not installed, so ~/.bashrc was not changed"; return; fi
  if [ -f "$rc" ] && grep -qF "$BASHRC_MARK" "$rc"; then ok "~/.bashrc already starts zsh"; return; fi
  if [ "$DRY" = 1 ]; then echo "  [dry-run] append the zsh start block to $rc"; return; fi
  # ./uninstall deletes exactly this marked block, so anything else you add to ~/.bashrc later is kept
  cat >> "$rc" <<BLOCK

$BASHRC_MARK
# Interactive bash hands over to zsh. Skip once with:  NO_ZSH=1 bash
case \$- in
  *i*)
    # only a real terminal session: never for \`bash -ic 'cmd'\`, scripts or tools that pipe into bash
    if [ -z "\${ZSH_VERSION:-}" ] && [ -z "\${NO_ZSH:-}" ] && [ -z "\${BASH_EXECUTION_STRING:-}" ] && [ -t 0 ] && [ -t 1 ]; then
      PATH="\$HOME/.local/bin:\$PATH"
      if command -v zsh >/dev/null 2>&1; then SHELL=\$(command -v zsh); export SHELL; exec zsh; fi
    fi ;;
esac
$BASHRC_END
BLOCK
  ok "~/.bashrc now starts zsh (one-off skip: NO_ZSH=1 bash)"
}

terminal_finish() {
  step "Terminal: finishing"
  have bat && do_ bat cache --build >/dev/null 2>&1
  have tldr && { do_ tldr --update >/dev/null 2>&1 && ok "tldr pages updated"; }
  if [ "${CHSH:-0}" = 1 ]; then
    local z; z=$(command -v zsh)
    if [ -n "$z" ] && grep -qx "$z" /etc/shells 2>/dev/null; then do_ chsh -s "$z" && ok "login shell -> $z"
    else warn "--chsh: zsh ($z) is not listed in /etc/shells; left the login shell alone"; fi
  else
    ok "login shell untouched (use --chsh, or just run \`zsh\`)"
  fi
  local t v miss=""
  for t in zsh git tmux micro bat fd rg fzf delta glow eza starship tldr watchexec ncdu dust duf hyperfine shellcheck sd btop aria2c nano; do
    if have $t || [ -x "$BIN/$t" ]; then
      v=$( { "$BIN/$t" --version 2>/dev/null || $t --version 2>/dev/null || $t -V 2>/dev/null; } | head -1 | cut -c1-48 )
      printf '  %s✓%s %-11s %s\n' "$G" "$Z" "$t" "$v"
    else miss="$miss $t"; fi
  done
  [ -n "$miss" ] && warn "not installed:$miss"
  if [ "$DRY" = 0 ] && have zsh; then
    local out
    out=$(PATH="$BIN:$PATH" zsh -ic 'exit' 2>&1 </dev/null | grep -v "can't change option: zle")
    if [ -z "$out" ]; then ok "zsh starts cleanly"; else warn "zsh printed output on startup:"; printf '%s\n' "$out" | head -5 | sed 's/^/      /'; fi
  fi
  have zsh || fail "zsh"
}

terminal_install() {
  [ -d "$TSRC" ] || { fail "terminal"; warn "missing $TSRC"; return; }
  if [ "${NO_PKGS:-0}" = 0 ]; then
    if [ "${USER_LOCAL:-0}" = 0 ]; then
      step "Terminal: system packages ($PM)"
      # shellcheck disable=SC2046
      install_pkgs $(terminal_pkgs)
      fix_renamed_tools
    fi
    install_binaries
  fi
  install_omz
  deploy_configs
  install_tmux_plugins
  install_micro_plugins
  git_delta_config
  setup_bashrc
  terminal_finish
}
