// SPDX-License-Identifier: GPL-3.0-or-later
// Everything the app can change, in one table: which part of the desktop it belongs to, what it is
// called, where it is kept. The pages, the search and the miniature are all made from this.
import GLib from 'gi://GLib';
import {CONFIG, Emitter, GsStore, JsonStore, KittyStore, LengthStore, MicroStore, extensionDir} from './stores.js';
import {coerce, same, snap} from './util.js';

const lucent = name => `lucent-${name}@viswazgummadi.github.io`;
export const UUID = {
    corner: lucent('corner'), dissolve: lucent('dissolve'), dock: lucent('dock'), glass: lucent('glass'),
    launcher: lucent('launcher'), control: lucent('control'), shelf: lucent('shelf'), tiles: lucent('tiles'),
    dash: 'dash-to-dock@micxgx.gmail.com', clipboard: 'clipboard-indicator@tudmotu.com',
    lamp: 'compiz-alike-magic-lamp-effect@hermes83.github.com',
    blur: 'blur-my-shell@aunetx',
    unlock: 'auto-unlock@local', lock: 'lockscreen-extras@local', mini: 'skip-miniplayer@local',
};

const ms = v => `${Math.round(v)} ms`;
const px = v => `${Math.round(v)} px`;
const pct = v => `${Math.round(v * 100)}%`;
const times = v => `${v.toFixed(2)}×`;
const THEMES = [['auto', 'System'], ['dark', 'Dark'], ['light', 'Light']];

export const PARTS = [
    {id: 'dock', title: 'Dock', about: 'Icons that swell under the pointer.', onStage: true, uuids: [UUID.dash, UUID.dock]},
    {id: 'bar', title: 'Top bar', about: 'The strip along the top, and its tiles.', onStage: true, uuids: [UUID.glass, UUID.tiles, UUID.corner]},
    {id: 'launcher', title: 'Launcher', about: 'Apps, files, sums and commands from one line.', onStage: true, uuids: [UUID.launcher]},
    {id: 'sidebar', title: 'Sidebar', about: 'What slides in from the screen edge.', onStage: true, uuids: [UUID.shelf]},
    {id: 'quick', title: 'Quick Settings', about: 'Your tiles, the clock menu and notifications.', onStage: true, uuids: [UUID.control]},
    {id: 'windows', title: 'Windows', about: 'How windows switch, shrink and close.', onStage: true, uuids: [UUID.dissolve, UUID.glass, UUID.lamp]},
    {id: 'lock', title: 'Lock screen', about: 'What waits for you when you come back.', onStage: true, uuids: [UUID.lock, UUID.unlock]},
    {id: 'terminal', title: 'Terminal', about: 'kitty, and micro inside it.', icon: 'utilities-terminal-symbolic', tile: true},
    {id: 'look', title: 'Look', about: 'Wallpaper, accent colour and motion.', icon: 'preferences-desktop-wallpaper-symbolic', tile: true},
    {id: 'shortcuts', title: 'Shortcuts', about: 'Click one, then press the new keys.', icon: 'preferences-desktop-keyboard-shortcuts-symbolic', tile: true},
    {id: 'extensions', title: 'Extensions', about: 'Everything that runs inside GNOME Shell.', icon: 'application-x-addon-symbolic', tile: true},
    {id: 'backup', title: 'Backup', about: 'Keep this setup in your Goldengate repo.', icon: 'folder-download-symbolic', tile: true},
];
export const partOf = id => PARTS.find(p => p.id === id);

export class Setting {
    constructor(model, spec) {
        Object.assign(this, {keywords: '', hint: '', ...spec});
        this._model = model;
        this.start = this.value;
    }

    get available() {
        return this.store.has(this.path) && (!this.uuid || extensionDir(this.uuid) !== null);
    }

    get writable() {
        return this.store.writable(this.path);
    }

    _from(raw) {
        return coerce(this, this.read ? this.read(raw) : raw, this.standard);
    }

    get standard() {
        const raw = this.store.def(this.path) ?? this.usual;
        return this.read ? this.read(raw) : raw;
    }

    get value() {
        return this._from(this.store.get(this.path));
    }

