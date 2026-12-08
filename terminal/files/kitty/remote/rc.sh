# rc.sh — Goldengate's shell setup on machines you reach with `kitten ssh` (ssh inside kitty).
#
# kitty sends this folder on every connection (~/.config/kitty/ssh.conf) to ~/.local/share/goldengate-remote on the
# other machine. Only the shells of that connection read it (bash: at the first prompt through PROMPT_COMMAND;
# zsh: ZDOTDIR points at the folder), so a shared account keeps its ~/.bashrc, ~/.zshrc and history as they are.
# Works in bash and zsh; uses bat / eza / rg / fd / delta / starship when the machine has them, plain tools if not.
# Source of truth: ~/goldengate/terminal/files/kitty/remote/ (deployed to ~/.config/kitty/remote/).

GG_DIR=$HOME/.local/share/goldengate-remote

# ------------------------------------------------------------------ bash: undo the one-shot hook, own history
if [ -n "${BASH_VERSION:-}" ]; then
  _gg_boot='. ~/.local/share/goldengate-remote/rc.sh'
  # kitty appends its own hook to the same entry ("<ours>; <kitty's>"), so cut ours out of every entry
  if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == "declare -a"* ]]; then
    _gg_pc=()
    for _gg_i in "${PROMPT_COMMAND[@]}"; do
      _gg_i=${_gg_i//"$_gg_boot"/}
      while [[ $_gg_i == [\;\ ]* ]]; do _gg_i=${_gg_i:1}; done
      [[ -n $_gg_i ]] && _gg_pc+=("$_gg_i")
    done
    PROMPT_COMMAND=("${_gg_pc[@]}")
    unset _gg_pc _gg_i
  else
    PROMPT_COMMAND=${PROMPT_COMMAND//"$_gg_boot"/}
    while [[ $PROMPT_COMMAND == [\;\ ]* ]]; do PROMPT_COMMAND=${PROMPT_COMMAND:1}; done
  fi
  export -n PROMPT_COMMAND
  unset _gg_boot
  # kitty passed ZDOTDIR relative to the home folder: make it absolute, so a `zsh` started from here gets this too
  [ -d "$GG_DIR" ] && export ZDOTDIR=$GG_DIR
  # already set up (e.g. sourced twice): stop here
  [ -n "${_GG_LOADED:-}" ] && return 0
  # your own history, not the account's: bash read ~/.bash_history before this ran, so reload
  HISTFILE=$GG_DIR/bash_history
  HISTSIZE=100000
  HISTFILESIZE=100000
  HISTCONTROL=ignoreboth:erasedups
  shopt -s histappend checkwinsize
  history -c
  history -r
fi
[ -n "${_GG_LOADED:-}" ] && return 0
_GG_LOADED=1

_gg_has() { command -v "$1" >/dev/null 2>&1; }

# ------------------------------------------------------------------ basics
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) PATH=$HOME/.local/bin:$PATH ;; esac
export PATH
if _gg_has nano; then export EDITOR=nano VISUAL=nano; fi
export LESS=-R
stty -ixon 2>/dev/null   # Ctrl+S reaches nano instead of freezing the terminal

_gg_bat=
if _gg_has bat; then _gg_bat=bat; elif _gg_has batcat; then _gg_bat=batcat; fi
export BAT_STYLE=numbers,changes,header

unalias cat ls ll la lt diff grep t f g s o c F G S O C tool 2>/dev/null

# ------------------------------------------------------------------ ls / grep
if _gg_has eza; then
  alias ls='eza --group-directories-first'
  alias ll='eza -l --git --group-directories-first --time-style=relative'
  alias la='eza -la --git --group-directories-first --time-style=relative'
  alias lt='eza --tree --level=2 --git-ignore'
else
  if ls --group-directories-first -d . >/dev/null 2>&1; then
    alias ls='ls --color=auto --group-directories-first'
  else
    alias ls='ls --color=auto'
  fi
  alias ll='ls -lh'
  alias la='ls -lAh'
  if _gg_has tree; then alias lt='tree -L 2 -I .git'
  else lt() { find "${1:-.}" -maxdepth 2 -name .git -prune -o -print | sort; }; fi
fi
alias grep='grep --color=auto'

# ------------------------------------------------------------------ cat -> bat (only on a terminal, only plain files)
cat() {
  local a
  if [ -t 1 ] && [ -n "$_gg_bat" ] && [ $# -gt 0 ]; then
    for a in "$@"; do
      case $a in -*) command cat "$@"; return ;; esac
      [ -f "$a" ] || { command cat "$@"; return; }
    done
    "$_gg_bat" --paging=never "$@"
    return
  fi
  command cat "$@"
}

# diff: delta, else bat, else GNU colours; plain when piped
diff() {
  if [ -t 1 ]; then
    if _gg_has delta; then command diff -u "$@" | delta --paging=never; return
    elif [ -n "$_gg_bat" ]; then command diff "$@" | "$_gg_bat" --paging=never -p -l diff; return
    elif command diff --color=auto /dev/null /dev/null >/dev/null 2>&1; then command diff --color=always "$@"; return
    fi
  fi
  command diff "$@"
}

# tmux: `t` attaches to the session "main" (or `t name`), creating it when it is not there
t() { tmux new-session -A -s "${1:-main}"; }

# ------------------------------------------------------------------ search / view helpers (same names as at home)
_gg_num() { case $1 in ''|*[!0-9]*) return 1 ;; esac; }

