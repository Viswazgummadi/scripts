// SPDX-License-Identifier: GPL-3.0-or-later
// Where everything in Quick Settings goes: separate blocks one under the other, each holding its
// items. Pure arithmetic (tests/).
//
//   ┌ header ───────────────────────┐   pencil left; Screenshot, Settings, Lock, Power right
//   │ (the Power list, when open)   │   opens under the buttons, inside the block
//   └───────────────────────────────┘
//   ┌ tiles ────────────────────────┐   two columns; a tile spanning two takes a row
//   │ [tile] [tile]                 │   an open list (GNOME's submenu) opens under its row,
//   │ [tile] [tile]                 │   inside the block, pushing the rows below down
//   └───────────────────────────────┘
//   ┌ sliders ──────────────────────┐   volume, microphone, brightness: one per row
//   └───────────────────────────────┘
//   ┌ extras ───────────────────────┐   anything else full-width (background apps)
//   └───────────────────────────────┘
//   ┌ more (edit mode) ─────────────┐   a title row, then the hidden tiles, two columns
//   └───────────────────────────────┘
//
// A block with nothing in it is left out (no gap either).

export const BLOCKS = ['header', 'tiles', 'sliders', 'extras', 'more'];

// spec: {width, pad, gap, rowGap, colGap, columns,
//        header: {height, menu (open list height, 0)} | null,
//        tiles / sliders / extras / more: [{key, span (columns), height, menu (open list height, 0)}],
//        moreTitle: height of the "More tiles" row (when more has items)}
// Returns {height, blocks: {name: rect}, items: {key: rect}, menus: {key: y where its list starts}}.
export function layout(spec) {
    const {width, pad, gap, columns = 2} = spec;
    const rowGap = spec.rowGap ?? 8;
    const colGap = spec.colGap ?? 8;
    const inner = Math.max(0, width - 2 * pad);
    const colWidth = Math.floor((inner - (columns - 1) * colGap) / columns);
    const blocks = {};
    const items = {};
    const menus = {};
    let y = 0;
    let first = true;

    const open = () => {
        if (!first)
            y += gap;
        first = false;
        return y;
    };

    // a grid of items inside a block, starting at y (the block's inner top)
    const grid = (list, cols) => {
        let row = [];
        let used = 0;
        const rows = [];
        for (const it of list) {
            const span = Math.max(1, Math.min(it.span ?? 1, cols));
            if (used + span > cols) {
                rows.push(row);
                row = [];
                used = 0;
            }
            row.push({...it, span});
            used += span;
            if (used === cols) {
                rows.push(row);
                row = [];
                used = 0;
            }
        }
        if (row.length)
            rows.push(row);
        rows.forEach((r, i) => {
            if (i > 0)
                y += rowGap;
            const h = Math.max(...r.map(it => it.height ?? 0));
            let col = 0;
            for (const it of r) {
                const w = cols === 1 ? inner : colWidth * it.span + colGap * (it.span - 1);
                const x = pad + (cols === 1 ? 0 : col * (colWidth + colGap));
                items[it.key] = {x, y, width: w, height: h};
                col += it.span;
            }
            const menu = Math.max(0, ...r.map(it => it.menu ?? 0));
            if (menu > 0) {
                for (const it of r) {
                    if (it.menu)
                        menus[it.key] = y + h;
                }
            }
            y += h + menu;
        });
    };

    const block = (name, fill) => {
        const top = open();
        y += pad;
        fill();
        y += pad;
        blocks[name] = {x: 0, y: top, width, height: y - top};
    };

    if (spec.header)
        block('header', () => {
            items.header = {x: pad, y, width: inner, height: spec.header.height};
            y += spec.header.height;
            if (spec.header.menu > 0) {
                menus.header = y;
                y += spec.header.menu;
            }
        });
    if (spec.tiles?.length)
        block('tiles', () => grid(spec.tiles, columns));
    if (spec.sliders?.length)
        block('sliders', () => grid(spec.sliders, 1));
    if (spec.extras?.length)
        block('extras', () => grid(spec.extras, 1));
    if (spec.more?.length)
        block('more', () => {
            const t = spec.moreTitle ?? 0;
            items.moreTitle = {x: pad, y, width: inner, height: t};
            y += t + (t ? rowGap : 0);
            grid(spec.more, columns);
        });

    return {height: y, blocks, items, menus};
}

// The slot (index among `rects`, in reading order) a point falls in when dropping a dragged tile:
// the slot whose centre is nearest, then before or after it by which half the point is in.
export function dropIndex(rects, x, y) {
    if (!rects.length)
        return 0;
    let best = 0;
    let bestD = Infinity;
    rects.forEach((r, i) => {
        const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
        const d = (cx - x) ** 2 + ((cy - y) * 1.5) ** 2; // rows count a little more than columns
        if (d < bestD) {
            bestD = d;
            best = i;
        }
    });
    const r = rects[best];
    return x > r.x + r.width / 2 ? best + 1 : best;
}
