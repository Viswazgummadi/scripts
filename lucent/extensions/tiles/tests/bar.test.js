// SPDX-License-Identifier: GPL-3.0-or-later
import {equal} from '../../../tools/assert.js';
import {arrange, keyOf, wanted} from '../bar.js';

const now = {left: ['LogoMenu', 'spaces'], center: ['clock'], right: ['clip', 'system', 'drawer', 'quickSettings'], tray: ['tray:spotify']};

export const tests = {
    'names that last from one login to the next'() {
        equal(['dateMenu', 'lucent-tiles-system', 'quickSettings'].map(r => keyOf(r)), ['clock', 'system', 'quickSettings']);
        equal(keyOf('appindicator-:1.84/StatusNotifierItem', 'spotify-client'), 'tray:spotify-client');
        equal(keyOf('appindicator-:1.84/x', undefined), 'tray:icon');
    },
    'nothing chosen: null'() {
        equal([undefined, null, 'x', [], {}, {left: 3}].map(wanted), [null, null, null, null, null, null]);
        equal(wanted({left: ['a', 'a', 4], right: ['a', 'b']}), {left: ['a'], center: [], right: ['b'], tray: []});
    },
    'moved across sides, the rest stays where it is'() {
        equal(arrange(now, wanted({left: ['system'], center: ['drawer', 'clock']})),
            {left: ['system', 'LogoMenu', 'spaces'], center: ['drawer', 'clock'], right: ['clip', 'quickSettings'], tray: ['tray:spotify']});
    },
    'out of the tray, and into it'() {
        const a = arrange(now, wanted({right: ['quickSettings', 'tray:spotify'], tray: ['clip', 'gone']}));
        equal([a.right, a.tray], [['system', 'drawer', 'quickSettings', 'tray:spotify'], ['clip']]);
    },
    'a new item does not take the outer end'() {
        const chosen = wanted({...now});
        equal(arrange({...now, right: ['new', ...now.right]}, chosen).right, ['new', 'clip', 'system', 'drawer', 'quickSettings']);
        equal(arrange(now, chosen), now);
    },
};
