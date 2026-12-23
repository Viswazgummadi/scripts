// SPDX-License-Identifier: GPL-3.0-or-later
// What the panel beside the miniature shows for each part. app: the Window (its model, extensions,
// keys, repo, toast(), go()).
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Gtk from 'gi://Gtk';
import {STATE, isMine} from './shell.js';
import {allowed, caps, normal} from './keys.js';
import {PARTS, UUID, partOf} from './model.js';
import {chooseIcon} from './iconpicker.js';
import {barBoard, changeLook, isButton, itemName, lookOf, quickBoard, sidebarBoard, whyNot} from './plans.js';
import {box, button, label, picker, settingRows} from './rows.js';
import {iconFor} from './stage.js';
import {CONFIG} from './stores.js';
import {ago} from './util.js';

// Rebuild `into` whenever `source` says something changed, while it is on screen.
function live(into, sources, build) {
    let stops = [], queued = 0;
    const draw = () => {
        const focus = into.get_root()?.get_focus?.();
        const had = focus && focus.is_ancestor(into) ? focus.get_name() : null;
        for (let c = into.get_first_child(); c; c = into.get_first_child())
            into.remove(c);
        build(into);
        if (had?.startsWith('keep-'))
            find(into, had)?.grab_focus(); // the button just pressed keeps the focus
    };
    const soon = () => {
        queued ||= GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            queued = 0;
            if (into.get_realized())
                draw();
            return GLib.SOURCE_REMOVE;
        });
    };
    into.connect('realize', () => {
        stops = sources.map(s => s.on(soon));
        draw();
    });
    into.connect('unrealize', () => {
        stops.forEach(stop => stop());
        stops = [];
    });
    return into;
}

function find(widget, name) {
    for (let c = widget.get_first_child(); c; c = c.get_next_sibling()) {
        const hit = c.get_name() === name ? c : find(c, name);
        if (hit)
            return hit;
    }
    return null;
}

function note(text, actions = [], css = '') {
    return box(true, 10, [label(text), actions.length ? box(false, 8, actions) : null], {css_classes: ['note', ...css.split(' ').filter(Boolean)]});
}

const nameOf = (app, uuid) => app.extensions.get(uuid)?.name ?? uuid.split('@')[0].split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
const short = path => path.replace(GLib.get_home_dir(), '~');

function openFile(app, path) {
    try {
        Gio.AppInfo.launch_default_for_uri(GLib.filename_to_uri(path, null), app.window.get_display().get_app_launch_context());
    } catch (e) {
        app.toast(`Could not open ${short(path)}: ${e.message}`);
    }
}

async function openPrefs(app, uuid) {
    try {
        await app.extensions.openPrefs(uuid);
    } catch (e) {
        app.toast(`Could not open its own window: ${e.message}`);
    }
}

function queue(app, uuid, on) {
    try {
        app.extensions.want(uuid, on);
    } catch (e) {
        app.toast(`Could not keep that: ${e.message}`);
    }
}

function logOut(app) {
    try {
        app.model.flush();
        Gio.Subprocess.new(['gnome-session-quit', '--logout'], Gio.SubprocessFlags.NONE); // asks first
    } catch (e) {
        app.toast(e.message);
    }
}

function problemNotes(app, files = null) {
    return app.model.problems.filter(p => !files || files.includes(p.file)).map(p =>
        note(`${short(p.file)} has a mistake in it, so it is left alone until you mend it.\n${p.message}`,
            [button('Open the file', () => openFile(app, p.file))], 'warn'));
}

