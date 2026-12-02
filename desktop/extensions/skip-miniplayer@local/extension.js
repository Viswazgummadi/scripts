// Leaves the Spotify MiniPlayer out of the Alt+Tab / Super+Tab switchers.
// Every GNOME switcher builds its list from global.display.get_tab_list(),
// so we filter that call (on the instance and the prototype) while enabled.
// Each switcher open logs the windows it saw: journalctl --user -b | grep skip-miniplayer
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const TAG = '[skip-miniplayer]';

function describe(w) {
    const app = Shell.WindowTracker.get_default().get_window_app(w);
    const r = w.get_frame_rect();
    return {
        title: w.get_title() ?? '',
        wmClass: w.get_wm_class() ?? '',
        instance: w.get_wm_class_instance?.() ?? '',
        appId: app?.get_id?.() ?? '',
        sandboxed: w.get_sandboxed_app_id?.() ?? '',
        gtkApp: w.get_gtk_application_id?.() ?? '',
        type: w.get_window_type(),
        size: `${r.width}x${r.height}`,
    };
}

function isMiniplayer(w) {
    const d = describe(w);
    const ids = `${d.wmClass} ${d.instance} ${d.appId} ${d.gtkApp} ${d.sandboxed}`;
    const isSpotify = /spotify/i.test(ids) || /spotify/i.test(d.title);
    if (!isSpotify)
        return false;
    // Title variants Chromium/Spotify may use for the Document PiP window
    if (/mini\s*player|picture.in.picture/i.test(d.title))
        return true;
    // Fallback: Spotify window that is small and roughly square (the main
    // window can't be shrunk this far; the miniplayer opens at ~368x368)
    const [wd, ht] = d.size.split('x').map(Number);
    return wd > 0 && wd <= 520 && ht <= 520;
}

export default class SkipMiniplayerExtension extends Extension {
    enable() {
        const proto = Meta.Display.prototype;
        const orig = proto.get_tab_list;
        this._orig = orig;
        let lastLog = 0;
        const filtered = function (...args) {
            const all = orig.apply(this, args);
            const out = all.filter(w => !isMiniplayer(w));
            const now = Date.now();
            if (now - lastLog > 1500) {
                lastLog = now;
                for (const w of all)
                    console.log(`${TAG} ${isMiniplayer(w) ? 'SKIP' : 'keep'} ${JSON.stringify(describe(w))}`);
            }
            return out;
        };
        proto.get_tab_list = filtered;
        global.display.get_tab_list = filtered;
        console.log(`${TAG} enabled`);
    }

    disable() {
        if (this._orig) {
            Meta.Display.prototype.get_tab_list = this._orig;
            delete global.display.get_tab_list;
            this._orig = null;
        }
    }
}