    get changed() {
        return this.standard !== undefined && !same(this.value, this._from(this.store.def(this.path) ?? this.usual));
    }

    get text() {
        const v = this.value;
        return this.kind === 'range' ? this.format(v)
            : this.kind === 'choice' ? this.choices.find(([id]) => id === v)?.[1] ?? '' : '';
    }

    set(next) {
        const value = this.kind === 'range' ? snap(next, this) : next;
        const before = this.value;
        if (same(before, value) || !this.writable)
            return;
        const put = v => this.store.set(this.path, this.write ? this.write(v) : v);
        put(value);
        this._model.history.push({id: this.id, label: this.label, undo: () => put(before), redo: () => put(value)});
    }

    on(callback) {
        return this.store.on(path => {
            if (path === '*' || path === this.path || String(path).startsWith(`${this.path}.`) || this.path.startsWith(`${path}.`))
                callback();
        });
    }
}

// The extensions' own defaults, read from their installed code, so the two never disagree.
async function defaultsOf(uuid, file, name = 'DEFAULTS') {
    const dir = extensionDir(uuid);
    if (!dir)
        return {};
    try {
        return (await import(GLib.filename_to_uri(GLib.build_filenamev([dir, file]), null)))[name] ?? {};
    } catch (e) {
        console.warn(`goldengate: defaults of ${uuid}: ${e.message}`);
        return {};
    }
}

export class Model extends Emitter {
    static async create(history) {
        const [launcher, shelf, control, tiles, known, shown] = await Promise.all([
            defaultsOf(UUID.launcher, 'core/config.js'), defaultsOf(UUID.shelf, 'core/config.js'),
            defaultsOf(UUID.control, 'core/config.js'), defaultsOf(UUID.tiles, 'settings.js'),
            defaultsOf(UUID.control, 'core/tiles.js', 'KNOWN'), defaultsOf(UUID.control, 'core/tiles.js', 'DEFAULT_SHOWN'),
        ]);
        return new Model(history, {launcher, shelf, control, tiles, known, shown});
    }

    constructor(history, defaults) {
        super();
        this.history = history;
        this.previewed = new Emitter();
        const config = (...p) => GLib.build_filenamev([CONFIG, ...p]);
        const gs = (name, uuid) => new GsStore(`org.gnome.shell.extensions.${name}`, uuid);
        this.stores = {
            corner: gs('lucent-corner', UUID.corner), dissolve: gs('lucent-dissolve', UUID.dissolve),
            dock: gs('lucent-dock', UUID.dock), glass: gs('lucent-glass', UUID.glass),
            dash: gs('dash-to-dock', UUID.dash), clipboard: gs('clipboard-indicator', UUID.clipboard),
            lamp: gs('com.github.hermes83.compiz-alike-magic-lamp-effect', UUID.lamp),
            launcher: new JsonStore(config('lucent-launcher', 'config.json'), defaults.launcher),
            shelf: new JsonStore(config('lucent-shelf', 'config.json'), defaults.shelf),
            control: new JsonStore(config('lucent-control', 'config.json'), defaults.control),
            tiles: new JsonStore(config('lucent-tiles', 'layout.json'), defaults.tiles),
            kitty: new KittyStore(config('kitty', 'kitty.conf')),
            micro: new MicroStore(config('micro', 'settings.json')),
            unlock: new LengthStore(config('auto-unlock', 'length')),
            dashBlur: new GsStore('org.gnome.shell.extensions.blur-my-shell.dash-to-dock', UUID.blur),
            interface: new GsStore('org.gnome.desktop.interface'),
            background: new GsStore('org.gnome.desktop.background'),
        };
        const list = v => (Array.isArray(v) ? v : []);
        this.tileIds = {known: list(defaults.known), shown: list(defaults.shown)};
        // (the folder first: one that is not there cannot be watched)
        const said = (dir, file) => {
            const path = GLib.build_filenamev([GLib.get_user_cache_dir(), dir]);
            GLib.mkdir_with_parents(path, 0o755);
            return new JsonStore(GLib.build_filenamev([path, file]));
        };
        // what is on the top bar right now, as Lucent Tiles last said; only read here
        this.barNow = said('lucent-tiles', 'bar.json');
        this.barNow.on(() => this.emit('bar.json'));
        // the tiles Quick Settings has here, as Lucent Control last said; only read here
        this.quickNow = said('lucent-control', 'quick.json');
        this.quickNow.on(() => this.emit('quick.json'));
        this.settings = new Map();
        for (const spec of this._table())
            this.settings.set(spec.id, new Setting(this, spec));
        for (const store of Object.values(this.stores))
            store.on(path => this.emit(path));
    }

