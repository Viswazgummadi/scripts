// SPDX-License-Identifier: GPL-3.0-or-later
// A Hotspot tile (GNOME has none). It switches the hotspot saved in Settings › Wi-Fi on and off;
// the name and password are set there, never here. With none saved yet, the tile opens that page.
//
// While the card is on a network, the hotspot gets an interface of its own (lucent-ap0) on the same
// channel, and Wi-Fi stays connected. Only root can add one, so a small service runs the access point
// (desktop/hotspot/ in Goldengate), and NetworkManager shares the internet on a bridge it is part
// of. Without that service, or when the card is on no network, the hotspot takes the card itself,
// and the tile says that Wi-Fi is off. With Wi-Fi switched off, switching the hotspot on switches
// Wi-Fi on first; switching it off leaves Wi-Fi as it is.
// The tile is there only when a Wi-Fi card can run a hotspot.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import NM from 'gi://NM';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';
import {QuickToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {addressFor, channelFor, modeFor} from '../core/hotspot.js';

const SUFFIX = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, import.meta.url, -1).slice(0, 8);

const HELPER = '/usr/local/libexec/lucent-hotspot';
const AP_INTERFACE = 'lucent-ap0'; // the access point the service runs; NetworkManager leaves it alone
const BRIDGE = 'lucent-br0'; // what the access point is a port of
const AF_INET = 2;

const isCancelled = e => Boolean(e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED));

function ignoreTimeout(e) {
    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.TIMED_OUT))
        throw e;
}

// on a network (its own hotspot does not count)
function isConnected(device) {
    return device.get_state() === NM.DeviceState.ACTIVATED &&
        !isHotspot(device.get_active_connection()?.get_connection());
}

function isHotspot(connection) {
    return connection?.get_setting_wireless?.()?.get_mode() === NM.SETTING_WIRELESS_MODE_AP;
}

