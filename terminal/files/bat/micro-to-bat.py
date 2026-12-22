#!/usr/bin/env python3
"""Teach bat (and so `cat`, fzf previews, ...) the languages micro knows.

Reads   ~/.config/micro/syntax/*.yaml, the syntaxes built into the micro binary, and the "glob": {"filetype"} lines
        of ~/.config/micro/settings.json
Writes  ~/.config/bat/syntaxes/micro/*.sublime-syntax and the marked block at the end of ~/.config/bat/config
Then runs `bat cache --build`. Run it again after changing a micro syntax or updating micro / bat.

Languages bat already has keep bat's own (better) grammar, unless ~/.config/micro/syntax overrides them.
"""
import fnmatch, itertools, json, os, re, shutil, subprocess, sys
import re._parser as sre
import yaml

HOME = os.path.expanduser('~')
MICRO, BAT = HOME + '/.config/micro', HOME + '/.config/bat'
OUT = BAT + '/syntaxes/micro'
BEGIN, END = '# >>> micro-to-bat.py (generated, do not edit) >>>', '# <<< micro-to-bat.py <<<'

# micro colour group -> TextMate scope (what bat themes colour)
SCOPES = {
    'comment': 'comment.line', 'todo': 'constant.language', 'identifier': 'entity.name.function',
    'identifier.class': 'entity.name.type', 'identifier.var': 'variable.other.member', 'identifier.macro': 'entity.name.type',
    'constant': 'constant.other', 'constant.number': 'constant.numeric', 'constant.string': 'string.quoted',
    'constant.specialChar': 'constant.character.escape', 'constant.bool': 'constant.language',
    'statement': 'keyword.control', 'type': 'support.function', 'type.keyword': 'storage.modifier', 'preproc': 'keyword.other',
    'special': 'constant.other', 'symbol': 'keyword.operator', 'symbol.brackets': 'punctuation.section',
    'symbol.tag': 'entity.name.tag', 'underlined': 'markup.underline', 'error': 'markup.deleted',
}
# micro filetype -> bat language, for the settings.json globs
BAT_NAMES = {'objective-c': 'Objective-C++', 'cuda': 'C++', 'fortran': 'Fortran (Modern)',
             'python': 'Python', 'yaml': 'YAML', 'json': 'JSON', 'xml': 'XML', 'html': 'HTML', 'cmake': 'CMake',
             'makefile': 'Makefile', 'shell': 'Bourne Again Shell (bash)'}
SKIP = {'unknown', 'colortest', 'shell', 'cuda'}
FLAT = {'c++', 'c'}      # also built from micro: its flat rules survive fragments (.inc, SWIG .i) that derail bat's grammar
# micro lets a later rule repaint part of an earlier one; bat's first match wins. These spell out the few that matter.
EXTRA = {
    'tablegen': [{'match': r'\b(class|multiclass|def|defm|deftype|defset|defvar)([ \t]+)([A-Za-z_0-9][\w.]*)',
                  'captures': {1: 'keyword.control', 3: 'entity.name.type'}}],
    'ptx': [{'match': r'^([ \t]*@!?%\w+)([ \t]+[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*)',
             'captures': {1: 'keyword.other', 2: 'keyword.control'}}],
    'mlir': [{'match': r'(?<=x)(bf16|tf32|f[0-9][0-9a-zA-Z]*|[su]?i[0-9]+|index|vector|memref|tensor|complex|none)\b',
              'scope': 'support.function'}],
}


def scope(group, ft):
    g = group
    while g and g not in SCOPES:
        g = g.rpartition('.')[0]
    return f'{SCOPES[g]}.{ft}' if g else None


def onig(rx):
    """Go regex -> Oniguruma: a bare [ or && inside a character class is special there."""
    out, i = '', 0
    while i < len(rx):
        if rx[i] == '\\':
            out += rx[i:i + 2]; i += 2; continue
        if rx[i] != '[':
            out += rx[i]; i += 1; continue
        out += '['; i += 1
        if rx[i:i + 1] == '^':
            out += '^'; i += 1
        if rx[i:i + 1] == ']':
            out += r'\]'; i += 1
        while i < len(rx) and rx[i] != ']':
            m = re.compile(r'\[:\^?\w+:\]').match(rx, i)
            if m:
                out += m[0]; i = m.end()
            elif rx[i] == '\\':
                out += rx[i:i + 2]; i += 2
            else:
                out += ('\\' if rx[i] in '[&' else '') + rx[i]; i += 1
        out += ']'; i += 1
    return out


def pyrx(rx):
    return re.compile(onig(rx).replace('[[:space:]]', r'\s').replace('[:space:]', r'\s').replace('[:alnum:]', 'a-zA-Z0-9'))


