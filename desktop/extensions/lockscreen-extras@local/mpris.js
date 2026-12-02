// Minimal MPRIS client: tracks every org.mpris.MediaPlayer2.* player on the session bus
// and reports the "current" one (playing beats paused, most recently changed wins).
// Plain D-Bus calls + signal subscriptions so destroy() really cleans everything up.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const PREFIX = 'org.mpris.MediaPlayer2.';
const PATH = '/org/mpris/MediaPlayer2';
const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';
const ROOT_IFACE = 'org.mpris.MediaPlayer2';
const SKIP = new Set(['org.mpris.MediaPlayer2.playerctld']); // a proxy that mirrors another player

export class MprisWatcher {
    constructor(onChange) {
        this._bus = Gio.DBus.session;
        this._onChange = onChange;
        this._players = new Map(); // well-known name -> state
        this._destroyed = false;
        this._cancellable = new Gio.Cancellable();

        this._subs = [
            this._bus.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus',
                'NameOwnerChanged', '/org/freedesktop/DBus', ROOT_IFACE,
                Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE,
                (c, s, p, i, sig, params) => {
                    const [name, , newOwner] = params.deepUnpack();
                    this._players.delete(name);
                    if (newOwner)
                        this._add(name, newOwner);
                    this._emit();
                }),
            this._bus.signal_subscribe(null, 'org.freedesktop.DBus.Properties',
                'PropertiesChanged', PATH, PLAYER_IFACE, Gio.DBusSignalFlags.NONE,
                (c, sender) => this._refreshOwner(sender)),
            this._bus.signal_subscribe(null, PLAYER_IFACE, 'Seeked', PATH, null,
                Gio.DBusSignalFlags.NONE,
                (c, sender, p, i, sig, params) => {
                    const st = this._byOwner(sender);
                    if (st) {
                        st.position = params.deepUnpack()[0];
                        st.positionAt = GLib.get_monotonic_time();
                        this._emit();
                    }
                }),
        ];

        this._call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'ListNames', null, reply => {
                for (const name of reply.deepUnpack()[0]) {
                    if (name.startsWith(PREFIX))
                        this._call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                            'GetNameOwner', new GLib.Variant('(s)', [name]),
                            r => this._add(name, r.deepUnpack()[0]));
                }
            });
    }

    _call(dest, path, iface, method, params, onReply) {
        this._bus.call(dest, path, iface, method, params, null, Gio.DBusCallFlags.NONE, 2000,
            this._cancellable, (conn, res) => {
                let reply;
                try {
                    reply = conn.call_finish(res);
                } catch {
                    return; // player went away / doesn't implement it / cancelled
                }
                if (!this._destroyed)
                    onReply?.(reply);
            });
    }

    _byOwner(owner) {
        for (const st of this._players.values()) {
            if (st.owner === owner)
                return st;
        }
        return null;
    }

    _add(name, owner) {
        if (SKIP.has(name) || this._players.has(name))
            return;
        const st = {
            name, owner, identity: name.slice(PREFIX.length).split('.')[0],
            status: 'Stopped', title: '', artists: [], album: '', artUrl: '', length: 0,
            position: 0, positionAt: GLib.get_monotonic_time(), canNext: false, canPrev: false,
            changedAt: 0,
        };
        this._players.set(name, st);
        this._call(name, PATH, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [ROOT_IFACE, 'Identity']), r => {
                st.identity = r.recursiveUnpack()[0] || st.identity;
                this._emit();
            });
        this._refresh(st);
    }

    _refreshOwner(owner) {
        const st = this._byOwner(owner);
        if (st)
            this._refresh(st);
    }

    _refresh(st) {
        this._call(st.name, PATH, 'org.freedesktop.DBus.Properties', 'GetAll',
            new GLib.Variant('(s)', [PLAYER_IFACE]), r => {
                if (this._players.get(st.name) !== st)
                    return;
                const p = r.recursiveUnpack()[0];
                const m = p.Metadata ?? {};
                const prevKey = `${st.status}|${st.title}`;
                st.status = p.PlaybackStatus ?? 'Stopped';
                st.title = typeof m['xesam:title'] === 'string' ? m['xesam:title'] : '';
                st.artists = Array.isArray(m['xesam:artist']) ? m['xesam:artist'].filter(a => typeof a === 'string') : [];
                st.album = typeof m['xesam:album'] === 'string' ? m['xesam:album'] : '';
                st.artUrl = typeof m['mpris:artUrl'] === 'string' ? m['mpris:artUrl'] : '';
                st.length = Number(m['mpris:length'] ?? 0) || 0;
                if (typeof p.Position === 'number' || typeof p.Position === 'bigint') {
                    st.position = Number(p.Position);
                    st.positionAt = GLib.get_monotonic_time();
                }
                st.canNext = Boolean(p.CanGoNext);
                st.canPrev = Boolean(p.CanGoPrevious);
                if (prevKey !== `${st.status}|${st.title}`)
                    st.changedAt = GLib.get_monotonic_time();
                this._emit();
            });
    }

    // Re-read Position for the current player (most players don't signal it).
    syncPosition() {
        const st = this.current;
        if (!st || st.status !== 'Playing')
            return;
        this._call(st.name, PATH, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [PLAYER_IFACE, 'Position']), r => {
                const v = Number(r.recursiveUnpack()[0]);
                if (Number.isFinite(v)) {
                    st.position = v;
                    st.positionAt = GLib.get_monotonic_time();
                }
            });
    }

    get current() {
        const rank = s => ({Playing: 2, Paused: 1}[s.status] ?? 0);
        let best = null;
        for (const st of this._players.values()) {
            if (!st.title || rank(st) === 0)
                continue;
            if (!best || rank(st) > rank(best) || (rank(st) === rank(best) && st.changedAt > best.changedAt))
                best = st;
        }
        return best;
    }

    // Estimated position in microseconds.
    positionOf(st) {
        let pos = st.position;
        if (st.status === 'Playing')
            pos += GLib.get_monotonic_time() - st.positionAt;
        return st.length > 0 ? Math.min(pos, st.length) : pos;
    }

    _command(method) {
        const st = this.current;
        if (st)
            this._call(st.name, PATH, PLAYER_IFACE, method, null, () => this._refresh(st));
    }

    playPause() {
        this._command('PlayPause');
    }

    next() {
        this._command('Next');
    }

    previous() {
        this._command('Previous');
    }

    _emit() {
        if (!this._destroyed)
            this._onChange?.();
    }

    destroy() {
        this._destroyed = true;
        this._cancellable.cancel();
        for (const id of this._subs)
            this._bus.signal_unsubscribe(id);
        this._subs = [];
        this._players.clear();
        this._onChange = null;
    }
}
