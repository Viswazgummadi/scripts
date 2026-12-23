// SPDX-License-Identifier: GPL-3.0-or-later
// The hotspot beside Wi-Fi: when, on which channel, with which address.
import {equal} from '../../../tools/assert.js';
import {addressFor, channelFor, modeFor} from '../core/hotspot.js';

export const tests = {
    'beside Wi-Fi only when on a network and the helper is there'() {
        equal(modeFor({connected: true, helper: true}), 'beside');
        equal(modeFor({connected: true, helper: false}), 'alone');
        equal(modeFor({connected: false, helper: true}), 'alone');
    },

    'the channel follows the network'() {
        equal(channelFor(2462), {band: 'bg', channel: 11});
        equal(channelFor(2412), {band: 'bg', channel: 1});
        equal(channelFor(2484), {band: 'bg', channel: 14});
        equal(channelFor(5220), {band: 'a', channel: 44});
        equal(channelFor(5825), {band: 'a', channel: 165});
        equal(channelFor(5975), null);
        equal(channelFor(0), null);
    },

    'the address stays clear of the networks in use'() {
        equal(addressFor([]), '10.42.0.1');
        equal(addressFor([{address: '192.168.1.20', prefix: 24}]), '10.42.0.1');
        // on another computer's hotspot
        equal(addressFor([{address: '10.42.0.125', prefix: 24}]), '10.42.1.1');
        // a campus or office network that has all of 10.x
        equal(addressFor([{address: '10.7.3.9', prefix: 8}]), '192.168.142.1');
        equal(addressFor([{address: '1.2.3.4', prefix: 0}]), null);
    },
};
