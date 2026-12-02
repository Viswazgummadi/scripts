// SPDX-License-Identifier: GPL-3.0-or-later
// Pop-up notifications (banners) in the same glass as the cards in the clock menu: a glass board
// under the banner's spot, following it while it drops in and slides away.
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {GlassBoard} from './board.js';
import {glassParams} from './theme.js';

const RADIUS = 20;

export class BannerControl {
    constructor({config, dark}) {
        this._config = config;
        const tray = Main.messageTray;
        this._bin = tray._bannerBin;
        this._board = new GlassBoard({
            params: r => glassParams(config.v, dark(), r),
            name: 'lc-banner-board',
            track: b => this._track(b),
        });
        this._bin.insert_child_at_index(this._board, 0);
        this._bin.connectObject(
            'child-added', (bin, child) => this._added(child),
            'child-removed', () => this._sync(),
            this);
        for (const child of this._bin.get_children())
            this._added(child);
    }

    _banner() {
        return this._bin.get_children().find(c => c !== this._board && c.has_style_class_name?.('notification-banner')) ?? null;
    }

    _added(child) {
        if (child === this._board)
            return;
        // the board stays under whatever GNOME puts in the bin
        this._bin.set_child_below_sibling(this._board, null);
        child.add_style_class_name?.('lc-banner');
        this._sync();
    }

    _sync() {
        const on = Boolean(this._banner());
        if (on && !this._board.active)
            this._board.activate();
        else if (!on && this._board.active) {
            this._board.deactivate();
            this._board.setPieces([]);
        }
    }

    _track(board) {
        const banner = this._banner();
        const r = banner && board.rectOf(banner);
        return r ? [{key: 'banner', ...r, radius: RADIUS}] : [];
    }

    restyle() {
        this._board.restyle();
    }

    destroy() {
        this._bin.disconnectObject(this);
        this._banner()?.remove_style_class_name?.('lc-banner');
        this._board.deactivate();
        this._board.destroy();
        this._bin = this._board = null;
    }
}
