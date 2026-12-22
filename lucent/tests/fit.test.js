// SPDX-License-Identifier: GPL-3.0-or-later
import {close, equal, ok} from '../tools/assert.js';
import {fit} from '../shared/fit.js';

const at = (width, height, options) => fit({width, height}, options);

export const tests = {
    'nothing changes on the desktop the sizes were made for'() {
        equal(at(2560, 1440), 1);
    },
    'an ultrawide counts by its height'() {
        equal(at(3440, 1440), 1);
        equal(at(5120, 1440), 1);
    },
    'a smaller screen gets smaller pieces, but a larger share'() {
        const k = at(1920, 1080);
        ok(k < 1 && k > 1080 / 1440);
    },
    'a larger screen gets larger pieces, up to a limit'() {
        ok(at(3840, 2160) > 1);
        equal(at(7680, 4320), 1.3);
    },
    'a portrait screen counts by its width'() {
        close(at(1080, 1920), at(1080, 607.5));
    },
    'never below the least asked for, and 1 without a monitor'() {
        equal(at(800, 600), 0.68);
        equal(at(800, 600, {min: 0.8}), 0.8);
        equal(fit(null), 1);
    },
};
