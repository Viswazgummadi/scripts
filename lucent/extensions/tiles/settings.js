// SPDX-License-Identifier: GPL-3.0-or-later
// The settings of Lucent Tiles and their defaults. They live in ~/.config/lucent-tiles/layout.json,
// which the extension re-reads whenever it is saved. Plain data: imported by the extension and by
// the preferences window alike.
import GLib from 'gi://GLib';

export const DIR = GLib.build_filenamev([GLib.get_user_config_dir(), 'lucent-tiles']);
export const FILE = GLib.build_filenamev([DIR, 'layout.json']);

export const DEFAULTS = {
    _help: [
        'Saved changes apply immediately.',
        'style: "tile" (tight spacing below; highlights come from the shell theme) or "plain" (theme spacing too).',
        'gap: px between tiles. hpadding: px of padding inside every top-bar button (GNOME uses 12).',
        'trayHpadding: px around each tray-drawer icon (default: same as hpadding).',
        'resizeMs / revealMs: how long resizing / showing take.',
        'Each tile goes either next to another panel item: {"after": "clock"} / {"before": "clock"}',
        '  (items: clock, quickSettings, activities, keyboard, a11y, or another tile: system),',
        '  or into a panel box: {"box": "left" | "center" | "right", "index": 0} (negative index = from the end).',
        'bar: every item of the bar by side, in order: {"left": [...], "center": [...], "right": [...], "tray": [... behind the arrow]}',
        '  (arrange them in the Goldengate app). It wins over "tiles" and over the drawer\'s lists; null: those count.',
        'drawer: which panel items hide behind the tray arrow ("include", * wildcards; role names such as',
        '  "appindicator-*" for tray icons, "clipboardIndicator"), which stay on the bar ("pinned"),',
        '  and after how many idle seconds it closes by itself ("autoCloseSec", 0 = never).',
    ],
    style: 'tile',
    gap: 2,
    hpadding: 8,
    resizeMs: 280,
    revealMs: 320,
    tiles: {
        system: {box: 'right', index: 0},
        drawer: {before: 'quickSettings'},
    },
    bar: null,
    drawer: {
        include: ['appindicator-*', 'clipboardIndicator'],
        pinned: [],
        autoCloseSec: 6,
    },
};
