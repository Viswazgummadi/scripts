// SPDX-License-Identifier: GPL-3.0-or-later
// Choose any icon of this computer's icon themes, or a picture of your own.
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {box, button, label} from './rows.js';
import {CONFIG} from './stores.js';

const HOME = GLib.get_home_dir();
export const OWN_ICONS = GLib.build_filenamev([CONFIG, 'lucent-control', 'icons']);
let names = null; // of the icon theme they were read from: {theme, all}

// The icons on disk. Those inside GTK itself are left out: GNOME Shell does not have them.
function iconNames() {
    const now = Gtk.IconTheme.get_for_display(Gdk.Display.get_default());
    if (names?.theme !== now.theme_name) {
        const disk = new Gtk.IconTheme({theme_name: now.theme_name, resource_path: []});
        names = {theme: now.theme_name, all: disk.get_icon_names().sort()};
    }
    return names.all;
}

// Every word typed is in the name; names that begin with the first come first, then those with it as a
// word of its own, then the rest.
export function findIcons(names, text, symbols) {
    const words = text.toLowerCase().split(/[\s-]+/).filter(Boolean);
    const rank = name => (!words.length || name.startsWith(words[0]) ? 0 : name.split(/[-_.]/).includes(words[0]) ? 1 : name.includes(`-${words[0]}`) ? 2 : 3);
    return names.filter(n => n.endsWith('-symbolic') === symbols && words.every(w => n.toLowerCase().includes(w)))
        .map(n => [rank(n.toLowerCase()), n]).sort(([a], [b]) => a - b).map(([, n]) => n);
}

// A picture is copied beside the settings, so it stays when the original goes, and is backed up with them.
function keep(file) {
    const info = file.query_info('standard::content-type,standard::size', Gio.FileQueryInfoFlags.NONE, null);
    if (!/^image\/(svg|png|jpeg|webp)/.test(info.get_content_type() ?? ''))
        throw new Error('an icon is an SVG, PNG, JPEG or WebP picture');
    if (info.get_size() > 4e6)
        throw new Error('that picture is larger than 4 MB');
    GLib.mkdir_with_parents(OWN_ICONS, 0o755);
    const [bytes] = file.load_bytes(null);
    const [, stem, end] = /^(.*?)((?:-symbolic)?\.[^.]+)$/.exec(file.get_basename()) ?? [null, file.get_basename(), ''];
    // the content is in the name: another picture called the same does not change the first
    const sum = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes).slice(0, 8);
    const to = GLib.build_filenamev([OWN_ICONS, `${stem.replace(/[^\w-]+/g, '-').slice(0, 40)}-${sum}${end}`]);
    if (!GLib.file_test(to, GLib.FileTest.EXISTS))
        file.copy(Gio.File.new_for_path(to), Gio.FileCopyFlags.NONE, null, null);
    return to.startsWith(`${HOME}/`) ? `~${to.slice(HOME.length)}` : to;
}

export function chooseIcon(app, title, now, onPick) {
    const shown = Gtk.StringList.new([]);
    const search = new Gtk.SearchEntry({placeholder_text: 'Search icons', css_classes: ['field'], hexpand: true, search_delay: 80});
    let symbols = true;
    const factory = new Gtk.SignalListItemFactory();
    factory.connect('setup', (f, item) => item.set_child(new Gtk.Image({pixel_size: 26, css_classes: ['pick']})));
    factory.connect('bind', (f, item) => {
        const name = item.get_item().get_string(), image = item.get_child();
        image.icon_name = name;
        image.tooltip_text = name.replace(/-symbolic$/, '').replace(/[-_.]/g, ' ');
        item.accessible_label = image.tooltip_text;
    });
    const grid = new Gtk.GridView({model: new Gtk.NoSelection({model: shown}), factory, min_columns: 5, max_columns: 9, single_click_activate: true, css_classes: ['icons']});
    const none = label('No icon by that name.', 'hint', {xalign: 0.5, vexpand: true, valign: Gtk.Align.CENTER});
    const pages = new Gtk.Stack({vexpand: true});
    pages.add_named(new Gtk.ScrolledWindow({child: grid, hscrollbar_policy: Gtk.PolicyType.NEVER}), 'grid');
    pages.add_named(none, 'none');
    const refilter = () => {
        shown.splice(0, shown.get_n_items(), findIcons(iconNames(), search.text, symbols));
        pages.visible_child_name = shown.get_n_items() ? 'grid' : 'none';
    };
    search.connect('search-changed', refilter);
    refilter();
    const done = icon => {
        dialog.close();
        onPick(icon);
    };
    grid.connect('activate', (g, i) => done(shown.get_item(i).get_string()));
    search.connect('activate', () => shown.get_n_items() && done(shown.get_item(0).get_string()));

    const kinds = new Gtk.Box({css_classes: ['choice'], homogeneous: true});
    const first = new Gtk.ToggleButton({label: 'Symbols', active: true}), second = new Gtk.ToggleButton({label: 'In colour', group: first});
    first.connect('toggled', () => {
        symbols = first.active;
        refilter();
    });
    kinds.append(first);
    kinds.append(second);
    const file = button('A picture of mine…', () => {
        const pictures = new Gtk.FileFilter({name: 'Icons'});
        ['image/svg+xml', 'image/png', 'image/jpeg', 'image/webp'].forEach(t => pictures.add_mime_type(t));
        const filters = new Gio.ListStore({item_type: Gtk.FileFilter});
        filters.append(pictures);
        new Gtk.FileDialog({title: 'Choose an icon', filters}).open(app.window, null, (d, r) => {
            let chosen;
            try {
                chosen = d.open_finish(r);
            } catch {
                return; // cancelled
            }
            try {
                done(keep(chosen));
            } catch (e) {
                app.toast(`The icon stays as it is: ${e.message}`);
            }
        });
    }, {icon: 'image-x-generic-symbolic'});
    const own = now ? button('Its own icon', () => done(null)) : null;
    const dialog = new Adw.Dialog({title, content_width: 480, content_height: 580, child: box(true, 10, [
        label(title, 'title', {xalign: 0.5}), search, kinds, pages, box(false, 8, [own, file], {halign: Gtk.Align.CENTER})], {css_classes: ['ask', 'picker']})});
    dialog.focus_widget = search;
    dialog.present(app.window);
    return dialog;
}
