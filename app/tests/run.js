// SPDX-License-Identifier: GPL-3.0-or-later
// gjs -m tests/run.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const TMP = GLib.dir_make_tmp('goldengate-test-XXXXXX');
GLib.setenv('XDG_CONFIG_HOME', TMP, true);
const U = await import('../src/util.js');
const {JsonStore, KittyStore, MicroStore, LengthStore} = await import('../src/stores.js');
const {History} = await import('../src/history.js');
const Pending = await import('../src/pending.js');
const A = await import('../src/arrange.js');
const Control = await import('../../lucent/extensions/control/core/blocks.js');
const Bar = await import('../../lucent/extensions/tiles/bar.js');
const Tiles = await import('../../lucent/extensions/control/core/tiles.js');

let failed = 0, count = 0;
const eq = (a, b, what) => {
    count++;
    if (JSON.stringify(a) !== JSON.stringify(b)) {
        failed++;
        print(`FAIL ${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
    }
};
const ok = (v, what) => eq(Boolean(v), true, what);
const put = (name, text) => (GLib.file_set_contents(`${TMP}/${name}`, text), `${TMP}/${name}`);
const cat = name => new TextDecoder().decode(GLib.file_get_contents(`${TMP}/${name}`)[1]);
const wait = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (r(), GLib.SOURCE_REMOVE)));

// util
eq(U.setPath({a: 1}, 'a.b', 2), {a: {b: 2}}, 'setPath replaces a scalar in the way');
eq(U.snap(1.2500001, {min: 1, max: 2.5, step: 0.05}), 1.25, 'snap');
eq(U.snap(99, {min: 0, max: 80, step: 2}), 80, 'snap clamps');
const range = {kind: 'range', min: 0, max: 10}, choice = {kind: 'choice', choices: [['a', 'A'], ['b', 'B']]};
eq(U.coerce(range, 'junk', 4), 4, 'bad number falls back');
eq(U.coerce(range, 400, 4), 10, 'big number clamps');
eq(U.coerce(range, null, undefined), 0, 'nothing at all');
eq(U.coerce(choice, 'zzz', 'b'), 'b', 'unknown choice falls back');
eq(U.coerce({kind: 'toggle'}, 'yes', true), true, 'toggle junk falls back');
const conf = '# font_size 9\nfont_size        11.0\nmap ctrl+v x\nfont_size 12\n';
eq(U.confGet(conf, 'font_size'), '12', 'last conf line wins');
eq(U.confSet(conf, 'font_size', 13), '# font_size 9\nfont_size        11.0\nmap ctrl+v x\nfont_size 13\n', 'confSet touches one value');
eq(U.confSet('a 1', 'b', 2), 'a 1\nb 2\n', 'confSet appends');
const mic = '{\n    // "colorscheme": "old"\n    "colorscheme": "gg-gnome",    // others\n    "mouse": true\n}\n';
eq(U.jsoncGet(mic, 'colorscheme'), 'gg-gnome', 'jsoncGet skips comments');
eq(U.jsoncSet(mic, 'colorscheme', 'x'), mic.replace('"gg-gnome"', '"x"'), 'jsoncSet');
eq(JSON.parse(U.jsoncSet('{}', 'k', 'v')), {k: 'v'}, 'jsoncSet into an empty block');
eq(JSON.parse(U.jsoncSet('{"a": 1}', 'k', 'v')), {k: 'v', a: 1}, 'jsoncSet adds');
ok(U.contrast(U.accentFill([1, 0.9, 0.2]), [1, 1, 1]) >= 4.5, 'accent readable');
ok(U.score('magnif', {label: 'Magnification'}) > 0, 'prefix');
ok(U.score('magnifcation', {label: 'Magnification'}) > 0, 'one letter missing');
ok(U.score('dock size', {label: 'Icon size', part: 'Dock'}) > U.score('dock size', {label: 'Alt+Tab icon size', part: 'Windows', hint: 'dock'}), 'name and page beat hint');
eq(U.score('dock zebra', {label: 'Dock'}), 0, 'every word counts');
eq(U.swell(0, 1.25, 2.5), 1.25, 'swell under the pointer');
eq(U.swell(3, 1.25, 2.5), 1, 'swell out of reach');
const desk = {w: 2560, h: 1440};
eq(U.camera(null, desk, 800, 450), {x: 1280, y: 720, scale: 0.3125}, 'whole desktop');
const cam = U.camera({x: 900, y: 1340, w: 760, h: 100}, desk, 760, 428);
eq([cam.scale, cam.y], [1, 1440 - 214], 'camera stays on the desktop');
eq(U.camera({x: 0, y: 0, w: 10, h: 10}, {w: 1080, h: 1920}, 760, 428, 0.1).x, 540, 'portrait monitor');

// boards
eq([A.COLUMNS, A.SIZES, A.SHAPES], [Tiles.COLUMNS, Tiles.SIZES, Tiles.SHAPES], 'the app and Lucent Control mean the same sizes and shapes');
let seed = 7;
const dice = n => (seed = (seed * 16807) % 2147483647) % n;
for (let round = 0; round < 40; round++) {
    const list = Array.from({length: dice(12)}, (_, i) => ({id: `t${i}`, key: `t${i}`, span: [1, 2, 4][dice(3)], height: 60}));
    const mine = A.flow(list, {x: 10, y: 10, width: 350, height: 60});
    const real = Control.layout({width: 370, pad: 10, gap: 12, rowGap: 8, colGap: 8, columns: 4, tiles: list}).items;
    ok(list.every(({id}) => Math.abs(mine.rects[id].x - real[id].x) < 1.01 && mine.rects[id].y === real[id].y && Math.abs(mine.rects[id].w - real[id].width) < 1.01), `board and Quick Settings agree (${round})`);
    const again = A.flow(mine.order.map(id => list.find(t => t.id === id)), {x: 10, y: 10, width: 350, height: 60});
    eq([again.order, again.rects], [mine.order, Object.fromEntries(mine.order.map(id => [id, mine.rects[id]]))], 'reading order draws the same');
    if (list.length) { // held right over any tile's place, it goes exactly there
        const lists = {a: mine.order, b: []}, held = mine.order[dice(list.length)];
        const rectOf = l => A.flow(l.a.map(id => list.find(t => t.id === id)), {width: 350, height: 60}).rects[held];
        const goal = A.placed(lists, held, 'a', dice(list.length)), r = rectOf(goal);
        const got = rectOf(A.placed(lists, held, 'a', A.nearestPlace(lists, held, ['a'], rectOf, r.x + r.w / 2, r.y + r.h / 2).index));
        eq([got.x, got.y], [r.x, r.y], 'nearest place');
    }
}
eq(A.ZONES, Bar.ZONES, 'the same sides');
for (let round = 0; round < 40; round++) {
    const deal = names => names.reduce((o, n) => (o[A.ZONES[dice(4)]].push(n), o), {left: [], center: [], right: [], tray: []});
    const is = deal(['a', 'b', 'c', 'd', 'e']), chosen = deal(['c', 'a', 'x', 'e', 'y']);
    eq(A.arrangeBar(is, chosen), Bar.arrange(is, Bar.wanted(chosen)), `board and top bar agree (${round})`);
}
const column = l => (l.b.includes('x') ? {x: 0, y: 500, w: 100, h: 40} : {x: 0, y: l.a.indexOf('x') * 50, w: 100, h: 40});
const col = {a: ['x', 'y', 'z'], b: []};
eq(A.nearestPlace(col, 'x', ['a', 'b'], column, 50, 47, {zone: 'a', index: 0}), {zone: 'a', index: 0}, 'no flicker on a border');
eq(A.nearestPlace(col, 'x', ['a', 'b'], column, 50, 60, {zone: 'a', index: 0}), {zone: 'a', index: 1}, 'past it, it moves');
eq(A.nearestPlace(col, 'x', ['a', 'b'], column, 50, 480), {zone: 'b', index: 0}, 'into the tray');
eq(A.nearestPlace(col, 'x', ['a'], column, 50, 480), {zone: 'a', index: 2}, 'only where it may go');
eq(col, {a: ['x', 'y', 'z'], b: []}, 'trying places changes nothing');
eq(A.nearestSize([{value: 's', extent: 60}, {value: 'm', extent: 140}], 95).value, 's', 'nearest size');
ok(A.rubber(500, 0, 300) > 300 && A.rubber(5000, 0, 300) < 330 && A.rubber(120, 0, 300) === 120, 'a pull past the end gives a little');
eq(A.weave(['a', 'x', 'b', 'c', 'y'], ['c', 'a', 'b'], ['x', 'y']), ['c', 'y', 'a', 'x', 'b'], 'tiles that are not here keep their place');
eq(A.weave(['x', 'a'], ['a', 'n'], ['x']), ['x', 'a', 'n'], 'also at the start');
eq(A.weave(['x'], [], ['x']), ['x'], 'and alone');
const {findIcons} = await import('../src/iconpicker.js');
eq(findIcons(['media-start-symbolic', 'non-starred-symbolic', 'starred', 'starred-symbolic', 'x-star-symbolic'], 'star', true), ['starred-symbolic', 'x-star-symbolic', 'media-start-symbolic', 'non-starred-symbolic'], 'icon search');
for (const fps of [30, 60, 144]) {
    const s = new A.Spring(0);
    s.to = 100;
    let n = 0, most = 0;
    while (s.step(1 / fps) && n < 1000)
        most = Math.max(most, s.v), n++;
    ok(s.v === 100 && n / fps < 0.75 && most < 102, `a spring settles at ${fps} fps (${(n / fps).toFixed(2)} s, ${most.toFixed(1)})`);
}

// files
const j = new JsonStore(put('a.json', '{"_help": ["x"], "glass": {"blur": 4}, "mine": [1]}'), {glass: {blur: 18, tint: 0.3}, on: true});
eq([j.get('glass.blur'), j.get('glass.tint'), j.get('on')], [4, 0.3, true], 'defaults under the file');
j.set('glass.tint', 0.5);
eq(j.get('glass.tint'), 0.5, 'a change shows before it is written');
put('a.json', '{"_help": ["x"], "glass": {"blur": 9}, "mine": [1, 2]}'); // someone else saves meanwhile
j.flush();
eq(JSON.parse(cat('a.json')), {_help: ['x'], glass: {blur: 9, tint: 0.5}, mine: [1, 2]}, 'both edits survive');
put('a.json', '{"broken": ');
await wait(400);
ok(j.problem, 'a mistake is noticed');
j.set('on', false);
j.flush();
eq(cat('a.json'), '{"broken": ', 'a broken file is not touched');
put('a.json', '{"on": false}');
await wait(400);
eq([j.problem, j.get('on')], [null, false], 'and works again once mended');
j.set('on', true);
put('a.json', 'nonsense');
j.flush();
eq([cat('a.json'), Boolean(j.problem)], ['nonsense', true], 'broken between change and write');
const fresh = new JsonStore(`${TMP}/new/dir/c.json`, {a: 1, b: {c: 2}});
fresh.set('b.c', 3);
fresh.flush();
eq(JSON.parse(cat('new/dir/c.json')), {a: 1, b: {c: 3}}, 'a missing file and folder are made');
put('real.json', '{"a": 1}');
Gio.File.new_for_path(`${TMP}/link.json`).make_symbolic_link(`${TMP}/real.json`, null);
const link = new JsonStore(`${TMP}/link.json`);
link.set('a', 2);
link.flush();
eq([JSON.parse(cat('real.json')).a, GLib.file_test(`${TMP}/link.json`, GLib.FileTest.IS_SYMLINK)], [2, true], 'a link stays a link');
eq(new JsonStore(put('arr.json', '[1]')).problem !== null, true, 'a list is not settings');
const k = new KittyStore(put('kitty.conf', conf));
k.written = () => {};
k.set('font_size', '14');
k.flush();
eq(k.get('font_size'), '14', 'kitty');
const m = new MicroStore(put('m.json', mic));
m.set('colorscheme', 'gg-vscode');
m.flush();
ok(cat('m.json').includes('"gg-vscode",    // others'), 'micro comments stay');
const len = new LengthStore(`${TMP}/auto-unlock/length`);
len.set('length', 12);
len.flush();
eq([cat('auto-unlock/length'), Gio.File.new_for_path(`${TMP}/auto-unlock/length`).query_info('unix::mode', 0, null).get_attribute_uint32('unix::mode') & 0o777],
    ['12\n', 0o600], 'length is private');

// undo
let t = 0, v = 0;
const h = new History(() => t);
const change = n => {
    const old = v;
    v = n;
    h.push({id: 'v', undo: () => (v = old), redo: () => (v = n)});
};
change(1); change(2); t += 5e6; change(3);
h.undo();
eq(v, 2, 'undo');
h.undo();
eq(v, 0, 'a drag is one step');
h.redo();
eq(v, 2, 'redo the drag');
change(9);
eq(h.canRedo, false, 'a new change ends redo');
h.group('all', () => { change(10); t += 5e6; change(11); });
h.undo();
eq(v, 9, 'a group is one step');

// extensions
eq(Pending.merged(['a', 'b', 'c'], {on: ['d', 'a'], off: ['b']}), ['a', 'c', 'd'], 'merged list');
Pending.write({on: ['x'], off: []});
eq(Pending.read(), {on: ['x'], off: []}, 'queue is kept');
Pending.write({on: [], off: []});
eq(GLib.file_test(Pending.FILE, GLib.FileTest.EXISTS), false, 'an empty queue leaves no file');

Gio.Subprocess.new(['rm', '-rf', TMP], 0).wait(null);
print(`${count - failed}/${count} checks passed`);
System.exit(failed ? 1 : 0);