// ---- every part made of settings ----------------------------------------------------------------------
function settingsPage(app, part) {
    const {model, extensions} = app;
    const settings = model.in(part.id);
    const page = box(true, 0);
    page.append(live(box(true, 8), [extensions, model], into => {
        const stores = new Set(settings.map(s => s.store.path).filter(Boolean));
        problemNotes(app, [...stores]).forEach(n => into.append(n));
        if (extensions.allOff) {
            into.append(note('GNOME has switched every extension off, usually after a crash.', [button('Turn them on', () => extensions.turnAllOn(), {css: 'pill main'})], 'warn'));
            return;
        }
        for (const uuid of part.uuids ?? []) {
            const name = nameOf(app, uuid);
            if (!extensions.installed(uuid)) {
                into.append(note(`${name} is not installed here, so its settings are missing below. Run “./\u2060install” in the Goldengate repo to add it.`));
            } else if (extensions.queued(uuid)) {
                into.append(note(`${name} turns ${extensions.wanted(uuid) ? 'on' : 'off'} the next time you log in.`, [
                    button('Keep it as it is', () => queue(app, uuid, !extensions.wanted(uuid))), button('Log out…', () => logOut(app))]));
            } else if (!extensions.running(uuid)) {
                const e = extensions.get(uuid);
                into.append(note(e?.state === STATE.ERROR ? `${name} stopped with an error:\n${e.error}` :
                    e?.state === STATE.OUT_OF_DATE ? `${name} does not support this version of GNOME.` :
                        `${name} is off. You can still change its settings; they show once it is on.`,
                e && !e.on ? [button('Turn it on at the next login', () => queue(app, uuid, true))] : []));
            }
        }
    }));
    if (part.id === 'quick' && extensions.installed(UUID.control))
        page.append(quickArranger(app));
    if (part.id === 'bar' && extensions.installed(UUID.tiles))
        page.append(barArranger(app));
    if (part.id === 'sidebar' && extensions.installed(UUID.shelf))
        page.append(sidebarArranger(app));
    page.append(settingRows(model, settings.filter(s => !s.board && s.kind !== 'data')));
    const more = (part.uuids ?? []).filter(u => u === UUID.launcher || u === UUID.shelf || u === UUID.tiles || u === UUID.lamp || u === UUID.dash);
    const files = {
        launcher: ['Web shortcuts, quick keys and projects', GLib.build_filenamev([CONFIG, 'lucent-launcher', 'config.json'])],
        lock: ['The quotes', GLib.build_filenamev([CONFIG, 'lockscreen-extras', 'quotes.json'])],
        terminal: ['Everything else in kitty.conf', GLib.build_filenamev([CONFIG, 'kitty', 'kitty.conf'])],
        bar: ['Everything else about the bar’s tiles', GLib.build_filenamev([CONFIG, 'lucent-tiles', 'layout.json'])],
    }[part.id];
    if (part.id === 'lock' && app.extensions.installed(UUID.unlock))
        page.append(countPassword(app));
    const links = [];
    if (files && GLib.file_test(files[1], GLib.FileTest.EXISTS))
        links.push(link(files[0], short(files[1]), () => openFile(app, files[1])));
    for (const uuid of more) {
        if (app.extensions.get(uuid)?.prefs)
            links.push(link(`All of ${nameOf(app, uuid)}’s settings`, 'Opens its own window', () => openPrefs(app, uuid)));
    }
    if (links.length) {
        page.append(label('More', 'group'));
        links.forEach(l => page.append(l));
    }
    return page;
}

function link(title, under, onClick) {
    const b = new Gtk.Button({css_classes: ['link'], child: box(false, 10, [
        box(true, 0, [label(title, 'name'), label(under, 'hint', {ellipsize: /^[~/]/.test(under) ? 2 : 3, wrap: false})], {hexpand: true}),
        new Gtk.Image({icon_name: 'go-next-symbolic'})])});
    b.connect('clicked', onClick);
    return b;
}

