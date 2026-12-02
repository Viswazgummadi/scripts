// SPDX-License-Identifier: GPL-3.0-or-later
// The Downloads block's reading of the Downloads folder, on a pretend folder and clock.
import {equal, ok} from '../../../tools/assert.js';
import {DONE_MS, DownloadWatch, STALL_MS, describe, fmtBytes} from '../core/downloads.js';

// files: name -> {size, mtime}; the clock is passed to scan()
function folder(files = {}) {
    return {
        files,
        list: () => Object.keys(files),
        stat: name => files[name.slice('/dl/'.length)] ?? null,
    };
}
const watch = fs => new DownloadWatch('/dl', fs);
const brief = list => list.map(d => [d.name, d.size, d.done, d.path]);

export const tests = {
    'sizes read like a person would say them'() {
        equal([fmtBytes(512), fmtBytes(12_400), fmtBytes(8_400_000), fmtBytes(840_000_000), fmtBytes(1_234_000_000)],
            ['1 KB', '12 KB', '8.4 MB', '840 MB', '1.2 GB']);
    },

    'a growing partial file is a download, under its final name'() {
        const fs = folder({'film.mkv.part': {size: 1000, mtime: 0}, 'notes.txt': {size: 5, mtime: 0}});
        equal(brief(watch(fs).scan(100)), [['film.mkv', 1000, false, '/dl/film.mkv.part']]);
    },

    'Chrome and other browsers are read too'() {
        const fs = folder({'a.iso.crdownload': {size: 1, mtime: 0}, 'b.zip.download': {size: 1, mtime: 0}});
        equal(watch(fs).scan(0).map(d => d.name), ['a.iso', 'b.zip']);
    },

    'the speed comes from what arrived between two looks'() {
        const fs = folder({'x.part': {size: 0, mtime: 0}});
        const w = watch(fs);
        equal(w.scan(0)[0].rate, 0);
        fs.files['x.part'] = {size: 8_000_000, mtime: 2000};
        const [d] = w.scan(2000);
        equal(d.rate, 4_000_000);
        equal(describe(d), '8.0 MB · 4.0 MB/s');
    },

    'an untouched partial file (paused, or left over) is not shown'() {
        const fs = folder({'old.part': {size: 10, mtime: 0}});
        equal(watch(fs).scan(STALL_MS + 1), []);
    },

    'a paused download comes back when it moves again'() {
        const fs = folder({'x.part': {size: 10, mtime: 0}});
        const w = watch(fs);
        equal(w.scan(STALL_MS + 1).length, 0);
        fs.files['x.part'] = {size: 20, mtime: STALL_MS + 2000};
        equal(w.scan(STALL_MS + 2000).length, 1);
    },

    'finished: shown as done for a moment under its final file, then gone'() {
        const fs = folder({'x.iso.part': {size: 10, mtime: 0}});
        const w = watch(fs);
        w.scan(0);
        delete fs.files['x.iso.part'];
        fs.files['x.iso'] = {size: 99, mtime: 1000};
        equal(brief(w.scan(1000)), [['x.iso', 99, true, '/dl/x.iso']]);
        equal(w.scan(1000 + DONE_MS - 1).length, 1);
        equal(w.scan(1000 + DONE_MS), []);
        ok(!w.busy);
    },

    'cancelled (no final file): just gone'() {
        const fs = folder({'x.part': {size: 10, mtime: 0}});
        const w = watch(fs);
        w.scan(0);
        delete fs.files['x.part'];
        equal(w.scan(500), []);
    },

    'a left-over partial file that disappears is not announced as downloaded'() {
        const fs = folder({'x.part': {size: 10, mtime: 0}});
        const w = watch(fs);
        w.scan(STALL_MS + 1);
        delete fs.files['x.part'];
        fs.files.x = {size: 10, mtime: 0};
        equal(w.scan(STALL_MS + 2), []);
    },

    'rows keep the order the downloads started in'() {
        const fs = folder({'b.part': {size: 1, mtime: 0}});
        const w = watch(fs);
        w.scan(0);
        fs.files['a.part'] = {size: 1, mtime: 100};
        equal(w.scan(100).map(d => d.name), ['b', 'a']);
    },

    'no folder: nothing'() {
        equal(new DownloadWatch('/none', {list: () => null, stat: () => null}).scan(0), []);
    },
};