    // Is this tile there to be shown? Before Lucent Control has said anything: yes.
    hasTile(id) {
        const now = this.quickNow.get('tiles');
        return !Array.isArray(now) || !now.length || now.includes(id);
    }

    set(id, value) {
        this.settings.get(id)?.set(value);
    }

    // the value to show: what a drag would make of it, while one goes on
    v(id) {
        return this._preview?.[id] ?? this.saved(id);
    }

    saved(id) {
        return this.settings.get(id)?.value;
    }

    get previewing() {
        return Boolean(this._preview);
    }

    // {id: value} not kept yet, or null for none
    preview(values) {
        if (!values && !this._preview)
            return;
        this._preview = values;
        this.previewed.emit();
    }

    in(part) {
        return [...this.settings.values()].filter(s => s.part === part && s.available);
    }

    get problems() {
        return Object.values(this.stores).map(s => s.problem).filter(Boolean);
    }

    flush() {
        for (const store of Object.values(this.stores))
            store.flush();
    }

    _table() {
        const S = this.stores;
        const rows = [];
        let part, group;
        const add = (id, store, path, kind, label, extra = {}) =>
            rows.push({id: `${part}.${id}`, part, group, store, path, kind, label, ...extra});
        const toggle = (id, store, path, label, extra) => add(id, store, path, 'toggle', label, extra);
        const range = (id, store, path, label, min, max, step, format, extra) =>
            add(id, store, path, 'range', label, {min, max, step, format, ...extra});
        const choice = (id, store, path, label, choices, extra) => add(id, store, path, 'choice', label, {choices, ...extra});
        // set on a board (plans.js): `data` has no control of its own, `board` ones are only found by searching
        const data = (id, store, path, label, usual, extra) => add(id, store, path, 'data', label, {usual, ...extra});
        const board = true;

        part = 'dock'; group = null;
        range('mag', S.dock, 'magnification', 'Magnification', 1, 2.5, 0.05, times, {uuid: UUID.dock, keywords: 'zoom swell grow hover'});
        range('reach', S.dock, 'reach', 'Reach', 1, 5, 0.5, v => `${v} icons`, {uuid: UUID.dock, hint: 'How many neighbours make room', keywords: 'neighbours spread'});
        range('size', S.dash, 'dash-max-icon-size', 'Icon size', 24, 96, 2, px, {hint: 'Fitted to each monitor', keywords: 'big small'});
        toggle('hide', S.dash, 'autohide', 'Hide until I push the edge', {keywords: 'autohide show reveal'});
        range('push', S.dash, 'pressure-threshold', 'How hard to push', 0, 200, 5, v => (v ? `${v}` : 'a touch'), {when: 'dock.hide', keywords: 'pressure edge sensitivity'});
        range('linger', S.dash, 'hide-delay', 'Stays for', 0, 2, 0.05, v => ms(v * 1000), {when: 'dock.hide', keywords: 'hide delay'});
        range('settle', S.dock, 'settle-time', 'Settle time', 0, 300, 10, ms, {uuid: UUID.dock, hint: 'How gently icons shrink back', keywords: 'animation speed smooth'});
        toggle('glass', S.dashBlur, 'blur', 'Live glass', {uuid: UUID.blur, hint: 'Off is lighter work, for a laptop', keywords: 'blur transparent performance smooth fast battery lag'});
        toggle('trash', S.dash, 'show-trash', 'Trash in the dock', {keywords: 'bin'});
        toggle('drives', S.dash, 'show-mounts', 'Drives in the dock', {keywords: 'usb disk mounts'});

        part = 'bar'; group = null;
        choice('smoke', S.glass, 'bar-smoke', 'Smoke behind the text', [['none', 'None'], ['light', 'Light'], ['medium', 'Medium'], ['heavy', 'Heavy']], {keywords: 'panel dark transparent background'});
        toggle('shadow', S.glass, 'bar-text-shadow', 'Text shadow', {hint: 'Keeps white text readable on a bright wallpaper'});
        toggle('seconds', S.interface, 'clock-show-seconds', 'Seconds in the clock', {keywords: 'time'});
        toggle('weekday', S.interface, 'clock-show-weekday', 'Weekday in the clock', {keywords: 'date day'});
        range('gap', S.tiles, 'gap', 'Gap between tiles', 0, 24, 1, px, {uuid: UUID.tiles, keywords: 'spacing'});
        range('pad', S.tiles, 'hpadding', 'Padding in a tile', 0, 24, 1, px, {uuid: UUID.tiles, keywords: 'spacing'});
        range('drawer', S.tiles, 'drawer.autoCloseSec', 'Tray closes after', 0, 60, 1, v => (v ? `${v} s` : 'never'), {uuid: UUID.tiles, keywords: 'icons drawer tray'});
        data('items', S.tiles, 'bar', 'Places on the bar', null, {uuid: UUID.tiles});
        group = 'The top-right corner';
        range('dwell', S.corner, 'dwell-time', 'Rest there to open Quick Settings', 0, 1000, 20, ms, {uuid: UUID.corner, keywords: 'hot corner'});
        toggle('leave', S.corner, 'close-on-leave', 'Close when the pointer leaves', {uuid: UUID.corner});
        toggle('cornerover', S.corner, 'open-in-overview', 'Also in the overview', {uuid: UUID.corner});

        part = 'launcher'; group = null;
        range('width', S.launcher, 'width', 'Width', 520, 1200, 20, px, {uuid: UUID.launcher});
        range('top', S.launcher, 'top', 'Distance from the top', 0.05, 0.45, 0.01, pct, {uuid: UUID.launcher, keywords: 'position height'});
        range('blur', S.launcher, 'glass.blur', 'Blur', 0, 120, 4, px, {uuid: UUID.launcher, keywords: 'glass'});
        range('tint', S.launcher, 'glass.tint', 'Tint', 0, 0.95, 0.05, pct, {uuid: UUID.launcher, hint: 'Higher is darker and easier to read', keywords: 'glass opacity transparent'});
        range('sat', S.launcher, 'glass.saturation', 'Colour through the glass', 1, 2.5, 0.1, times, {uuid: UUID.launcher, keywords: 'saturation glass'});
        choice('theme', S.launcher, 'theme', 'Style', THEMES, {uuid: UUID.launcher, keywords: 'dark light'});
        toggle('anim', S.launcher, 'animations', 'Animations', {uuid: UUID.launcher});
        group = 'Privacy';
        toggle('suggest', S.launcher, 'webSuggestions', 'Web suggestions', {uuid: UUID.launcher, hint: 'Sends what you type to DuckDuckGo'});
        toggle('define', S.launcher, 'onlineDefinitions', 'Online definitions', {uuid: UUID.launcher, keywords: 'dictionary'});
        toggle('clip', S.launcher, 'clipboard.enabled', 'Clipboard history', {uuid: UUID.launcher, keywords: 'copy paste'});
        range('cliphours', S.launcher, 'clipboard.retentionHours', 'Forget copies after', 1, 168, 1, v => `${v} h`, {uuid: UUID.launcher, when: 'launcher.clip', keywords: 'clipboard'});
        toggle('clipsave', S.launcher, 'clipboard.persist', 'Keep copies after logging out', {uuid: UUID.launcher, when: 'launcher.clip', keywords: 'clipboard disk save'});
        group = 'What it searches';
        for (const [id, label] of [['apps', 'Applications'], ['windows', 'Open windows'], ['files', 'Files and folders'],
            ['calculator', 'Calculator'], ['conversions', 'Units and currency'], ['dictionary', 'Definitions'],
            ['system', 'System actions'], ['media', 'Media controls'], ['commands', 'Commands and SSH hosts'],
            ['notes', 'Tasks from the sidebar'], ['web', 'Web search'], ['remote', 'Other apps’ results']])
            toggle(`from-${id}`, S.launcher, `providers.${id}`, label, {uuid: UUID.launcher, usual: true, keywords: 'source search'});

        part = 'sidebar'; group = null;
        choice('edge', S.shelf, 'edge', 'Side', [['left', 'Left'], ['right', 'Right']], {uuid: UUID.shelf, keywords: 'edge position'});
        choice('align', S.shelf, 'align', 'Sits at', [['top', 'Top'], ['center', 'Middle'], ['bottom', 'Bottom']], {uuid: UUID.shelf, usual: 'center', keywords: 'position place vertical'});
        range('width', S.shelf, 'width', 'Width', 300, 560, 10, px, {uuid: UUID.shelf, usual: 380, keywords: 'size wide narrow'});
        data('order', S.shelf, 'order', 'Order of the widgets', ['calendar', 'notes', 'player', 'downloads'], {uuid: UUID.shelf});
        toggle('calendar', S.shelf, 'calendar', 'Calendar', {uuid: UUID.shelf, board, usual: true, hint: 'Events come from Settings, Online Accounts', keywords: 'month events agenda widget date'});
        choice('calapp', S.shelf, 'calendarApp', 'Calendar opens', [['google', 'Google'], ['notion', 'Notion'], ['system', 'System']], {uuid: UUID.shelf, when: 'sidebar.calendar', keywords: 'google notion calendar app'});
        toggle('notes', S.shelf, 'notes', 'Notes', {uuid: UUID.shelf, board, hint: 'Tasks and lists', keywords: 'todo tasks widget'});
        toggle('player', S.shelf, 'player', 'Player', {uuid: UUID.shelf, board, usual: true, keywords: 'music media widget'});
        toggle('downloads', S.shelf, 'downloads', 'Downloads', {uuid: UUID.shelf, board, usual: true, keywords: 'files browser widget'});
        range('notesheight', S.shelf, 'notesHeight', 'Notes take up to', 20, 100, 5, v => (v >= 100 ? 'what they need' : `${v}% of the screen`), {uuid: UUID.shelf, board, usual: 100, keywords: 'size height tall'});
        choice('playersize', S.shelf, 'playerSize', 'Player size', [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']], {uuid: UUID.shelf, board, usual: 'large', keywords: 'music media compact'});
        range('rows', S.shelf, 'downloadRows', 'Downloads at a time', 1, 8, 1, v => `${v}`, {uuid: UUID.shelf, board, usual: 3, keywords: 'size rows'});
        choice('style', S.shelf, 'glass.style', 'Glass', [['liquid', 'Liquid'], ['frosted', 'Frosted']], {uuid: UUID.shelf, hint: 'Quick Settings uses the same glass'});
        const liquid = m => m.v('sidebar.style') === 'liquid', frosted = m => m.v('sidebar.style') === 'frosted';
        range('tint', S.shelf, 'glass.tint', 'Tint', 0.1, 0.9, 0.02, pct, {uuid: UUID.shelf, when: liquid, hint: 'Higher is darker and easier to read', keywords: 'glass opacity transparent'});
        range('blur', S.shelf, 'glass.blur', 'Blur', 0, 80, 2, px, {uuid: UUID.shelf, when: liquid, keywords: 'glass'});
        range('ftint', S.shelf, 'glass.frostedTint', 'Tint', 0.1, 0.9, 0.02, pct, {uuid: UUID.shelf, when: frosted, keywords: 'frosted glass opacity'});
        range('fblur', S.shelf, 'glass.frostedBlur', 'Blur', 0, 80, 2, px, {uuid: UUID.shelf, when: frosted, keywords: 'frosted glass'});
        range('sat', S.shelf, 'glass.saturation', 'Colour through the glass', 1, 3, 0.1, times, {uuid: UUID.shelf, when: liquid, keywords: 'saturation glass'});
        choice('theme', S.shelf, 'theme', 'Style', THEMES, {uuid: UUID.shelf, keywords: 'dark light'});
        toggle('anim', S.shelf, 'animations', 'Animations', {uuid: UUID.shelf});
        group = 'Notes that come to you';
        toggle('digest', S.shelf, 'digest', 'Summary of the day', {uuid: UUID.shelf, when: 'sidebar.notes'});
        toggle('remind', S.shelf, 'reminders', 'Reminders at the time', {uuid: UUID.shelf, when: 'sidebar.notes'});
        toggle('tidy', S.shelf, 'tidy', 'Move finished tasks out each day', {uuid: UUID.shelf, when: 'sidebar.notes'});

        part = 'quick'; group = null;
        choice('shape', S.control, 'shape', 'Shape of the icons', [['circle', 'Circle'], ['soft', 'Soft'], ['square', 'Square']], {uuid: UUID.control, usual: 'circle', keywords: 'round rounded tiles buttons'});
        range('iconsize', S.control, 'iconSize', 'Icon size in the tiles', 12, 28, 1, px, {uuid: UUID.control, usual: 18, keywords: 'big small'});
        data('tiles', S.control, 'tiles', 'Tiles', this.tileIds.shown, {uuid: UUID.control});
        data('known', S.control, 'known', 'Tiles seen', undefined, {uuid: UUID.control});
        data('look', S.control, 'look', 'Looks of single tiles', {}, {uuid: UUID.control});
        data('buttonsleft', S.control, 'buttonsLeft', 'Buttons at the left', ['edit'], {uuid: UUID.control});
        data('buttons', S.control, 'buttons', 'Buttons', ['screenshot', 'settings', 'lock', 'power'], {uuid: UUID.control});
        toggle('gestures', S.control, 'gestures', 'Hold or right-click opens a tile’s page', {uuid: UUID.control, keywords: 'gesture settings'});
        range('hold', S.control, 'hold', 'Hold for', 200, 2000, 50, ms, {uuid: UUID.control, when: 'quick.gestures', keywords: 'long press'});
        toggle('hidemedia', S.control, 'hideMedia', 'Leave the player out of the clock menu', {uuid: UUID.control, hint: 'The sidebar has one', keywords: 'music media calendar'});
        toggle('hidecal', S.control, 'hideCalendar', 'Leave the calendar out of the clock menu', {uuid: UUID.control, hint: 'The sidebar can show it instead', keywords: 'month date move'});
        choice('theme', S.control, 'theme', 'Style', THEMES, {uuid: UUID.control, keywords: 'dark light'});
        toggle('anim', S.control, 'animations', 'Animations', {uuid: UUID.control});
        group = 'Notifications';
        toggle('banners', S.control, 'banners', 'Glass notifications', {uuid: UUID.control, keywords: 'banner popup'});
        toggle('swipe', S.control, 'swipe', 'Swipe one away', {uuid: UUID.control, hint: 'It stays in the clock menu', keywords: 'banner'});
        toggle('dots', S.control, 'dots', 'Dots, not numbers, on dock icons', {uuid: UUID.control, keywords: 'badge dock'});

        part = 'windows'; group = 'Closing';
        choice('close', S.dissolve, 'style', 'A closing window becomes', [['mist', 'Mist'], ['pixels', 'Pixels'], ['fade', 'Fade'], ['random', 'Any']], {uuid: UUID.dissolve, keywords: 'dissolve effect animation'});
        range('closetime', S.dissolve, 'duration', 'Takes', 150, 2000, 50, ms, {uuid: UUID.dissolve, keywords: 'dissolve duration speed close'});
        toggle('closeown', S.dissolve, 'keep-own-timing', 'Always exactly that long', {uuid: UUID.dissolve, hint: 'Even if animations are sped up elsewhere'});
        group = 'Minimising';
        range('lamp', S.lamp, 'duration', 'Magic lamp takes', 100, 1500, 50, ms, {uuid: UUID.lamp, keywords: 'minimize genie effect'});
        group = 'Alt+Tab and menus';
        toggle('liquid', S.glass, 'liquid-switchers', 'Liquid glass Alt+Tab', {uuid: UUID.glass, keywords: 'switcher'});
        range('tabsize', S.glass, 'switcher-icon-size', 'Alt+Tab icon size', 32, 96, 4, px, {uuid: UUID.glass, keywords: 'switcher'});
        toggle('readable', S.glass, 'popovers', 'Readable menus', {uuid: UUID.glass, hint: 'A tint that keeps text clear over any window', keywords: 'glass contrast'});
        toggle('clear', S.glass, 'clear-menus', 'See-through menus', {uuid: UUID.glass, when: 'windows.readable', keywords: 'transparent glass'});

        part = 'lock'; group = null;
        range('length', S.unlock, 'length', 'Unlock after this many characters', 0, 40, 1, v => (v ? `${v}` : 'off'), {uuid: UUID.unlock, hint: 'No Enter needed. Only the number is kept.', keywords: 'password auto'});

        if (GLib.find_program_in_path('kitty') || S.kitty.state.text) {
            part = 'terminal'; group = 'kitty';
            const num = {read: Number};
            range('size', S.kitty, 'font_size', 'Text size', 6, 24, 0.5, v => `${v} pt`, {...num, write: v => v.toFixed(1), keywords: 'font kitty'});
            range('opacity', S.kitty, 'background_opacity', 'Background', 0.3, 1, 0.05, v => (v >= 1 ? 'solid' : pct(v)), {...num, write: v => String(v), keywords: 'transparent opacity kitty'});
            choice('cursor', S.kitty, 'cursor_shape', 'Cursor', [['block', 'Block'], ['beam', 'Beam'], ['underline', 'Line']], {keywords: 'caret kitty'});
            toggle('blink', S.kitty, 'cursor_blink_interval', 'Blinking cursor', {read: v => (typeof v === 'boolean' ? v : Number.parseFloat(v) !== 0), write: v => (v ? '-1' : '0'), keywords: 'caret kitty'});
            toggle('copy', S.kitty, 'copy_on_select', 'Selecting text copies it', {read: v => (typeof v === 'boolean' ? v : !['no', 'n', 'false'].includes(v)), write: v => (v ? 'clipboard' : 'no'), keywords: 'clipboard kitty'});
            range('scroll', S.kitty, 'scrollback_lines', 'Lines to scroll back', 1000, 100000, 1000, v => v.toLocaleString(), {...num, write: v => String(v), hint: 'New windows only', keywords: 'history kitty'});
        }
        const schemes = this._schemes();
        if (schemes.length > 1) {
            part = 'terminal'; group = 'micro';
            choice('scheme', S.micro, 'colorscheme', 'Editor colours', schemes, {hint: 'The next file you open', keywords: 'theme colorscheme editor'});
        }

        part = 'look'; group = null;
        toggle('motion', S.interface, 'enable-animations', 'Animations everywhere', {hint: 'Off stops motion in every app', keywords: 'reduce motion'});
        range('cursor', S.interface, 'cursor-size', 'Pointer size', 16, 64, 8, px, {keywords: 'mouse'});
        toggle('battery', S.interface, 'show-battery-percentage', 'Battery percentage', {keywords: 'power laptop'});
        return rows;
    }

    // My colour schemes, plus whichever is in use now.
    _schemes() {
        const names = [];
        const nice = n => ({'gg-gnome': 'GNOME', 'gg-vscode': 'VS Code', 'gg-onedark': 'One Dark'}[n] ?? n);
        const dir = GLib.build_filenamev([CONFIG, 'micro', 'colorschemes']);
        if (GLib.file_test(dir, GLib.FileTest.IS_DIR)) {
            const d = GLib.Dir.open(dir, 0);
            for (let n = d.read_name(); n; n = d.read_name()) {
                if (n.endsWith('.micro'))
                    names.push(n.slice(0, -6));
            }
        }
        const now = this.stores.micro.get('colorscheme');
        if (names.length && now && !names.includes(now))
            names.push(now);
        return names.sort().map(n => [n, nice(n)]);
    }

    // is this row of any use right now?
    applies(setting) {
        const w = setting.when;
        return !w || (typeof w === 'string' ? !this.settings.get(w)?.available || Boolean(this.v(w)) : w(this));
    }
}