// a hotspot running beside Wi-Fi
function isBeside(connection) {
    return connection?.get_interface_name() === BRIDGE;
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
        this._wait = 0;
        this._tidying = false;
        this._watched = null; // the active hotspot whose state we follow
        this.connect('clicked', () => this._toggle());
        this.connect('destroy', () => {
            this._watched?.disconnectObject(this);
            this._watched = null;
            this._cancel?.cancel();
            if (this._wait)
                GLib.source_remove(this._wait);
            this._wait = 0;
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
        return this._client?.get_devices().find(d => d instanceof NM.DeviceWifi && d.get_iface() !== AP_INTERFACE &&
            (d.get_capabilities() & NM.DeviceWifiCapabilities.AP)) ?? null;
    }

    // the interface the service added for the hotspot
    _apDevice() {
        return this._client?.get_devices().find(d => d.get_iface() === AP_INTERFACE) ?? null;
    }

    _saved() {
        return this._client?.get_connections().find(c => isHotspot(c)) ?? null;
    }

    _active() {
        return this._client?.get_active_connections().find(a => isHotspot(a.get_connection()) ||
            isBeside(a.get_connection())) ?? null;
    }

    _sync() {
        const device = this._device();
        this.visible = Boolean(device);
        const active = this._active();
        const on = Boolean(active);
        this.checked = on;
        if (!on)
            this._tidy();
        if (on) {
            const beside = isBeside(active.get_connection());
            const ready = active.get_state() === NM.ActiveConnectionState.ACTIVATED && !(beside && this._busy);
            const name = ssidOf(beside ? this._saved() : active.get_connection());
            this.subtitle = ready
                ? `${name || 'On'}${beside ? '' : ' · Wi-Fi off'}`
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
            this._deactivate(active).catch(e => {
                console.warn(`[lucent-control] hotspot off: ${e.message}`);
            }).finally(() => {
                this._busy = false;
                if (this._client)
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
            if (isCancelled(e))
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
        const helper = GLib.file_test(HELPER, GLib.FileTest.EXISTS);
        if (!this._client.wireless_enabled) {
            if (!this._client.wireless_hardware_enabled)
                throw new Error('Wi-Fi is switched off by the hardware switch.');
            this.subtitle = 'Turning on Wi-Fi…';
            await this._setProperty(NM.DBUS_PATH, NM.DBUS_INTERFACE, 'WirelessEnabled', true);
            // the card cannot take a connection before it is up
            await this._until(() => device.get_state() >= NM.DeviceState.DISCONNECTED, 10000,
                'Wi-Fi did not come on in time.');
            // give it the time to join a network it knows, to run beside that one
            if (helper)
                await this._until(() => isConnected(device), 10000, '').catch(ignoreTimeout);
        }
        this.subtitle = 'Starting…';
        if (modeFor({connected: isConnected(device), helper}) === 'beside') {
            try {
                await this._startBeside(saved, device);
                return;
            } catch (e) {
                // Taking the card would cut the internet the hotspot is there to share; with a
                // cable in, it does not.
                const main = this._client?.get_primary_connection();
                if (isCancelled(e) || !main || main.get_devices().includes(device))
                    throw e;
                console.warn(`[lucent-control] hotspot beside Wi-Fi: ${e.message}`);
            }
        }
        await new Promise((resolve, reject) => this._client.activate_connection_async(saved, device, null,
            this._cancel, (c, res) => {
                try {
                    resolve(c.activate_connection_finish(res));
                } catch (e) {
                    reject(e);
                }
            }));
    }

    // Run the hotspot on an interface of its own, so that the card stays on its network. The saved
    // hotspot is not changed; the service takes its name and password from it.
    async _startBeside(saved, device) {
        const place = channelFor(device.get_active_access_point()?.get_frequency() ?? 0);
        if (!place)
            throw new Error('The Wi-Fi network is on a band the hotspot cannot use. Join a 2.4 GHz network first.');
        const used = this._client.get_devices().flatMap(d => d.get_ip4_config()?.get_addresses() ?? [])
            .map(a => ({address: a.get_address(), prefix: a.get_prefix()}));
        const address = addressFor(used);
        if (!address)
            throw new Error('No free network address for the hotspot.');

        // the access point is a port of this bridge; NetworkManager gives out addresses on it and
        // shares the internet, and forgets it when it stops
        const bridge = NM.SimpleConnection.new();
        bridge.add_setting(new NM.SettingConnection({id: 'Hotspot beside Wi-Fi', uuid: NM.utils_uuid_generate(),
            type: NM.SETTING_BRIDGE_SETTING_NAME, interface_name: BRIDGE, autoconnect: false}));
        bridge.add_setting(new NM.SettingBridge({stp: false}));
        const ip4 = new NM.SettingIP4Config({method: NM.SETTING_IP4_CONFIG_METHOD_SHARED});
        ip4.add_address(NM.IPAddress.new(AF_INET, address, 24));
        bridge.add_setting(ip4);
        bridge.add_setting(new NM.SettingIP6Config({method: NM.SETTING_IP6_CONFIG_METHOD_DISABLED}));
        const options = new GLib.Variant('a{sv}', {persist: new GLib.Variant('s', 'volatile')});
        const active = await new Promise((resolve, reject) => this._client.add_and_activate_connection2(bridge, null, null,
            options, this._cancel, (c, res) => {
                try {
                    resolve(c.add_and_activate_connection2_finish(res)[0]);
                } catch (e) {
                    reject(e);
                }
            }));
        try {
            await this._until(() => {
                const state = active.get_state();
                if (state >= NM.ActiveConnectionState.DEACTIVATING)
                    throw new Error('The hotspot could not share the connection.');
                return state === NM.ActiveConnectionState.ACTIVATED;
            }, 15000, 'The hotspot did not start in time.');
            await this._unit('RestartUnit', device);
            // the bridge has a carrier once the access point is on the air
            await this._until(() => this._onAir(), 15000,
                `The hotspot could not start on channel ${place.channel}, the one Wi-Fi is on.${
                    place.band === 'a' ? ' Many cards allow a hotspot only on 2.4 GHz: join a 2.4 GHz network first.' : ''}`);
        } catch (e) {
            if (!isCancelled(e))
                await this._deactivate(active).catch(() => {});
            throw e;
        }
    }

    _onAir() {
        return Boolean(this._client?.get_devices().find(d => d.get_iface() === BRIDGE)?.get_carrier?.());
    }

    _deactivate(active) {
        return new Promise((resolve, reject) => this._client.deactivate_connection_async(active, null, (c, res) => {
            try {
                resolve(c.deactivate_connection_finish(res));
            } catch (e) {
                reject(e);
            }
        }));
    }

    // Take the hotspot's own interface away once nothing runs on it.
    _tidy() {
        const device = this._device();
        if (this._busy || this._tidying || !device || !this._apDevice())
            return;
        this._tidying = true;
        this._unit('StopUnit', device).catch(e => {
            if (!isCancelled(e))
                console.warn(`[lucent-control] hotspot interface: ${e.message}`);
        }).finally(() => {
            this._tidying = false;
        });
    }

    _unit(method, device) {
        return new Promise((resolve, reject) => Gio.DBus.system.call('org.freedesktop.systemd1',
            '/org/freedesktop/systemd1', 'org.freedesktop.systemd1.Manager', method,
            new GLib.Variant('(ss)', [`lucent-hotspot@${device.get_iface()}.service`, 'replace']),
            null, Gio.DBusCallFlags.NONE, 10000, this._cancel, (bus, res) => {
                try {
                    resolve(bus.call_finish(res));
                } catch (e) {
                    reject(e);
                }
            }));
    }

    _setProperty(path, iface, name, value) {
        return new Promise((resolve, reject) => this._client.dbus_set_property(path, iface, name,
            new GLib.Variant('b', value), 2000, this._cancel, (c, res) => {
                try {
                    resolve(c.dbus_set_property_finish(res));
                } catch (e) {
                    reject(e);
                }
            }));
    }

    // Wait until test() holds. It may throw to give up; the tile going away ends the wait.
    _until(test, timeout, message) {
        return new Promise((resolve, reject) => {
            const end = GLib.get_monotonic_time() + timeout * 1000;
            const step = () => {
                try {
                    this._cancel.set_error_if_cancelled();
                    if (test()) {
                        resolve();
                        return GLib.SOURCE_REMOVE;
                    }
                    if (GLib.get_monotonic_time() > end)
                        throw new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.TIMED_OUT, message);
                } catch (e) {
                    reject(e);
                    return GLib.SOURCE_REMOVE;
                }
                return GLib.SOURCE_CONTINUE;
            };
            if (step() === GLib.SOURCE_REMOVE)
                return;
            this._wait = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                const again = step();
                if (again === GLib.SOURCE_REMOVE)
                    this._wait = 0;
                return again;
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
