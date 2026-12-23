// SPDX-License-Identifier: GPL-3.0-or-later
// How a hotspot can run on a computer with one Wi-Fi card: beside the network the card is on, or
// alone. One radio can do both only on one channel, so the hotspot takes the network's channel.

// Where: 'beside' (an interface of its own, Wi-Fi stays) or 'alone' (the card itself, Wi-Fi goes).
// connected: the card is on a network; helper: the service that adds the interface is installed.
export function modeFor({connected, helper}) {
    return connected && helper ? 'beside' : 'alone';
}

// The band and channel NetworkManager needs for a frequency in MHz; null where a hotspot saved
// with a WPA2 password cannot run (6 GHz) or the frequency is not known.
export function channelFor(mhz) {
    if (mhz === 2484)
        return {band: 'bg', channel: 14};
    if (mhz >= 2412 && mhz <= 2472)
        return {band: 'bg', channel: (mhz - 2407) / 5};
    if (mhz >= 5160 && mhz <= 5885)
        return {band: 'a', channel: (mhz - 5000) / 5};
    return null;
}

const number = address => address.split('.').reduce((n, part) => n * 256 + Number(part), 0);

function overlap(a, aPrefix, b, bPrefix) {
    const size = 2 ** (32 - Math.min(aPrefix, bPrefix));
    return Math.floor(number(a) / size) === Math.floor(number(b) / size);
}

// An address for the hotspot (/24) outside every network this computer is on. NetworkManager's own
// choice is 10.42.0.1, which is also what the network has when it is another computer's hotspot.
export function addressFor(used) {
    const free = ['10.42.0.1', '10.42.1.1', '10.42.2.1', '192.168.142.1', '192.168.143.1', '172.29.42.1'];
    return free.find(a => !used.some(u => overlap(a, 24, u.address, u.prefix))) ?? null;
}