// The board; clicking one on it opens what else can be changed about it, right there.
function quickArranger(app) {
    const {model} = app, board = quickBoard(app);
    const look = id => lookOf(model, id), change = (id, what) => model.set('quick.look', changeLook(model.saved('quick.look'), id, what));
    const chosen = {on: f => {
        const id = board.connect('chosen', () => f());
        return () => board.disconnect(id);
    }};
    const card = live(box(true, 0, [], {css_classes: ['one']}), [model.stores.control, model.quickNow, chosen], into => {
        const id = board.chosen;
        if (!id)
            return;
        const {icon, usual, ownShape} = look(id);
        if (!isButton(id) && !model.hasTile(id)) {
            into.append(box(false, 8, [new Gtk.Image({paintable: iconFor(board, icon, usual, 24), pixel_size: 24}), label(itemName(id), 'name', {hexpand: true})]));
            into.append(label(whyNot(id), 'hint', {margin_top: 8, max_width_chars: 34}));
            return;
        }
        into.append(box(false, 8, [new Gtk.Image({paintable: iconFor(board, icon, usual, 24), pixel_size: 24}), label(itemName(id), 'name', {hexpand: true}),
            button('Hide', () => board.putAway(id), {css: 'pill quiet'})]));
        if (!isButton(id))
            into.append(picker('Size', [['small', 'Small'], ['medium', 'Medium'], ['wide', 'Wide']], board.sizeOf(id), v => board.resize(id, v)));
        into.append(picker('Shape', [['', 'As the rest'], ['circle', 'Circle'], ['soft', 'Soft'], ['square', 'Square']], ownShape ?? '', v => change(id, {shape: v || null})));
        const pick = button('Another icon…', () => {
            pop.popdown();
            chooseIcon(app, `Icon for ${itemName(id)}`, icon, next => change(id, {icon: next}));
        }, {css: 'pill quiet'});
        into.append(box(false, 8, [pick, icon ? button('Its own icon', () => change(id, {icon: null}), {css: 'pill quiet'}) : null], {margin_top: 10}));
        if (icon)
            into.append(label('This icon stays the same whatever the tile is doing.', 'hint', {margin_top: 8, max_width_chars: 34}));
        else if (!isButton(id) && board.sizeOf(id) === 'small')
            into.append(label('Small tiles switch with a click. Hold one to open its page in Settings.', 'hint', {margin_top: 8, max_width_chars: 34}));
    });
    const holder = box(true, 0, [label('Drag to move. Pull the right edge to resize. Click for shape and icon.', 'hint', {margin_bottom: 10}), board], {margin_bottom: 6});
    const pop = new Gtk.Popover({child: card, position: Gtk.PositionType.BOTTOM, width_request: 312});
    pop.set_parent(holder);
    const point = () => {
        const at = board.chosen && board.placeOf(board.chosen);
        const [ok, origin] = at ? board.compute_point(holder, new Graphene.Point({x: at.x, y: at.y})) : [false];
        if (ok)
            pop.set_pointing_to(new Gdk.Rectangle({x: origin.x, y: origin.y, width: at.w, height: at.h}));
        return ok;
    };
    board.connect('chosen', () => (point() ? pop.popup() : pop.popdown()));
    board.connect('placed', () => pop.visible && point());
    pop.connect('closed', () => board.choose(null));
    holder.connect('unrealize', () => pop.popdown());
    return holder;
}

function barArranger(app) {
    return box(true, 0, [label('Drag anything to where you want it on the bar.', 'hint', {margin_bottom: 10}), barBoard(app)], {margin_bottom: 6});
}

function sidebarArranger(app) {
    return box(true, 0, [label('Drag to move. Pull the bottom edge to resize.', 'hint', {margin_bottom: 10}), sidebarBoard(app),
        label('The player and the downloads show only while there is something in them.', 'hint', {margin_top: 8, margin_bottom: 4})]);
}

function countPassword(app) {
    const entry = new Gtk.PasswordEntry({placeholder_text: 'Type it here and press Enter', show_peek_icon: true, css_classes: ['field']});
    entry.update_property([Gtk.AccessibleProperty.LABEL], ['Count my password']);
    entry.connect('activate', () => {
        const n = [...entry.text].length;
        entry.text = '';
        if (n) {
            app.model.settings.get('lock.length').set(n);
            app.toast(n > 40 ? 'That is longer than 40 characters; use Auto Unlock’s own window' : 'Counted. Only the number was kept.');
        }
    });
    return box(true, 6, [label('Or let me count your password', 'name'), entry, label('It is counted and cleared at once, never stored.', 'hint')], {css_classes: ['row']});
}

// ---- look ------------------------------------------------------------------------------------------------
const ACCENTS = [['blue', '#3584e4'], ['teal', '#2190a4'], ['green', '#3a944a'], ['yellow', '#c88800'], ['orange', '#ed5b00'],
    ['red', '#e62d42'], ['pink', '#d56199'], ['purple', '#9141ac'], ['slate', '#6f8396']];