class Converter:
    def __init__(self, ft, library):
        self.ft, self.lib, self.contexts = ft, library, {}

    def flatten(self, rules, seen=()):
        for r in rules or []:
            for g, v in r.items():
                if g != 'include':
                    yield g, v
                elif v in self.lib and v not in seen:
                    yield from self.flatten(self.lib[v].get('rules'), seen + (v,))

    def rules(self, rules):
        """Regions first (as in micro), then plain patterns, last one first because micro's last match wins."""
        regions, plain = [], []
        for g, v in self.flatten(rules):
            if isinstance(v, dict):
                regions += self.region(g, v)
            elif v:
                e = {'match': onig(v)}
                if scope(g, self.ft):
                    e['scope'] = scope(g, self.ft)
                plain.insert(0, e)
        return regions + plain

    def region(self, group, r):
        name = f'region{len(self.contexts)}'
        self.contexts[name] = ctx = []
        sc = scope(group, self.ft)
        if sc:
            ctx.append({'meta_scope': sc})
        start, end = onig(r['start']), onig(r['end'])
        # an end anchored at line start (---, next YAML key) is left for the outer rules to colour
        ctx.append({'match': f'(?={end})' if end.startswith('^') else end, 'pop': True})
        inner, heads = [], []
        n = re.compile(pyrx(r['start'])).groups
        for e in self.rules(r.get('rules')):
            # micro's ^ also means "right after the region start" (; CHECK: ...)
            if e['match'].startswith('^') and 'scope' in e and not r['end'].startswith('^'):
                heads.append({'match': f'((?:{start}))({e["match"][1:]})',
                              'captures': {1: sc or 'meta', n + 2: e['scope']}, 'push': name})
            inner.append(e)
        ctx += inner
        if r.get('skip'):
            ctx.append({'match': onig(r['skip'])})
        return heads + [{'match': start, 'push': name}]


def expand(rx):
    """All file globs a (finite) filename regex stands for; repeats of classes become *."""
    def seq(items):
        parts = [node(*i) for i in items]
        return [''.join(p) for p in itertools.islice(itertools.product(*parts), 3000)]

    def node(op, av):
        op = str(op)
        if op == 'LITERAL':
            return [chr(av)]
        if op == 'AT':
            return ['\x02' if 'BEGIN' in str(av) else '\x03']
        if op == 'BRANCH':
            return [s for b in av[1] for s in seq(b)]
        if op == 'SUBPATTERN':
            return seq(av[3])
        if op == 'IN':
            chars = []
            for o, a in av:
                if str(o) == 'LITERAL': chars.append(chr(a))
                elif str(o) == 'RANGE' and a[1] - a[0] < 10: chars += map(chr, range(a[0], a[1] + 1))
                else: return ['?']
            return chars
        if op in ('MAX_REPEAT', 'MIN_REPEAT'):
            lo, hi, sub = av
            if hi == 1:
                return [''] + seq(sub)
            return ['*']
        return ['?']

    res = []
    for s in seq(list(sre.parse(rx.replace('[[:space:]]', r'\s')))):
        if s.startswith('\x02'):
            s = s[1:].lstrip('/')
        elif s.startswith('/'):
            s = '**' + s
        else:
            s = '*' + s
        s = s[:-1] if s.endswith('\x03') else s + '*'
        s = re.sub(r'(?<!\*)\*\*(?!/|\*)|\*{3,}', '*', s)
        if '\x02' in s or '\x03' in s or not s.strip('*?./'):
            continue
        if s.lower() not in res:      # bat matches globs case-insensitively
            res.append(s.lower() if s.lower() != s and s.lower() in res else s)
    seen, uniq = set(), []
    for s in res:
        if s.lower() not in seen:
            seen.add(s.lower()); uniq.append(s)
    return uniq


def embedded():
    """The syntax files compiled into the micro binary (stored there as plain text)."""
    data, lib = open(shutil.which('micro'), 'rb').read(), {}
    starts = [m.start() for m in re.finditer(rb'filetype: ', data)]
    for s, e in zip(starts, starts[1:] + [len(data)]):
        text = re.split(rb'[\x00-\x08\x0e-\x1f]', data[s:min(e, s + 200000)])[0].decode('utf8', 'replace')
        while text:
            try:
                d = yaml.safe_load(text); break
            except yaml.YAMLError as err:      # tail of the last file / a header comment of the next one
                mark = getattr(err, 'problem_mark', None)
                cut = text.split('\n')[:mark.line if mark else 0]
                text = '\n'.join(cut)
        if text and isinstance(d, dict) and d.get('rules') and isinstance(d.get('filetype'), str):
            lib.setdefault(d['filetype'], d)
    return lib


def braces(g):
    m = re.search(r'\{([^{}]*)\}', g)
    return [x for a in m[1].split(',') for x in braces(g[:m.start()] + a + g[m.end():])] if m else [g]


def bat_languages():
    out = subprocess.run(['bat', '--no-config', '--list-languages', '--color=never', '--decorations=never'],
                         capture_output=True, text=True, check=True).stdout
    return {e.lower(): l.rpartition(':')[0] for l in out.splitlines() for e in l.rpartition(':')[2].split(',')}


