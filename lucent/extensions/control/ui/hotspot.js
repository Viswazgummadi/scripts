// SPDX-License-Identifier: GPL-3.0-or-later
// A Hotspot tile (GNOME has none). It switches the hotspot saved in Settings › Wi-Fi on and off;
// the name and password are set there, never here. With none saved yet, the tile opens that page.
//
// The Wi-Fi card cannot be on a network and run a hotspot at once: while the hotspot is on, the
// tile says so, and NetworkManager takes the card off the network it was on. With Wi-Fi switched
// off, switching the hotspot on switches Wi-Fi on first; switching it off leaves Wi-Fi as it is.
// The tile is there only when a Wi-Fi card can run a hotspot.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import NM from 'gi://NM';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';
import {QuickToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

const SUFFIX = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, import.meta.url, -1).slice(0, 8);

function isHotspot(connection) {
    return connection?.get_setting_wireless?.()?.get_mode() === NM.SETTING_WIRELESS_MODE_AP;
}

function ssidOf(connection) {
    const bytes = connection?.get_setting_wireless?.()?.get_ssid();
    const data = bytes?.get_data?.();
    return data ? NM.utils_ssid_to_utf8(data) : '';
}

const LucentHotspotToggle = GObject.registerClass({GTypeName: `LucentHotspotToggle_${SUFFIX}`},
class LucentHotspotToggle extends QuickToggle {
    _init() {
        super._init({title: 'Hotspot', iconName: 'network-wireless-hotspot-symbolic', toggleMode: false});
        this.visible = false;
        this._client = null;
        this._busy = false;
        this._cancel = null;
        this._watched = null; // the active hotspot whose state we follow
        this.connect('clicked', () => this._toggle());
        this.connect('destroy', () => {
            this._watched?.disconnectObject(this);
            this._watched = null;
            this._device()?.disconnectObject(this);
            this._cancel?.cancel();
            this._client?.disconnectObject(this);
            this._client = null;
        });
        this._cancel = new Gio.Cancellable();
        NM.Client.new_async(this._cancel, (o, res) => {
            try {
                this._client = NM.Client.new_finish(res);
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.warn(`[lucent-control] NetworkManager: ${e.message}`);
                return;
            }
            this._client.connectObject(
                'notify::active-connections', () => this._sync(),
                'connection-added', () => this._sync(),
                'connection-removed', () => this._sync(),
                'device-added', () => this._sync(),
                'device-removed', () => this._sync(),
                this);
            this._sync();
        });
    }

    // the Wi-Fi card that can run a hotspot
    _device() {
        return this._client?.get_devices().find(d => d instanceof NM.DeviceWifi &&
            (d.get_capabilities() & NM.DeviceWifiCapabilities.AP)) ?? null;
    }

    _saved() {
        return this._client?.get_connections().find(isHotspot) ?? null;
    }

    _active() {
        return this._client?.get_active_connections().find(a => isHotspot(a.get_connection())) ?? null;
    }

    _sync() {
        const device = this._device();
        this.visible = Boolean(device);
        const active = this._active();
        const on = Boolean(active);
        this.checked = on;
        if (on) {
            const ready = active.get_state() === NM.ActiveConnectionState.ACTIVATED;
            const name = ssidOf(active.get_connection());
            this.subtitle = ready
                ? `${name || 'On'} · Wi-Fi off`
                : 'Starting…';
        } else {
            this.subtitle = this._saved() ? 'Off' : 'Set up in Settings';
        }
        if (active !== this._watched) {
            this._watched?.disconnectObject(this);
            this._watched = active;
            active?.connectObject('notify::state', () => this._sync(), this);
        }
    }

    _toggle() {
        if (!this._client || this._busy)
            return;
        const active = this._active();
        if (active) {
            this._busy = true;
            this._client.deactivate_connection_async(active, null, (c, res) => {
                this._busy = false;
                try {
                    c.deactivate_connection_finish(res);
                } catch (e) {
                    console.warn(`[lucent-control] hotspot off: ${e.message}`);
                }
                this._sync();
            });
            return;
        }
        const saved = this._saved();
        const device = this._device();
        if (!saved || !device) {
            // nothing saved yet: Settings › Wi-Fi has "Turn On Wi-Fi Hotspot…" in its menu
            Main.panel.statusArea.quickSettings.menu.close();
            Util.spawn(['gnome-control-center', 'wifi']);
            return;
        }
        this._busy = true;
        this._start(saved, device).catch(e => {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return; // the tile went away
            console.warn(`[lucent-control] hotspot on: ${e.message}`);
            Main.notifyError('Hotspot', e.message);
        }).finally(() => {
            this._busy = false;
            if (this._client)
                this._sync();
        });
    }

    async _start(saved, device) {
        if (!this._client.wireless_enabled) {
            if (!this._client.wireless_hardware_enabled)
                throw new Error('Wi-Fi is switched off by the hardware switch.');
            this.subtitle = 'Turning on Wi-Fi…';
            await new Promise((resolve, reject) => this._client.dbus_set_property(NM.DBUS_PATH, NM.DBUS_INTERFACE,
                'WirelessEnabled', new GLib.Variant('b', true), 2000, this._cancel, (c, res) => {
                    try {
                        resolve(c.dbus_set_property_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                }));
            await this._ready(device);
        }
        this.subtitle = 'Starting…';
        await new Promise((resolve, reject) => this._client.activate_connection_async(saved, device, null,
            this._cancel, (c, res) => {
                try {
                    resolve(c.activate_connection_finish(res));
                } catch (e) {
                    reject(e);
                }
            }));
    }

    // Wait until the card is up after Wi-Fi was switched on (it cannot take a connection before).
    _ready(device, timeout = 10000) {
        const up = () => device.get_state() >= NM.DeviceState.DISCONNECTED;
        if (up())
            return Promise.resolve();
        return new Promise((resolve, reject) => {
            let timer = 0;
            const done = error => {
                device.disconnectObject(this);
                if (timer)
                    GLib.source_remove(timer);
                timer = 0;
                if (error)
                    reject(error);
                else
                    resolve();
            };
            device.connectObject('state-changed', () => {
                if (up())
                    done();
            }, this);
            timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeout, () => {
                timer = 0;
                done(new Error('Wi-Fi did not come on in time.'));
                return GLib.SOURCE_REMOVE;
            });
        });
    }
});

export const HotspotIndicator = GObject.registerClass({GTypeName: `LucentHotspotIndicator_${SUFFIX}`},
class HotspotIndicator extends SystemIndicator {
    _init() {
        super._init();
        this._indicator = this._addIndicator();
        this._indicator.icon_name = 'network-wireless-hotspot-symbolic';
        this._toggle = new LucentHotspotToggle();
        // the top bar shows the hotspot icon while it runs
        this._toggle.bind_property('checked', this._indicator, 'visible', GObject.BindingFlags.SYNC_CREATE);
        this.quickSettingsItems.push(this._toggle);
    }

    destroy() {
        for (const item of this.quickSettingsItems)
            item.destroy();
        this.quickSettingsItems = [];
        super.destroy();
    }
});