function filesIn(folder) {
    try {
        const dir = GLib.Dir.open(folder, 0), names = [];
        for (let n = dir.read_name(); n; n = dir.read_name())
            names.push(n);
        dir.close();
        return names;
    } catch {
        return []; // no folder yet
    }
}

let wallpapers = 0; // each change keeps its own two pictures, so undoing several goes back one at a time

export function setWallpaper(app, file) {
    // read before anything is replaced: only a picture that opens here is taken
    file.query_info_async('standard::size', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, (f, r) => {
        try {
            const size = f.query_info_finish(r).get_size();
            if (size > 200e6)
                throw new Error('that file is larger than 200 MB');
            const path = f.get_path();
            if (!path || !GdkPixbuf.Pixbuf.get_file_info(path)[0])
                throw new Error('that is not a picture GNOME can show');
            const target = GLib.build_filenamev([CONFIG, 'background']); // where ./capture looks for it
            const keep = GLib.build_filenamev([GLib.get_user_state_dir(), 'goldengate', 'wallpapers']);
            if (!wallpapers++) { // those of the last time are past undoing
                for (const name of filesIn(keep))
                    GLib.unlink(GLib.build_filenamev([keep, name]));
            }
            GLib.mkdir_with_parents(keep, 0o755);
            const store = app.model.stores.background, uri = GLib.filename_to_uri(target, null);
            const before = {light: store.get('picture-uri'), dark: store.get('picture-uri-dark'), options: store.get('picture-options')};
            const old = GLib.build_filenamev([keep, `${wallpapers}-before`]), now = GLib.build_filenamev([keep, `${wallpapers}-after`]);
            const copy = (from, to) => {
                Gio.File.new_for_path(from).copy(Gio.File.new_for_path(`${to}.new`), Gio.FileCopyFlags.OVERWRITE, null, null);
                GLib.rename(`${to}.new`, to);
            };
            const had = GLib.file_test(target, GLib.FileTest.EXISTS);
            copy(path, now);
            if (had)
                copy(target, old);
            const use = () => {
                copy(now, target);
                store.set('picture-uri', uri);
                store.set('picture-uri-dark', uri);
                if (store.get('picture-options') === 'none')
                    store.set('picture-options', 'zoom');
                app.wallpaper.load();
            };
            use();
            app.history.push({id: null, label: 'Wallpaper', redo: use, undo: () => {
                if (had)
                    copy(old, target);
                store.set('picture-uri', before.light);
                store.set('picture-uri-dark', before.dark);
                store.set('picture-options', before.options);
                app.wallpaper.load();
            }});
        } catch (e) {
            app.toast(`The wallpaper stays as it is: ${e.message}`);
        }
    });
}

function lookPage(app) {
    const page = box(true, 0);
    const store = app.model.stores.interface;
    page.append(button('Choose a wallpaper…', () => {
        const images = new Gtk.FileFilter({name: 'Pictures'});
        images.add_mime_type('image/*');
        const filters = new Gio.ListStore({item_type: Gtk.FileFilter});
        filters.append(images);
        const dialog = new Gtk.FileDialog({title: 'Choose a wallpaper', filters});
        const pictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES);
        if (pictures)
            dialog.initial_folder = Gio.File.new_for_path(pictures);
        dialog.open(app.window, null, (d, r) => {
            try {
                setWallpaper(app, d.open_finish(r));
            } catch {} // cancelled
        });
    }, {css: 'pill wide', icon: 'image-x-generic-symbolic'}));
    page.append(label('Or drop a picture on the miniature.', 'hint', {margin_top: 6, margin_bottom: 6}));
    if (store.has('accent-color')) {
        page.append(label('Accent colour', 'group'));
        page.append(live(new Adw.WrapBox({child_spacing: 8, line_spacing: 8}), [store], into => {
            const now = store.get('accent-color');
            for (const [id, colour] of ACCENTS) {
                const b = new Gtk.Button({css_classes: ['swatch', `accent-${id}`, ...(id === now ? ['on'] : [])], tooltip_text: id[0].toUpperCase() + id.slice(1), name: `keep-${id}`,
                    child: new Gtk.Image({icon_name: 'object-select-symbolic', opacity: id === now ? 1 : 0})});
                b.update_property([Gtk.AccessibleProperty.LABEL], [id === now ? `${id}, in use` : id]);
                b.connect('clicked', () => {
                    if (id === now)
                        return;
                    store.set('accent-color', id);
                    app.history.push({id: 'accent', label: 'Accent colour', undo: () => store.set('accent-color', now), redo: () => store.set('accent-color', id)});
                });
                into.append(b);
            }
        }));
        page.append(label('', 'gap'));
    }
    page.append(settingRows(app.model, app.model.in('look')));
    return page;
}
export const accentCss = ACCENTS.map(([id, c]) => `.swatch.accent-${id} { background: ${c}; }`).join('\n');

