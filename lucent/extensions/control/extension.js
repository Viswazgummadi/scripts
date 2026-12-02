// SPDX-License-Identifier: GPL-3.0-or-later
// Lucent Control: Quick Settings, the clock menu and pop-up notifications in Lucent Shelf's
// liquid glass. Quick Settings becomes separate blocks with the tiles you choose (edit layout with
// the pencil), a Hotspot tile is added, and holding a tile (or right-click, Ctrl+click, Menu key)
// opens its page in Settings. While a menu of the bar is open, Alt+Tab and the other shortcuts
// still work (the menu steps aside). GNOME's own widgets keep doing the work.
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {Config} from './core/config.js';
import {BannerControl} from './ui/banners.js';
import {DateControl} from './ui/date.js';
import {HotspotIndicator} from './ui/hotspot.js';
import {MenuShortcuts} from './ui/menus.js';
import {QuickControl} from './ui/quick.js';
import {interfaceSettings, isDark} from './ui/theme.js';

const ROOT_CLASS = 'lucent-control';
const SIDES = ['lc-dark', 'lc-light'];

export default class LucentControlExtension extends Extension {
    enable() {
        this._iface = interfaceSettings();
        this._config = new Config(() => this._configChanged());
        const dark = () => isDark(this._config.v, this._iface);
        this._dark = dark;
        this._applyTheme();

        this._hotspot = new HotspotIndicator();
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._hotspot);
        this._quick = new QuickControl({config: this._config, dark});
        this._date = new DateControl({config: this._config, dark});
        this._shortcuts = new MenuShortcuts();
        this._syncBanners();

        this._iface.connectObject('changed::color-scheme', () => this._restyle(), this);
        St.Settings.get().connectObject('notify::high-contrast', () => this._restyle(), this);
    }

    disable() {
        this._iface?.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        this._shortcuts?.destroy();
        this._shortcuts = null;
        this._banners?.destroy();
        this._banners = null;
        this._date?.destroy();
        this._date = null;
        this._quick?.destroy();
        this._quick = null;
        this._hotspot?.destroy();
        this._hotspot = null;
        this._config?.destroy();
        this._config = null;
        Main.uiGroup.remove_style_class_name(ROOT_CLASS);
        for (const c of SIDES)
            Main.uiGroup.remove_style_class_name(c);
        this._iface = null;
        this._dark = null;
    }

    _applyTheme() {
        Main.uiGroup.add_style_class_name(ROOT_CLASS);
        const side = this._dark() ? 'lc-dark' : 'lc-light';
        for (const c of SIDES)
            Main.uiGroup[c === side ? 'add_style_class_name' : 'remove_style_class_name'](c);
    }

    _restyle() {
        this._applyTheme();
        this._quick?.restyle();
        this._date?.restyle();
        this._banners?.restyle();
    }

    _syncBanners() {
        const want = this._config.v.banners !== false;
        if (want && !this._banners)
            this._banners = new BannerControl({config: this._config, dark: this._dark});
        else if (!want && this._banners) {
            this._banners.destroy();
            this._banners = null;
        }
    }

    _configChanged() {
        this._applyTheme();
        this._quick?.configChanged();
        this._date?.configChanged();
        this._syncBanners();
        this._banners?.restyle();
    }
}
