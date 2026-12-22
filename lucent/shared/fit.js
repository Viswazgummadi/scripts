// SPDX-License-Identifier: GPL-3.0-or-later
// One size rule for every monitor. Sizes are written for a 2560 x 1440 desktop (logical pixels:
// after GNOME's display scale) and are used unchanged there. On another monitor the large pieces
// (the launcher, the dock's icons) follow its size, but by less than the full difference: text
// keeps its size, and a small screen is also looked at from closer. Pure arithmetic (tests/).

const HEIGHT = 1440;
const SOFTEN = 0.6; // 0: the same pixels everywhere; 1: the same share of every screen
const MIN = 0.68;
const MAX = 1.3;

// How much larger or smaller than designed a piece is drawn on `monitor` ({width, height}).
// An ultrawide counts by its height, a portrait screen by its width (as a 16:9 screen that wide).
export function fit(monitor, {min = MIN, max = MAX} = {}) {
    if (!(monitor?.width > 0) || !(monitor?.height > 0))
        return 1;
    const height = Math.min(monitor.height, monitor.width * 9 / 16);
    return Math.max(min, Math.min(max, (height / HEIGHT) ** SOFTEN));
}
