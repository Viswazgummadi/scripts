// SPDX-License-Identifier: GPL-3.0-or-later
// One page inside the panel:
//
//   section ─┬ header    Today ………………………… Tue 8 Dec
//            └ blocks    the page (PageView)
//
// A page shows only while it holds something, or while it is being written in. The word on the
// right of the title is the date for Today and how many items a list holds. A list
// (core/lists.js) has a fold arrow on its header: folded, only the header shows.
import Clutter from 'gi://Clutter';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from 'gi://St';
import {dayLabel} from '../core/dates.js';
import {isList} from '../core/lists.js';
import {PageView} from './pageview.js';
import {SMOOTH, icon, ms} from './theme.js';

const TITLES = {overdue: 'Overdue', today: 'Today', upcoming: 'Upcoming', someday: 'Someday', scratch: 'Scratch'};

export class Section {
    constructor({panel, layer, config, scope, name = null}) {
        this._panel = panel;
        this._layer = layer;
        this._config = config;
        this.scope = scope;
        this.list = isList(scope);
        this.page = null;
        this._pageId = 0;

        this.actor = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: `ln-section ln-${this.list ? 'list' : scope}`, x_expand: true, reactive: true});
        this.actor._lnSection = this;

        this._header = new St.BoxLayout({style_class: 'ln-header', x_expand: true});
        const title = new St.Label({text: this.list ? name : TITLES[scope], style_class: 'ln-title',
            y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._detail = new St.Label({style_class: 'ln-detail', y_align: Clutter.ActorAlign.CENTER});
        for (const a of [title, this._detail])
            this._header.add_child(a);
        if (this.list) {
            this._fold = new St.Button({style_class: 'ln-chevron ln-list-fold', can_focus: false,
                y_align: Clutter.ActorAlign.CENTER, accessible_name: 'Fold'});
            this._foldIcon = icon('pan-end-symbolic', 12);
            this._foldIcon.pivot_point = new Graphene.Point({x: 0.5, y: 0.5});
            this._fold.set_child(this._foldIcon);
            this._fold.connect('clicked', () => this.toggleFold());
            this._header.add_child(this._fold);
        }
        this.view = new PageView({widget: this, layer, config});

        for (const a of [this._header, this.view.actor])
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
        this._syncDetail();
        this._syncFold(false);
        this.syncShown();
    }

    // ---- folding (lists) ----------------------------------------------------------------------------
    get folded() {
        return Boolean(this.list && this.page?.folded);
    }

    toggleFold() {
        if (!this.page)
            return;
        // a folded list cannot be written in
        if (!this.folded && this._layer.sessionWidget === this)
            this._layer.endSession({close: false});
        this._layer.store.setFolded(this.scope, !this.folded);
        this._syncFold(true);
        this._panel.queueResize();
    }

    _syncFold(animate) {
        if (!this.list)
            return;
        const folded = this.folded;
        this.view.actor.visible = !folded;
        this._fold.accessible_name = folded ? 'Unfold' : 'Fold';
        const angle = folded ? 0 : 90;
        if (animate)
            this._foldIcon.ease({rotation_angle_z: angle, duration: ms(160, this._config.v), mode: SMOOTH});
        else
            this._foldIcon.rotation_angle_z = angle;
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

    _syncDetail() {
        let text = '';
        if (this.scope === 'today') {
            text = dayLabel(this._layer.today);
        } else if (this.list) {
            const n = this.page.blocks.filter(x => !x.depth && x.type !== 'divider' && x.type !== 'heading' &&
                x.text.trim()).length;
            text = n === 1 ? '1 item' : n ? `${n} items` : '';
        }
        this._detail.text = text;
        this._detail.visible = Boolean(text);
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