# F <str> [path...]   files/dirs whose path contains <str>
F() {
  [ $# -ge 1 ] || { echo "usage: F <str> [path...]" >&2; return 1; }
  if _gg_has fd; then
    case $1 in
      */*) fd --hidden --exclude .git --fixed-strings --ignore-case --full-path -- "$@" ;;
      *)   fd --hidden --exclude .git --fixed-strings --ignore-case -- "$@" ;;
    esac
    return
  fi
  local s=$1; shift
  [ $# -eq 0 ] && set -- .
  find "$@" -name .git -prune -o -ipath "*$s*" -print
}

# G <str> [path...]   file:line:text for every line containing <str>
G() {
  [ $# -ge 1 ] || { echo "usage: G <str> [path...]" >&2; return 1; }
  if _gg_has rg; then rg --hidden --glob '!.git' --fixed-strings --ignore-case --line-number -- "$@"; return; fi
  local s=$1; shift
  [ $# -eq 0 ] && set -- .
  grep -rnIiF --color=auto --exclude-dir=.git -- "$s" "$@"
}

# numbered lines <from>..<to> of <file>, line <mark> highlighted
_gg_lines() {
  if [ -n "$_gg_bat" ]; then
    if [ -n "$4" ]; then "$_gg_bat" --paging=never --decorations=always --style="${BAT_STYLE:-numbers}" --line-range "$2:$3" --highlight-line="$4" -- "$1"
    else "$_gg_bat" --paging=never --decorations=always --style="${BAT_STYLE:-numbers}" --line-range "$2:$3" -- "$1"; fi
    return
  fi
  local tty=0; [ -t 1 ] && tty=1
  awk -v a="$2" -v b="$3" -v h="${4:-0}" -v tty="$tty" '
    NR > b { exit }
    NR >= a {
      if (NR == h && tty) printf "\033[7m%6d> %s\033[0m\n", NR, $0
      else printf "%6d%s %s\n", NR, (NR == h ? ">" : " "), $0
    }' "$1"
}

# S <start> <count> <file>
S() {
  if [ $# -ne 3 ] || ! _gg_num "$1" || ! _gg_num "$2" || [ ! -f "$3" ] || [ "$1" -lt 1 ] || [ "$2" -lt 1 ]; then
    echo "usage: S <start> <count> <file>" >&2; return 1
  fi
  _gg_lines "$3" "$1" $(( $1 + $2 - 1 ))
}

# O <file>:<line>[:text] [radius]   lines around <line> (15 each side); takes G's output as is
O() {
  local p="${1:-}" acc="" seg num file="" line="" r="${2:-15}"
  while [ -n "$p" ]; do
    seg=${p%%:*}
    acc=${acc:+$acc:}$seg
    [ "$seg" = "$p" ] && break
    p=${p#*:}
    num=${p%%:*}
    if [ -f "$acc" ] && _gg_num "$num"; then file=$acc; line=$num; break; fi
  done
  if [ -z "$file" ] || ! _gg_num "$r"; then echo "usage: O <file>:<line>[:text] [radius]" >&2; return 1; fi
  _gg_lines "$file" $(( line > r ? line - r : 1 )) $(( line + r )) "$line"
}

# C <str> <file> [n]   every match in one file with n lines of context (3)
C() {
  if [ $# -lt 2 ] || [ ! -f "$2" ] || ! _gg_num "${3:-3}"; then echo "usage: C <str> <file> [context]" >&2; return 1; fi
  if _gg_has rg; then rg --fixed-strings --ignore-case --line-number --context "${3:-3}" -- "$1" "$2"
  else grep -niF --color=auto -C "${3:-3}" -- "$1" "$2"; fi
}
f() { F "$@"; }
g() { G "$@"; }
s() { S "$@"; }
o() { O "$@"; }
c() { C "$@"; }

tool() {
  command cat <<'EOF'
remote shell tools (Goldengate, sent by kitten ssh)
  F <str> [path]        find paths containing <str>          (f)
  G <str> [path]        every line containing <str>          (g)
  S <start> <n> <file>  n lines from <start>                 (s)
  O <file>:<line> [r]   lines around a G result              (o)
  C <str> <file> [n]    matches with n lines of context      (c)
  t [name]              tmux session "main" (or name)
  cat / diff / ll / la / lt    coloured on a terminal; \cat = the real one
EOF
}

# ------------------------------------------------------------------ prompt: user@host in yellow, so a remote is obvious
_gg_branch() {
  local b
  b=$(git symbolic-ref --short HEAD 2>/dev/null || git rev-parse --short HEAD 2>/dev/null) && printf ' (%s)' "$b"
}
if _gg_has starship; then
  if [ -n "${BASH_VERSION:-}" ]; then eval "$(starship init bash)"; else eval "$(starship init zsh)"; fi
elif [ -n "${BASH_VERSION:-}" ]; then
  PS1='\[\e[1;33m\]\u@\h\[\e[0m\]:\[\e[1;34m\]\w\[\e[0;35m\]$(_gg_branch)\[\e[0m\]\$ '
elif [ -n "${ZSH_VERSION:-}" ]; then
  setopt PROMPT_SUBST
  PROMPT='%B%F{yellow}%n@%m%f%b:%B%F{blue}%~%f%b%F{magenta}$(_gg_branch)%f%# '
fi
