// SPDX-License-Identifier: GPL-3.0-or-later
// The tile choice: ids, the saved order merged with the tiles that exist, moving and hiding.
import {equal, ok} from '../../../tools/assert.js';
import {DEFAULT_SHOWN, add, buttonsOf, hide, lookOf, merge, more, moveTo, reset, settingsFor, shown, tileId} from '../core/tiles.js';

// this machine: no modem, no VPN, an extension's toggle
const HERE = ['wired', 'wifi', 'hotspot', 'bluetooth', 'power-mode', 'night-light', 'dark-style', 'dnd', 'airplane'];

export const tests = {
    'ids come from the class, not the title'() {
        equal(tileId('NMWirelessToggle', 'MyHomeWiFi'), 'wifi');
        equal(tileId('LucentHotspotToggle'), 'hotspot');
        equal(tileId('CaffeineToggle', 'Caffeine'), 'ext:caffeinetoggle');
        equal(tileId('QuickToggle', 'Tailscale'), 'ext:tailscale');
        equal(tileId('QuickMenuToggle', '', 'vpn-symbolic'), 'ext:vpn-symbolic');
    },

    'settings pages'() {
        equal(settingsFor('bluetooth'), ['bluetooth']);
        equal(settingsFor('night-light'), ['display', 'night-light']);
        equal(settingsFor('ext:caffeinetoggle'), null);
    },

    'a new machine shows the default six, the rest under More'() {
        const m = merge(null, HERE);
        equal(m.tiles, DEFAULT_SHOWN);
        equal(shown(m.tiles, HERE), DEFAULT_SHOWN);
        equal(more(m.tiles, HERE), ['dark-style', 'dnd', 'airplane']);
        ok(m.changed, 'first run is saved');
    },

    'a tile seen for the first time is shown, at the end'() {
        const first = merge(null, HERE);
        const m = merge(first, [...HERE, 'ext:tailscale']);
        equal(m.tiles.at(-1), 'ext:tailscale');
        ok(m.known.includes('ext:tailscale'));
        ok(m.changed);
        // and once known, hiding it sticks
        const hidden = {tiles: hide(m.tiles, 'ext:tailscale'), known: m.known};
        const again = merge(hidden, [...HERE, 'ext:tailscale']);
        equal(again.tiles.includes('ext:tailscale'), false);
        equal(again.changed, false);
    },

    'a GNOME tile that turns up later (new hardware) is not forced in'() {
        const m = merge(merge(null, HERE), [...HERE, 'mobile']);
        equal(m.tiles.includes('mobile'), false);
        equal(more(m.tiles, [...HERE, 'mobile']).includes('mobile'), true);
    },

    'absent tiles keep their place but are not shown'() {
        const saved = {tiles: ['wired', 'mobile', 'wifi'], known: []};
        const m = merge(saved, HERE);
        equal(m.tiles, ['wired', 'mobile', 'wifi']);
        equal(shown(m.tiles, HERE), ['wired', 'wifi']);
    },

    'duplicates and junk in the file go'() {
        equal(merge({tiles: ['wifi', 'wifi', 3, '', 'wired']}, HERE).tiles, ['wifi', 'wired']);
    },

    'moving among the shown tiles, absent ones stay with their neighbour'() {
        const tiles = ['wired', 'mobile', 'wifi', 'bluetooth'];
        equal(moveTo(tiles, HERE, 'bluetooth', 0), ['bluetooth', 'wired', 'mobile', 'wifi']);
        equal(moveTo(tiles, HERE, 'wired', 2), ['mobile', 'wifi', 'bluetooth', 'wired']);
        equal(moveTo(tiles, HERE, 'wired', 1), ['mobile', 'wifi', 'wired', 'bluetooth']);
    },

    'adding a hidden tile puts it after the last shown one'() {
        const tiles = ['wired', 'wifi', 'mobile'];
        equal(add(tiles, HERE, 'dnd'), ['wired', 'wifi', 'dnd', 'mobile']);
        equal(add([], HERE, 'dnd'), ['dnd']);
        equal(moveTo(['wifi'], HERE, 'dnd', 0), ['dnd', 'wifi']);
    },

    'reset keeps the tiles of other extensions'() {
        equal(reset([...HERE, 'ext:tailscale']), [...DEFAULT_SHOWN, 'ext:tailscale']);
    },

    'a look: its own, else everyone\'s, else GNOME\'s'() {
        equal(lookOf({}, 'wifi'), {size: 'medium', span: 2, shape: 'circle', icon: null, iconSize: 18});
        equal(lookOf({}, 'ext:x', true).span, 4);
        const v = {shape: 'soft', iconSize: 22, look: {wifi: {size: 'small', icon: 'a-symbolic'}, dnd: {shape: 'square'}}};
        equal(lookOf(v, 'wifi'), {size: 'small', span: 1, shape: 'soft', icon: 'a-symbolic', iconSize: 22});
        equal(lookOf(v, 'dnd').shape, 'square');
    },

    'junk in a look draws as usual'() {
        const v = {shape: 7, iconSize: 'big', look: {wifi: {size: 'toString', shape: null, icon: 4}}};
        equal(lookOf(v, 'wifi'), lookOf({}, 'wifi'));
        equal(lookOf({look: 'x', iconSize: 900}, 'wifi').iconSize, 28);
        equal(lookOf({iconSize: null}, 'wifi').iconSize, 18);
    },

    'header buttons: all by default, only real ones, in the order given, each once'() {
        const four = ['screenshot', 'settings', 'lock', 'power'];
        equal(buttonsOf({}), {left: ['edit'], right: four});
        equal(buttonsOf({buttons: ['power', 'nope', 'power', 'edit']}), {left: [], right: ['power', 'edit']});
        equal(buttonsOf({buttonsLeft: ['lock', 'edit'], buttons: ['power']}), {left: ['lock', 'edit'], right: ['power']});
        equal(buttonsOf({buttonsLeft: [], buttons: []}), {left: [], right: []});
    },
};
