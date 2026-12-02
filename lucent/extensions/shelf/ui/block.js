// SPDX-License-Identifier: GPL-3.0-or-later
// One block of the sidebar: a piece of liquid glass with a soft shadow, holding whatever content
// it is given (the notes, the player, the downloads), cut to rounded corners.
//
//   actor ─┬ shadow   (soft drop shadow, solid base hidden under the glass)
//          ├ glass    (the screen behind it, blurred; liquid.js)
//          └ content  (the block's own widgets)
//
// The glass shows the piece of the screen under the block, so it must know where the block is:
// after every layout, and whenever the block or the column holding it slides.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {Glass, roundCorners} from '../liquid.js';
import {glassParams} from './theme.js';

export class GlassBlock {
    constructor({content, radius, styleClass, config, column}) {
        this._config = config;
        this.radius = radius;
        this._originId = 0;
        this._originX = this._originY = null;

        this.actor = new St.Widget({style_class: `ln-block ${styleClass}`, reactive: true,
            layout_manager: new Clutter.BinLayout()});
        this._shadow = new St.Widget({style_class: 'ln-shadow', x_expand: true, y_expand: true});
        this._shadow.set_style(`border-radius: ${radius}px;`);
        this.glass = new Glass();
        this.content = content;
        content.x_expand = content.y_expand = true;
        for (const a of [this._shadow, this.glass, content])
            this.actor.add_child(a);
        roundCorners(content, radius);

        // not from inside the layout itself: moving the glass's picture there leaves it marked as
        // needing a layout it then never gets
        this.actor.connect('notify::allocation', () => this._laterSyncOrigin());
        // the column (ui/column.js) slides every block at once
        const slide = column.actor;
        for (const a of [this.actor, slide]) {
            a.connectObject('notify::translation-x', () => this.syncOrigin(),
                'notify::translation-y', () => this.syncOrigin(), this);
        }
        this._slide = slide;
    }

    applyTheme(dark) {
        this.glass.configure(glassParams(this._config.v, dark, this.radius));
    }

    // Take a fresh picture of what is behind (the windows may have changed).
    buildGlass() {
        this.glass.teardown();
        this.glass.build();
        this._originX = this._originY = null;
        this.syncOrigin();
    }

    teardownGlass() {
        this.glass.teardown();
    }

    _laterSyncOrigin() {
        if (this._originId)
            return;
        // an idle, not a "later": those wait for a next frame, and a block at rest may draw none
        this._originId = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            this._originId = 0;
            this.syncOrigin();
            return GLib.SOURCE_REMOVE;
        });
    }

    syncOrigin() {
        // before its first layout the block has no place on screen; the allocation brings us back.
        // (has_allocation() will not do: it is also false while a new layout is merely pending.)
        if (!this.actor || this.actor.get_allocation_box().get_width() <= 0)
            return;
        const [x, y] = this.actor.get_transformed_position();
        if (!Number.isFinite(x) || !Number.isFinite(y))
            return;
        if (x === this._originX && y === this._originY)
            return;
        this._originX = x;
        this._originY = y;
        this.glass.setOrigin(x, y);
    }

    destroy() {
        if (this._originId)
            GLib.source_remove(this._originId);
        this._originId = 0;
        this._slide?.disconnectObject(this);
        this._slide = null;
        this.glass.teardown();
        this.actor.destroy();
        this.actor = null;
    }
}