// ---- shortcuts ---------------------------------------------------------------------------------------------
export function keycaps(accel) {
    const keys = caps(accel);
    return keys.length ? box(false, 4, keys.map(k => new Gtk.Label({label: k, css_classes: ['key']})), {valign: Gtk.Align.CENTER}) : label('not set', 'hint');
}

function shortcutsPage(app) {
    const source = {on: f => {
        const stops = app.keys.list.map(i => i.on(f));
        return () => stops.forEach(s => s());
    }};
    return live(box(true, 0), [source], into => {
        app.keys.list.forEach((item, i) => {
            const accel = item.get();
            const b = new Gtk.Button({css_classes: ['link'], name: `keep-key-${i}`, child: box(false, 10, [label(item.label, 'name', {hexpand: true}), keycaps(accel)])});
            b.update_property([Gtk.AccessibleProperty.LABEL], [`${item.label}: ${caps(accel).join(' ') || 'not set'}`]);
            b.connect('clicked', () => askKeys(app, item));
            into.append(b);
        });
    });
}

function askKeys(app, item) {
    const shown = new Gtk.CenterBox({css_classes: ['asked'], center_widget: keycaps(item.get())});
    const said = label('Press the new keys. Esc keeps the old ones.', 'hint', {xalign: 0.5, justify: Gtk.Justification.CENTER});
    const set = button('Use these', () => {}, {css: 'pill main'});
    set.sensitive = false;
    const none = item.required ? null : button('Remove', () => {
        app.keys.set(item, '');
        dialog.close();
    });
    const content = box(true, 16, [label(item.label, 'title', {xalign: 0.5}), shown, said, box(false, 8, [none, set], {halign: Gtk.Align.CENTER})], {css_classes: ['ask']});
    const dialog = new Adw.Dialog({child: content, content_width: 400, title: item.label});
    let accel = null, owner = null;
    set.connect('clicked', () => {
        if (!accel || (owner && !owner.free))
            return;
        app.history.group(`${item.label} shortcut`, () => {
            owner?.free();
            app.keys.set(item, accel);
        });
        dialog.close();
    });
    const keys = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
    keys.connect('key-pressed', (c, keyval, code, state) => {
        const mods = state & Gtk.accelerator_get_default_mod_mask();
        if (!mods && keyval === Gdk.KEY_Escape) {
            dialog.close();
            return true;
        }
        if (!mods && [Gdk.KEY_Tab, Gdk.KEY_ISO_Left_Tab, Gdk.KEY_Return, Gdk.KEY_KP_Enter, Gdk.KEY_space].includes(keyval))
            return false; // the dialog's own buttons
        const event = c.get_current_event();
        if (event?.is_modifier?.())
            return true;
        // the key as printed on the keyboard, not what Shift makes of it (Shift+1 is not "exclam")
        const [found, base] = app.window.get_display().translate_key(code, 0, c.get_group());
        const key = found && mods & Gdk.ModifierType.SHIFT_MASK ? Gdk.keyval_to_lower(base) : Gdk.keyval_to_lower(keyval);
        accel = null;
        owner = null;
        set.label = 'Use these';
        if (!allowed(key, mods)) {
            said.label = 'Add Super, Ctrl or Alt, or that key would stop typing.';
            set.sensitive = false;
            return true;
        }
        const next = Gtk.accelerator_name(key, mods);
        shown.center_widget = keycaps(next);
        owner = normal(next) === normal(item.get()) ? null : app.keys.owner(next, item);
        accel = next;
        set.sensitive = !owner || Boolean(owner.free);
        said.label = !owner ? 'Free to use.' : owner.free ? `Now “${owner.label}”. Using it here takes it from there.` : `“${owner.label}” uses this. Change that one first.`;
        if (owner?.free)
            set.label = 'Use it here instead';
        return true;
    });
    content.add_controller(keys);
    // Super and Alt+Tab reach us only while GNOME lets this window have them
    const top = app.window.get_surface();
    dialog.connect('map', () => {
        app.window.is_active && top.inhibit_system_shortcuts?.(null);
        shown.set_focusable(true);
        shown.grab_focus();
    });
    dialog.connect('closed', () => top.restore_system_shortcuts?.());
    dialog.present(app.window);
}

