// SPDX-License-Identifier: GPL-3.0-or-later
// Loaded by main.js when GOLDENGATE_TEST names this file: runs the steps in $GOLDENGATE_STEPS
// (a JS module exporting default async function(t)) against the open window.
import Gdk from 'gi://Gdk';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Gtk from 'gi://Gtk';

const OUT = GLib.getenv('GOLDENGATE_OUT');
const wait = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (r(), GLib.SOURCE_REMOVE)));
const t = {
    wait,
    get ui() {
        return globalThis.goldengate.ui;
    },
    // (while something is still being laid out there is no picture: the next frame has one)
    async shot(name) {
        const w = this.ui.window, paint = new Gtk.WidgetPaintable({widget: w});
        let node = null;
        for (let i = 0; i < 50 && !node; i++) {
            const s = new Gtk.Snapshot();
            paint.snapshot(s, w.get_width(), w.get_height());
            node = s.to_node();
            if (!node)
                await wait(7);
        }
        const texture = w.get_renderer().render_texture(node, new Graphene.Rect().init(0, 0, w.get_width(), w.get_height()));
        texture.save_to_png(`${OUT}/${name}.png`);
        print(`shot ${name} ${w.get_width()}x${w.get_height()}`);
    },
    find(test, from = this.ui.window) {
        for (let c = from.get_first_child(); c; c = c.get_next_sibling()) {
            const hit = test(c) ? c : this.find(test, c);
            if (hit)
                return hit;
        }
        return null;
    },
    key(target, val, state = 0) {
        return target._searchKey(val, state);
    },
    Gdk, GLib, Gtk,
};
(async () => {
    for (let i = 0; i < 100 && !t.ui?.window.get_mapped(); i++)
        await wait(100);
    await wait(900);
    try {
        await (await import(GLib.getenv('GOLDENGATE_STEPS'))).default(t);
        print('steps done');
    } catch (e) {
        print(`STEP FAILED ${e}\n${e.stack}`);
    }
    t.ui?.window.close();
})();
