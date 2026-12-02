// SPDX-License-Identifier: GPL-3.0-or-later
// One page inside the panel:
//
//   section ─┬ header    [tile] Title
//            ├ meta      Tue 1 Dec · 3 of 7 done  ━━━━━━──────
//            └ blocks    the page (PageView)
//
// A page shows only while it holds something, or while it is being written in. Today's tile is
// the day of the month.
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {progress} from '../core/blocks.js';
import {dayLabel} from '../core/dates.js';
import {longDay, parseTask} from '../core/tasks.js';
import {PageView} from './pageview.js';
import {SMOOTH, icon, ms} from './theme.js';

const LOOK = {
    overdue: {icon: 'alarm-symbolic', title: 'Overdue'},
    today: {day: true, title: 'Today'},
    upcoming: {icon: 'x-office-calendar-symbolic', title: 'Upcoming'},
    someday: {icon: 'document-open-recent-symbolic', title: 'Someday'},
    scratch: {icon: 'document-edit-symbolic', title: 'Scratch'},
};

const tasks = n => (n === 1 ? '1 task' : `${n || 'No'} tasks`);

export class Section {
    constructor({panel, layer, config, scope}) {
        this._panel = panel;
        this._layer = layer;
        this._config = config;
        this.scope = scope;
        this.page = null;
        this._pageId = 0;
        const look = LOOK[scope];

        this.actor = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'ln-section',
            x_expand: true, reactive: true});
        this.actor._lnSection = this;

        this._header = new St.BoxLayout({style_class: 'ln-header', x_expand: true});
        this._day = look.day ? new St.Label({style_class: 'ln-tile-day', x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER}) : null;
        const tile = new St.Bin({style_class: `ln-tile ln-tile-${scope}`, y_align: Clutter.ActorAlign.CENTER,
            child: this._day ?? icon(look.icon, 14, 'ln-tile-icon')});
        const title = new St.Label({text: look.title, style_class: 'ln-title', y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        for (const a of [tile, title])
            this._header.add_child(a);
        // meta: the date and how far along the page is
        this._meta = new St.BoxLayout({style_class: 'ln-meta', x_expand: true});
        this._metaLabel = new St.Label({style_class: 'ln-meta-label', y_align: Clutter.ActorAlign.CENTER});
        this._bar = new St.Widget({style_class: 'ln-bar', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._fill = new St.Widget({style_class: 'ln-bar-fill', width: 0});
        this._bar.add_child(this._fill);
        this._bar.connect('notify::allocation', () => this._syncBar(false));
        this._meta.add_child(this._metaLabel);
        this._meta.add_child(this._bar);

        this.view = new PageView({widget: this, layer, config});

        for (const a of [this._header, this._meta, this.view.actor])
            this.actor.add_child(a);
    }

    // ---- the page -------------------------------------------------------------------------------
    setPage(page) {
        if (this.page === page)
            return;
        if (this.page)
            this.page.disconnect(this._pageId);
        this.page = page;
        this._pageId = page.connect(() => this.contentChanged());
        this.view.bind(page);
        this.contentChanged();
    }

    contentChanged() {
        if (!this.page)
            return;
        this._syncMeta();
        this.syncShown();
    }

    // Shown while it holds something, or while it is the page being written in (so it does not
    // vanish under the caret when its last line is cleared).
    syncShown() {
        if (!this.page)
            return;
        const shown = this._layer.sessionWidget === this ||
            this.page.blocks.some(b => b.type === 'divider' || b.text.trim());
        if (this.actor.visible !== shown)
            this.actor.visible = shown;
        this._panel.sectionsChanged();
        this._panel.queueResize();
    }

    get panel() {
        return this._panel;
    }

    // The block list wants a row on screen.
    reveal(actor) {
        this._panel.scrollTo(actor);
    }

    _syncMeta() {
        const p = progress(this.page.blocks);
        const today = this._layer.today;
        const open = this.page.blocks.filter(b => b.type === 'todo' && !b.done && b.text.trim() && !b.depth);
        let label;
        if (this._day)
            this._day.text = String(today.getDate());
        if (this.scope === 'today') {
            label = dayLabel(today);
        } else if (this.scope === 'upcoming') {
            const next = open.map(b => parseTask(b.text, today).date).filter(Boolean).sort((a, b) => a - b)[0];
            label = next ? `Next: ${longDay(next, today)}` : 'Nothing planned';
        } else if (this.scope === 'overdue' || this.scope === 'someday') {
            label = tasks(open.length);
        } else {
            const n = this.page.blocks.filter(b => b.type !== 'divider' && b.text.trim()).length;
            label = n === 1 ? '1 note' : `${n || 'No'} notes`;
        }
        // progress is for the day; elsewhere it would only count ticked tasks waiting to leave
        if (this.scope !== 'today' && this.scope !== 'scratch')
            p.total = 0;
        if (p.total)
            label += ` · ${p.done} of ${p.total} done`;
        this._metaLabel.text = label;
        this._ratio = p.total ? p.done / p.total : 0;
        this._bar.visible = p.total > 0;
        if (p.total && p.done === p.total)
            this._bar.add_style_pseudo_class('complete');
        else
            this._bar.remove_style_pseudo_class('complete');
        this._syncBar(true);
    }

    _syncBar(animate) {
        const w = this._bar.get_allocation_box().get_width();
        const target = Math.round(w * (this._ratio ?? 0));
        if (target === this._fillTarget)
            return;
        this._fillTarget = target;
        if (!animate || !this._bar.mapped) {
            this._fill.remove_all_transitions();
            this._fill.width = target;
            return;
        }
        this._fill.ease({width: target, duration: ms(320, this._config.v), mode: SMOOTH});
    }

    sessionEnded() {
        this.view.commit();
    }

    destroy() {
        if (this.page)
            this.page.disconnect(this._pageId);
        this.view.destroy();
        this.actor.destroy();
        this.actor = null;
        this._layer = this._panel = null;
    }
}