// ---- extensions ----------------------------------------------------------------------------------------------
function extensionsPage(app) {
    const {extensions} = app;
    return live(box(true, 0), [extensions], into => {
        if (extensions.allOff)
            into.append(note('GNOME has switched every extension off, usually after a crash.', [button('Turn them on', () => extensions.turnAllOn(), {css: 'pill main'})], 'warn'));
        const waiting = extensions.queue;
        into.append(waiting.length
            ? note(`${waiting.length === 1 ? 'One change is' : `${waiting.length} changes are`} waiting for your next login.`, [button('Log out…', () => logOut(app), {css: 'pill main'})])
            : label('Switches here take effect at your next login. Changing them in a running desktop restarts the others, and has crashed it.', 'hint', {margin_bottom: 6}));
        const all = [...extensions.list.values()].sort((a, b) => a.name.localeCompare(b.name));
        for (const [title, list] of [['Yours', all.filter(e => isMine(e.uuid))], ['From others', all.filter(e => !isMine(e.uuid))]]) {
            if (!list.length)
                continue;
            into.append(label(title, 'group'));
            for (const e of list) {
                const state = extensions.queued(e.uuid) ? `${extensions.wanted(e.uuid) ? 'On' : 'Off'} at the next login`
                    : e.state === STATE.ERROR ? `Stopped: ${e.error.split('\n')[0]}` : e.state === STATE.OUT_OF_DATE ? 'Not for this version of GNOME' : null;
                const flip = new Gtk.Switch({active: extensions.wanted(e.uuid), valign: Gtk.Align.CENTER, name: `keep-${e.uuid}`});
                flip.update_property([Gtk.AccessibleProperty.LABEL], [e.name]);
                flip.connect('notify::active', () => queue(app, e.uuid, flip.active));
                const gear = e.prefs ? button('', () => openPrefs(app, e.uuid), {css: 'icon', icon: 'emblem-system-symbolic', tip: `${e.name} settings`}) : null;
                const row = box(false, 8, [box(true, 0, [label(e.name, 'name'), state ? label(state, e.state === STATE.ERROR ? 'hint bad' : 'hint') : null],
                    {hexpand: true, valign: Gtk.Align.CENTER}), gear, flip], {css_classes: ['row', 'tile-row']});
                row.tooltip_text = e.about.split('\n')[0] || null;
                into.append(row);
            }
        }
        if (!all.length)
            into.append(note('No extensions found. This page needs GNOME Shell.'));
    });
}

