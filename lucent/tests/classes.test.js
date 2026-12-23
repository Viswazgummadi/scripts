// SPDX-License-Identifier: GPL-3.0-or-later
import {equal} from '../tools/assert.js';
import {swapClasses} from '../shared/classes.js';

const OURS = ['x-dark', 'x-light', 'x-clear'];

function actor(style) {
    let value = style;
    return {
        writes: 0,
        get style_class() {
            return value;
        },
        set style_class(v) {
            value = v;
            this.writes++;
        },
    };
}

export const tests = {
    'classes are swapped in one change, and those of others stay'() {
        const a = actor('shell x-dark other');
        swapClasses(a, OURS, ['x-light', 'x-clear']);
        equal(a.style_class, 'shell other x-light x-clear');
        equal(a.writes, 1);
    },
    'nothing is written when nothing changes'() {
        const a = actor('shell x-light');
        swapClasses(a, OURS, ['x-light']);
        equal(a.writes, 0);
        const none = actor(null);
        swapClasses(none, OURS);
        equal(none.writes, 0);
    },
    'all of ours come off'() {
        const a = actor('x-clear shell x-light');
        swapClasses(a, OURS);
        equal(a.style_class, 'shell');
        equal(a.writes, 1);
    },
};
