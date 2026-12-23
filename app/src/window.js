// SPDX-License-Identifier: GPL-3.0-or-later
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {History} from './history.js';
import {Keys} from './keys.js';
import {Model, PARTS, UUID, partOf} from './model.js';
import {barState} from './plans.js';
import {accentCss, buildPage, keycaps, setWallpaper} from './pages.js';
import {Repo} from './repo.js';
import {Row, box, button, label} from './rows.js';
import {Extensions} from './shell.js';
import {Backdrop, Stage, Wallpaper} from './stage.js';
import {accentFill, same, score} from './util.js';

const STATE_FILE = GLib.build_filenamev([GLib.get_user_state_dir(), 'goldengate', 'app.json']);

function readState() {
    try {
        const s = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(STATE_FILE)[1]));
        return typeof s === 'object' && s ? s : {};
    } catch {
        return {};
    }
}

export class Window {
    static async create(application) {
        const history = new History();
        return new Window(application, history, await Model.create(history));
    }

    constructor(application, history, model) {
        this.application = application;
        this.history = history;
        this.model = model;
        this.extensions = new Extensions();
        this.keys = new Keys(model);
        this.repo = new Repo();
        this._style = Adw.StyleManager.get_default();
        this.wallpaper = new Wallpaper(model.stores.background);
        this.page = null;
        this._pages = new Map();
        this._css();

        const saved = readState();
        const size = (v, d) => (Number.isFinite(v) && v >= 380 && v < 10000 ? v : d);
        this.window = new Adw.ApplicationWindow({
            application, title: 'Goldengate', css_classes: ['goldengate'],
            default_width: size(saved.width, 1200), default_height: size(saved.height, 780),
            width_request: 380, height_request: 480, maximized: saved.maximized === true,
        });
        this._build();
        this._actions();
        this._sync();
        this.window.connect('close-request', () => {
            this._closed = true;
            this._remember();
            this.model.flush();
            return false;
        });
        this.extensions.on(() => this._extensionsChanged());
        this._extensionsChanged();
        this.repo.on(() => this._tiles());
        this.repo.refresh();
        this.go(partOf(saved.page) ? saved.page : 'home', false);
        this._makeRest();
    }

    // ---- building ----
    _css() {
        const display = Gdk.Display.get_default();
        const own = new Gtk.CssProvider();
        own.load_from_file(Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('style.css'));
        // above ~/.config/gtk-4.0/gtk.css: the desktop's theme must not restyle this window half-way
        Gtk.StyleContext.add_provider_for_display(display, own, Gtk.STYLE_PROVIDER_PRIORITY_USER + 1);
        const colours = new Gtk.CssProvider();
        Gtk.StyleContext.add_provider_for_display(display, colours, Gtk.STYLE_PROVIDER_PRIORITY_USER + 2);
        const paint = () => {
            const c = this._style.accent_color_rgba;
            const [r, g, b] = accentFill([c.red, c.green, c.blue]).map(v => Math.round(v * 255));
            colours.load_from_string(`.goldengate { --acc: rgb(${r},${g},${b}); }\n${accentCss}`);
        };
        this._style.connect('notify::accent-color-rgba', paint);
        paint();
    }