// ---- backup -----------------------------------------------------------------------------------------------------
function backupPage(app) {
    const {repo} = app;
    const page = box(true, 0);
    if (!repo.path) {
        page.append(note('The Goldengate repo is not at ~/goldengate. Clone it there, and this page can save to it.'));
        return page;
    }
    const message = new Gtk.Entry({text: 'capture: settings', css_classes: ['field'], hexpand: true, max_length: 200});
    message.update_property([Gtk.AccessibleProperty.LABEL], ['What changed']);
    const holder = box(true, 6, [label('What changed, in a few words', 'name'), message], {css_classes: ['row']});
    page.connect('map', () => repo.refresh());
    page.append(live(box(true, 10), [repo], into => {
        if (holder.get_parent())
            holder.get_parent().remove(holder);
        const s = repo.status;
        if (repo.busy) {
            into.append(box(false, 12, [new Adw.Spinner(), label(repo.busy, 'name')], {css_classes: ['row']}));
        } else if (s) {
            const n = s.changes.length;
            into.append(label(n ? `${n} file${n === 1 ? '' : 's'} not saved yet` : s.ahead ? `Saved here, ${s.ahead} commit${s.ahead === 1 ? '' : 's'} not on GitHub` : 'Everything collected is saved', 'big'));
            into.append(label([s.saved ? `Last saved ${ago(Date.now() / 1000 - s.saved)}` : 'Never saved', s.upstream ? `branch ${s.branch}` : `branch ${s.branch}, not on GitHub`].join(' · '), 'hint'));
        }
        if (repo.error)
            into.append(note(repo.error, [], 'warn'));
        if (s?.behind && !repo.busy)
            into.append(note(`GitHub has ${s.behind} newer commit${s.behind === 1 ? '' : 's'}. Run git pull in ${short(repo.path)}, then ./install.`));
        const act = (text, run, css) => {
            const b = button(text, run, {css: `pill wide ${css}`});
            b.sensitive = !repo.busy;
            b.name = `keep-${text}`;
            return b;
        };
        const changes = s?.changes ?? [];
        into.append(act(changes.length ? 'Collect again' : 'Collect my setup', () => {
            app.model.flush();
            app.job(repo.capture());
        }, changes.length ? '' : 'main'));
        if (changes.length && !repo.busy) {
            const list = box(true, 2, [], {css_classes: ['files']});
            changes.slice(0, 12).forEach(c => list.append(label(`${{new: '+', gone: '−', changed: '·'}[c.kind]} ${c.path}`, `file ${c.kind}`, {ellipsize: 2, wrap: false, tooltip_text: c.path})));
            if (changes.length > 12)
                list.append(label(`and ${changes.length - 12} more`, 'hint'));
            into.append(list);
            into.append(holder);
            into.append(act('Save these changes', () => app.job(repo.commit(message.text.trim() || 'capture: settings')), 'main'));
        }
        if (s?.ahead && !changes.length)
            into.append(act('Send to GitHub', () => app.job(repo.push()), 'main'));
        if (repo.busy && repo.log.length)
            into.append(label(repo.log.slice(-8).join('\n'), 'log'));
        into.append(label('Collecting copies this computer’s look, keys and terminal into the repo, without passwords, notes or clipboard. Nothing leaves this computer until you send it.', 'hint'));
        into.append(link('The repo', short(repo.path), () => openFile(app, repo.path)));
    }));
    return page;
}

// ---- the start -----------------------------------------------------------------------------------------------------
function homePage(app) {
    const {model, extensions} = app;
    return live(box(true, 8), [model, extensions, app.repo], into => {
        problemNotes(app).forEach(n => into.append(n));
        const mine = [...extensions.list.values()].filter(e => isMine(e.uuid));
        const broken = mine.filter(e => e.on && e.state === STATE.ERROR);
        if (extensions.allOff)
            into.append(note('GNOME has switched every extension off, usually after a crash.', [button('Turn them on', () => extensions.turnAllOn(), {css: 'pill main'})], 'warn'));
        broken.forEach(e => into.append(note(`${e.name} stopped with an error:\n${e.error}`, [button('See extensions', () => app.go('extensions'))], 'warn')));
        const running = mine.filter(e => extensions.running(e.uuid)).length;
        if (!mine.length)
            into.append(note('None of your extensions are installed here. Run “./\u2060install” in the Goldengate repo to add them.'));
        else if (!extensions.allOff && !broken.length && !model.problems.length)
            into.append(label(`All well. ${running} of your ${mine.length} extensions are running.`, 'name'));
        into.append(label('Click a part of the picture to change it, or type what you are looking for.', 'hint', {margin_bottom: 8}));
        for (const p of PARTS)
            into.append(link(p.title, p.about, () => app.go(p.id)));
    });
}

export function buildPage(app, id) {
    const special = {home: homePage, look: lookPage, shortcuts: shortcutsPage, extensions: extensionsPage, backup: backupPage}[id];
    return special ? special(app) : settingsPage(app, partOf(id));
}
