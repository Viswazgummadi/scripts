// SPDX-License-Identifier: GPL-3.0-or-later
// Goldengate: one place for everything this setup is made of.
//   goldengate [page]      page: dock, bar, launcher, sidebar, quick, windows, lock, terminal, look,
//                          shortcuts, extensions, backup
import Gdk from 'gi://Gdk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';
import {Window} from './src/window.js';

GLib.set_prgname('io.github.viswazgummadi.Goldengate');
GLib.set_application_name('Goldengate');

const app = new Adw.Application({
    application_id: 'io.github.viswazgummadi.Goldengate',
    flags: Gio.ApplicationFlags.HANDLES_COMMAND_LINE,
});
let opening = null, ui = null;

async function open(page) {
    opening ??= Window.create(app).then(made => {
        ui = made;
        ui.window.connect('destroy', () => {
            opening = ui = null;
        });
    });
    await opening;
    if (page)
        ui.go(page, ui.window.get_mapped());
    const first = !ui.window.get_mapped();
    ui.window.present();
    if (first)
        ui.window.set_focus(null); // no ring at the start; typing goes to the search anyway
}

app.connect('startup', () => {
    // run from the repo, the icon is not installed yet
    Gtk.IconTheme.get_for_display(Gdk.Display.get_default())
        .add_search_path(Gio.File.new_for_uri(import.meta.url).get_parent().get_child('data').get_child('icons').get_path());
});
app.connect('command-line', (a, line) => {
    const page = line.get_arguments().slice(1).find(arg => !arg.startsWith('-')) ?? null;
    app.hold();
    open(page).catch(e => {
        logError(e, 'goldengate could not open');
        app.quit();
    }).finally(() => app.release());
    return 0;
});
globalThis.goldengate = {get ui() {
    return ui;
}}; // for tests/look.js

if (GLib.getenv('GOLDENGATE_TEST'))
    await import(GLib.getenv('GOLDENGATE_TEST'));
System.exit(await app.runAsync([System.programInvocationName, ...ARGV]));