def main():
    config = open(BAT + '/config').read()
    if BEGIN in config:
        config = config[:config.index(BEGIN)].rstrip('\n') + '\n' + config[config.index(END) + len(END):].lstrip('\n')
    # start from bat's own languages, so that what we generated last time does not count as "bat has it"
    shutil.rmtree(OUT, ignore_errors=True)
    subprocess.run(['bat', 'cache', '--build'], check=True, stdout=subprocess.DEVNULL)
    known = bat_languages()
    wild = {k: v for k, v in known.items() if '*' in k and k.split('/')[-1] != '*'}

    def bat_lang(g):
        """The bat language that already handles this glob, if any."""
        base = g.lower().split('/')[-1]
        base = base[:-1] if len(base) > 1 and base.endswith('*') else base      # micro regex without a final $
        ext = base.lstrip('*').lstrip('.')
        hit = known.get(base) or known.get(base.lstrip('*')) or known.get(ext)
        if hit or '*' in ext or '?' in ext:
            return hit
        name = base.replace('*', 'x')
        return next((v for k, v in wild.items() if fnmatch.fnmatch(name, k.split('/')[-1])), None)

    lib = embedded()
    own = {}
    for f in sorted(os.listdir(MICRO + '/syntax')):
        if f.endswith('.yaml'):
            d = yaml.safe_load(open(f'{MICRO}/syntax/{f}'))
            own[d['filetype']] = d
    lib.update(own)

    os.makedirs(OUT)
    maps, names, lent = [], {}, []
    for ft, d in sorted(lib.items(), key=lambda i: i[0] not in FLAT):
        fn = (d.get('detect') or {}).get('filename') or ''
        if ft in SKIP or not fn:
            continue
        gl = expand(fn)
        if ft in FLAT:
            gl = [g for g in gl if not bat_lang(g)]
        elif ft not in own:
            hits = [bat_lang(g) for g in gl]
            best = max(set(hits) - {None}, key=hits.count, default=None)
            gl = [g for g, h in zip(gl, hits) if not h]
            same = best and re.sub(r'\W', '', ft.lower())[:4] in re.sub(r'\W', '', best.lower())
            if best and (same or hits.count(best) * 2 >= len(hits)):
                # bat has this language: only lend it the file names it does not know
                lent.append(f'{ft}->{best}:{len(gl)}')
                maps += [(g, best, False) for g in gl if not g.endswith('*')]
                continue
            if not gl:
                continue
        conv = Converter(ft, lib)
        main_rules = EXTRA.get(ft, []) + conv.rules(d['rules'])
        name = f'{ft} (micro)'
        syn = {'name': name, 'scope': 'source.micro-' + re.sub(r'\W+', '-', ft.lower()), 'file_extensions': []}
        header = (d['detect'].get('header') or d['detect'].get('signature')) if ft in own else None
        if header:
            syn['first_line_match'] = onig(header)
        syn['contexts'] = {'main': main_rules, **conv.contexts}
        with open(f'{OUT}/{re.sub(r"[^A-Za-z0-9_-]+", "_", ft)}.sublime-syntax', 'w') as f:
            f.write('%YAML 1.2\n---\n')
            yaml.safe_dump(syn, f, sort_keys=False, width=10**6, allow_unicode=True)
        names[ft] = name
        maps += [(g, name, ft in own) for g in gl]

    raw = open(MICRO + '/settings.json').read()
    first, dropped = [], []
    for g, ft in re.findall(r'^\s*"([^"]+)":\s*\{\s*"filetype":\s*"([^"]+)"\s*\}', raw, re.M):
        target = names.get(ft) or BAT_NAMES.get(ft)
        if not target:
            dropped.append((g, ft)); continue
        for b in braces(g):
            if b.startswith('*/'):       # micro's * also crosses /
                head, _, tail = b[2:].rpartition('/')
                b = '**/' + (head + '/' if head else '') + ('**/' if tail.startswith('*') and head else '') + tail
            first.append((b, target, True))
    lines = [BEGIN]
    order = first + sorted(maps, key=lambda m: not m[2])
    taken = set()
    for g, name, _ in order:
        if g.lower() not in taken:
            taken.add(g.lower())
            lines.insert(1, f'--map-syntax="{g}:{name}"')     # bat: the last match wins, so highest priority goes last
    lines.append(END)
    # hand-written mappings for types that now have a real grammar are superseded
    with open(BAT + '/config', 'w') as f:
        f.write(config.rstrip('\n') + '\n\n' + '\n'.join(lines) + '\n')
    subprocess.run(['bat', 'cache', '--build'], check=True, stdout=subprocess.DEVNULL)
    print(f'{len(names)} languages from micro ({len(own)} custom), {len(lines) - 2} file patterns')
    print('added:', ', '.join(sorted(names)))
    print('kept bat grammar for:', ', '.join(lent))
    if dropped:
        print('no bat language for:', dropped)


main()