    _build() {
        const w = this.window;
        const undo = this._undo = button('', () => this.undo(), {css: 'icon', icon: 'edit-undo-symbolic', tip: 'Undo (Ctrl+Z)'});
        this.search = new Gtk.SearchEntry({placeholder_text: 'Change anything', css_classes: ['search'], hexpand: true, search_delay: 60});
        this.search.update_property([Gtk.AccessibleProperty.LABEL], ['Search every setting']);
        const searchHold = new Adw.Clamp({child: this.search, maximum_size: 320, halign: Gtk.Align.END, hexpand: true});
        const mark = new Gtk.Image({icon_name: 'io.github.viswazgummadi.Goldengate', pixel_size: 30, css_classes: ['mark']});
        const home = new Gtk.Button({css_classes: ['brand'], tooltip_text: 'The whole desktop',
            child: box(false, 11, [mark, this._brandName = new Gtk.Label({label: 'Goldengate', css_classes: ['brand-name']})])});
        home.connect('clicked', () => this.go('home'));
        const head = new Gtk.WindowHandle({child: box(false, 10, [
            new Gtk.WindowControls({side: Gtk.PackType.START, valign: Gtk.Align.CENTER}), home, searchHold, undo,
            new Gtk.WindowControls({side: Gtk.PackType.END, valign: Gtk.Align.CENTER})], {css_classes: ['head']})});

        this._nav = new Map();
        const pills = new Adw.WrapBox({child_spacing: 4, line_spacing: 4, css_classes: ['nav']});
        for (const p of PARTS.filter(q => q.onStage)) {
            const b = new Gtk.ToggleButton({label: p.title, css_classes: ['tab']});
            b.connect('clicked', () => this.go(this.page === p.id ? 'home' : p.id));
            this._nav.set(p.id, b);
            pills.append(b);
        }
        this.stage = new Stage(this.model, this.wallpaper, this._style);
        this.stage.barState = () => barState(this.model, true);
        this.stage.connect('picked', (s, part) => this.go(part));
        const drop = Gtk.DropTarget.new(Gdk.FileList, Gdk.DragAction.COPY);
        drop.connect('drop', (t, value) => {
            const [file] = value.get_files();
            if (file)
                setWallpaper(this, file);
            return Boolean(file);
        });
        this.stage.add_controller(drop);

        this._tileTexts = new Map();
        const tiles = this._tileBox = box(false, 10, [], {homogeneous: true, css_classes: ['tiles']});
        for (const p of PARTS.filter(q => q.tile)) {
            const big = new Gtk.Label({xalign: 0, ellipsize: 3, css_classes: ['tile-big']});
            const small = new Gtk.Label({xalign: 0, ellipsize: 3, css_classes: ['tile-small']});
            const title = new Gtk.Label({label: p.title, xalign: 0, ellipsize: 3, css_classes: ['tile-title']});
            const head = box(false, 8, [new Gtk.Image({icon_name: p.icon}), title], {css_classes: ['tile-head']});
            const b = new Gtk.ToggleButton({css_classes: ['tile'], tooltip_text: p.about, child: box(true, 0, [
                head,
                new Gtk.Box({vexpand: true}), big, small])});
            b.connect('clicked', () => this.go(this.page === p.id ? 'home' : p.id));
            this._nav.set(p.id, b);
            this._tileTexts.set(p.id, {big, small, head});
            tiles.append(b);
        }
        // the picture has the shape of the monitor; the tiles take what is left, up to a point
        const left = box(true, 12, [pills, this.stage, this._tilesHold = new Adw.Clamp({orientation: Gtk.Orientation.VERTICAL, child: tiles, maximum_size: 190, tightening_threshold: 190, vexpand: true, valign: Gtk.Align.FILL})], {hexpand: true});

        this._stack = new Gtk.Stack({transition_type: Gtk.StackTransitionType.CROSSFADE, transition_duration: 170, vexpand: true, hhomogeneous: true, vhomogeneous: true});
        const panel = this._panel = box(true, 0, [this._stack], {css_classes: ['panel'], width_request: 340});
        const body = this._body = box(false, 14, [left, new Adw.Clamp({child: panel, maximum_size: 386, tightening_threshold: 386, hexpand: false})], {css_classes: ['body'], vexpand: true});
        this._panelClamp = panel.get_parent();

        this._results = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.SINGLE, css_classes: ['results']});
        this._results.connect('row-activated', (l, row) => row.open?.());
        this._nothing = label('', 'hint', {margin_top: 20, margin_bottom: 20, xalign: 0.5});
        const sheet = box(true, 0, [
            new Gtk.ScrolledWindow({child: box(true, 0, [this._results, this._nothing]), hscrollbar_policy: Gtk.PolicyType.NEVER, propagate_natural_height: true, vexpand: false}),
            label('↑ ↓ choose    ← → change it    Enter open its page    Esc close', 'keys hint', {wrap: false, ellipsize: 3})], {css_classes: ['sheet'], valign: Gtk.Align.START});
        this._sheet = new Gtk.Revealer({child: new Adw.Clamp({child: sheet, maximum_size: 780}), transition_type: Gtk.RevealerTransitionType.CROSSFADE,
            transition_duration: 150, can_target: false, can_focus: false, valign: Gtk.Align.FILL});
        const away = new Gtk.GestureClick(); // a click beside the results closes them
        away.connect('released', (g, n, x, y) => {
            const at = this._sheet.pick(x, y, Gtk.PickFlags.DEFAULT);
            if (!at || !(at === sheet || at.is_ancestor(sheet)))
                this.closeSearch();
        });
        this._sheet.add_controller(away);
        const middle = new Gtk.Overlay({child: body, vexpand: true});
        middle.add_overlay(this._sheet);

        this._toasts = new Adw.ToastOverlay({child: box(true, 0, [head, middle])});
        const root = new Gtk.Overlay({child: new Backdrop(this.wallpaper, this._style)});
        root.add_overlay(this._toasts);
        root.set_measure_overlay(this._toasts, true);
        w.content = root;

        const theme = () => {
            w[this._style.dark ? 'remove_css_class' : 'add_css_class']('light');
            w[this._style.high_contrast ? 'add_css_class' : 'remove_css_class']('contrast');
        };
        this._style.connect('notify::dark', theme);
        this._style.connect('notify::high-contrast', theme);
        theme();

        // narrow: the panel goes under the picture; low: the tiles give their room to the picture
        const narrow = new Adw.Breakpoint({condition: Adw.BreakpointCondition.parse('max-width: 940px or max-aspect-ratio: 1/1')});
        narrow.connect('apply', () => this._narrow(true));
        narrow.connect('unapply', () => this._narrow(false));
        w.add_breakpoint(narrow);
        this._left = left;
        // the size the window really has, tiled and maximised included
        w.connect('realize', () => w.get_surface().connect('layout', (s, width, height) => {
            if (this._height === height && this._width === width)
                return;
            this._height = height;
            this._width = width;
            this._resized ||= GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
                this._resized = 0;
                this._low();
                return GLib.SOURCE_REMOVE;
            });
        }));
        this._low();
    }

    _narrow(on) {
        this._isNarrow = on;
        this._body.orientation = on ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL;
        this._panelClamp.maximum_size = on ? 10000 : 386;
        this._panelClamp.tightening_threshold = on ? 10000 : 386;
        this._panel.width_request = on ? -1 : 340;
        this._panel.vexpand = on;
        this._left.hexpand = !on;
        this._tilesHold.vexpand = !on;
        this._low();
        this.window[on ? 'add_css_class' : 'remove_css_class']('narrow');
    }

    _low() {
        const height = this._height ?? this.window.default_height, width = this._width ?? this.window.default_width;
        const low = this._isNarrow || height < 660, slim = width < 560;
        const put = (name, on) => this.window[on ? 'add_css_class' : 'remove_css_class'](name);
        put('low', low);
        put('slim', slim);
        this._brandName.visible = !slim;
        this.stage.most = this._isNarrow ? Math.round(height * 0.38) : Infinity;
        for (const {big, small, head} of this._tileTexts.values()) {
            big.visible = small.visible = !low;
            head.orientation = slim ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL;
            head.spacing = slim ? 3 : 8;
            head.get_last_child().xalign = slim ? 0.5 : 0;
        }
    }

    _actions() {
        const w = this.window;
        const add = (name, keys, run) => {
            const action = new Gio.SimpleAction({name});
            action.connect('activate', run);
            w.add_action(action);
            this.application.set_accels_for_action(`win.${name}`, keys);
        };
        add('undo', ['<Control>z'], () => this.undo());
        add('redo', ['<Control><Shift>z', '<Control>y'], () => this.redo());
        add('search', ['<Control>f', '<Control>k'], () => this.search.grab_focus());
        add('close', ['<Control>w', '<Control>q'], () => w.close());
        this.history.on(() => this._sync());

        this.search.connect('search-changed', () => this._find());
        this.search.connect('activate', () => (this._results.get_selected_row() ?? this._results.get_row_at_index(0))?.open?.());
        this.search.connect('stop-search', () => this.closeSearch());
        const keys = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
        keys.connect('key-pressed', (c, key, code, state) => this._searchKey(key, state));
        this.search.add_controller(keys);
        // typing anywhere starts a search, as in the launcher
        const anywhere = new Gtk.EventControllerKey();
        anywhere.connect('key-pressed', (c, key, code, state) => {
            if (key === Gdk.KEY_Escape && !this.window.get_visible_dialog()) {
                if (this.page !== 'home')
                    this.go('home');
                return true;
            }
            const mods = state & (Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.ALT_MASK | Gdk.ModifierType.SUPER_MASK);
            const char = Gdk.keyval_to_unicode(key);
            if (mods || char <= 32 || char === 127 || this.window.get_visible_dialog() || this.window.get_focus() instanceof Gtk.Text)
                return false;
            this.search.grab_focus();
            return anywhere.forward(this.search.get_delegate?.() ?? this.search);
        });
        w.add_controller(anywhere);
    }

    // ---- the pages ----
    // A page is built once. The first is built on opening, the others one by one while nothing moves,
    // so that turning to a page never waits for it.
    _make(next) {
        if (this._pages.has(next))
            return;
        const p = partOf(next) ?? {title: 'Your desktop', about: 'Everything here is live: what you change, changes.'};
        const settings = next === 'home' ? [] : this.model.in(next);
        const foot = settings.length ? box(false, 8, [
            button('Undo changes here', () => this._each(next, 'Undo changes here', s => s.set(s.start)), {css: 'pill quiet'}),
            button('Defaults', () => this._each(next, 'Defaults', s => s.standard !== undefined && s.set(s.standard)), {css: 'pill quiet', tip: 'Every setting on this page as it was first made. Ctrl+Z brings yours back.'}),
        ], {css_classes: ['foot']}) : null;
        const inner = box(true, 0, [label(p.title, 'title'), label(p.about, 'about'), buildPage(this, next)], {css_classes: ['page']});
        const page = box(true, 0, [new Gtk.ScrolledWindow({child: inner, hscrollbar_policy: Gtk.PolicyType.NEVER, vexpand: true}), foot]);
        if (foot) {
            const sync = () => {
                foot.get_first_child().sensitive = settings.some(s => !same(s.value, s.start));
                foot.get_last_child().sensitive = settings.some(s => s.changed);
            };
            this.model.on(sync);
            sync();
        }
        this._stack.add_named(page, next);
        this._pages.set(next, page);
    }

    _makeRest() {
        this.model.previewed.on(() => (this._turned = GLib.get_monotonic_time())); // nor while something is dragged
        const left = PARTS.map(p => p.id);
        GLib.timeout_add(GLib.PRIORITY_LOW, 150, () => {
            if (this._closed)
                return GLib.SOURCE_REMOVE;
            if (this.model.previewing || GLib.get_monotonic_time() - (this._turned ?? 0) < 800000)
                return GLib.SOURCE_CONTINUE;
            const id = left.shift();
            if (id) {
                this._make(id);
                this._pages.get(id).realize(); // its styles too
            }
            return left.length ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });
    }

    go(id, animate = true) {
        const next = id === 'home' || partOf(id) ? id : 'home';
        this.closeSearch();
        this._make(next);
        this._turned = GLib.get_monotonic_time();
        this._stack.set_visible_child_full(next, animate ? Gtk.StackTransitionType.CROSSFADE : Gtk.StackTransitionType.NONE);
        this.page = next;
        for (const [key, b] of this._nav)
            b.active = key === next;
        this.stage.show(next === 'home' ? null : next);
        return next;
    }

    _each(id, name, run) {
        this.history.group(name, () => this.model.in(id).forEach(run));
    }

    _extensionsChanged() {
        this.model.lockExtras = this.extensions.running(UUID.lock);
        this._tiles();
        this.stage?.queue_draw();
    }

    _tiles() {
        const put = (id, big, small) => {
            const t = this._tileTexts.get(id);
            t.big.label = big;
            t.small.label = small;
        };
        const size = this.model.settings.get('terminal.size');
        put('terminal', size ? size.text : 'kitty', size ? 'kitty, micro' : 'not installed');
        const accent = this.model.stores.interface.get('accent-color') ?? 'Look';
        put('look', accent[0].toUpperCase() + accent.slice(1), 'accent, wallpaper');
        put('shortcuts', `${this.keys.list.filter(k => k.get()).length} keys`, 'click to change');
        const on = [...this.extensions.list.keys()].filter(u => this.extensions.running(u)).length;
        const queue = this.extensions.queue.length;
        put('extensions', this.extensions.allOff ? 'All off' : `${on} on`, queue ? `${queue} at the next login` : `of ${this.extensions.list.size}`);
        const s = this.repo.status;
        put('backup', this.repo.busy ? 'Working…' : !this.repo.path ? 'No repo' : !s ? '…' : s.changes.length ? 'To save' : s.ahead ? 'To send' : 'Saved',
            s ? s.changes.length ? `${s.changes.length} file${s.changes.length === 1 ? '' : 's'}` : s.ahead ? `${s.ahead} commit${s.ahead === 1 ? '' : 's'}` : 'and on GitHub' : 'your setup');
    }

    // ---- undo ----
    _sync() {
        const next = this.history.next;
        this._undo.sensitive = Boolean(next);
        this._undo.tooltip_text = next ? `Undo: ${next.label} (Ctrl+Z)` : 'Nothing to undo';
        this._tiles();
        // the sample window closes the new way, so the choice can be seen
        if (next && ['windows.close', 'windows.closetime'].includes(next.id)) {
            if (this._demo)
                GLib.source_remove(this._demo);
            this._demo = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                this._demo = 0;
                this.stage.demoClose();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    undo() {
        try {
            const step = this.history.undo();
            if (step)
                this.toast(`Undone: ${step.label}`, 'Redo', () => this.redo());
        } catch (e) {
            this.toast(`Could not undo that: ${e.message}`);
        }
    }

    redo() {
        try {
            this.history.redo();
        } catch (e) {
            this.toast(`Could not do that again: ${e.message}`);
        }
    }

    toast(text, action = null, run = null) {
        this._toast?.dismiss();
        const t = this._toast = new Adw.Toast({title: text, timeout: 4, use_markup: false, button_label: action});
        if (action)
            t.connect('button-clicked', run);
        this._toasts.add_toast(t);
    }

    // A job in the repo finishes even when the window is closed: ./capture must not stop half-way.
    async job(promise) {
        this.application.hold();
        try {
            await promise;
        } finally {
            this.application.release();
        }
    }

    // ---- search ----
    _find() {
        const text = this.search.text.trim();
        if (!text) {
            this._show(false);
            return;
        }
        const found = [];
        for (const s of this.model.settings.values()) {
            if (s.kind === 'data' || !s.available || !this.model.applies(s))
                continue;
            const part = partOf(s.part).title;
            const n = score(text, {label: s.label, part, hint: s.hint, keywords: `${s.keywords} ${s.group ?? ''}`});
            if (n)
                found.push({n, setting: s, part});
        }
        for (const p of PARTS) {
            const n = score(text, {label: p.title, hint: p.about, keywords: {backup: 'save git github push capture', look: 'wallpaper background accent colour color theme', shortcuts: 'keyboard keys hotkey', extensions: 'plugins on off'}[p.id] ?? ''});
            if (n)
                found.push({n: n + 0.5, page: p});
        }
        this.keys.list.forEach(k => {
            const n = score(text, {label: k.label, part: 'shortcut', keywords: 'keys keyboard hotkey'});
            if (n)
                found.push({n: n - 0.5, key: k});
        });
        found.sort((a, b) => b.n - a.n);
        const ids = JSON.stringify(found.slice(0, 9).map(f => f.setting?.id ?? f.page?.id ?? f.key.id));
        if (ids !== this._shown) { // the row being changed is not rebuilt under the hand
            this._shown = ids;
            this._results.remove_all();
            for (const f of found.slice(0, 9)) {
                const row = new Gtk.ListBoxRow({activatable: true});
                const line = (title, under, end) => box(false, 10, [box(true, 0, [label(title, 'name'), label(under, 'hint')], {hexpand: true}), end], {css_classes: ['row']});
                if (f.setting) {
                    row.child = new Row(this.model, f.setting, {where: f.part});
                    row.nudge = by => row.child.nudge(by);
                    row.open = () => this.go(f.setting.part);
                } else if (f.page) {
                    row.child = line(f.page.title, f.page.about, new Gtk.Image({icon_name: 'go-next-symbolic'}));
                    row.open = () => this.go(f.page.id);
                } else {
                    row.child = line(f.key.label, 'Shortcut', keycaps(f.key.get()));
                    row.open = () => this.go('shortcuts');
                }
                this._results.append(row);
            }
        }
        this._results.select_row(this._results.get_row_at_index(0));
        this._moved = false;
        this._nothing.label = found.length ? '' : `Nothing called “${text}”. Try a part of the desktop, like dock or lock.`;
        this._nothing.visible = !found.length;
        this._results.visible = found.length > 0;
        this._show(true);
    }

    _show(open) {
        this._sheet.reveal_child = open;
        this._sheet.can_target = open;
        this._sheet.can_focus = open;
        this._body.can_target = !open;
        this._body.can_focus = !open;
        this._body[open ? 'add_css_class' : 'remove_css_class']('behind');
        if (!open)
            this._shown = null;
    }

    closeSearch() {
        if (!this._sheet)
            return;
        if (this.search.text)
            this.search.text = '';
        this._show(false);
        if (this.window.get_focus()?.is_ancestor(this.search))
            this._stack.child_focus(Gtk.DirectionType.TAB_FORWARD);
    }

    _searchKey(key, state) {
        if (key === Gdk.KEY_Escape) {
            this.closeSearch();
            return true;
        }
        if (!this._sheet.reveal_child || state & (Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.SHIFT_MASK | Gdk.ModifierType.ALT_MASK))
            return false;
        const row = this._results.get_selected_row();
        const step = {[Gdk.KEY_Down]: 1, [Gdk.KEY_Up]: -1}[key];
        if (step) {
            const next = this._results.get_row_at_index((row?.get_index() ?? -1) + (this._moved || step < 0 ? step : row ? 1 : 1));
            if (next) {
                this._results.select_row(next);
                // keep it in view without taking the caret out of the search
                const view = this._results.get_ancestor(Gtk.ScrolledWindow), [ok, area] = next.compute_bounds(this._results);
                if (ok)
                    view.vadjustment.clamp_page(area.get_y() - 8, area.get_y() + area.get_height() + 8);
            }
            this._moved = true;
            return true;
        }
        // the arrows change the chosen row once the caret is at the end of what was typed
        const by = {[Gdk.KEY_Right]: 1, [Gdk.KEY_Left]: -1}[key];
        if (by && row?.nudge && (this._moved || (by > 0 && this.search.get_position() >= this.search.text.length))) {
            this._moved = true;
            row.nudge(by);
            return true;
        }
        return false;
    }

    _remember() {
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(STATE_FILE), 0o755);
            const [width, height] = this.window.get_default_size();
            GLib.file_set_contents(STATE_FILE, JSON.stringify({width, height, maximized: this.window.maximized, page: this.page}));
        } catch (e) {
            console.warn(`goldengate: ${e.message}`);
        }
    }
}
