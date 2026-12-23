// Keeps the shell responsive while it locks.
//
// On a lock the shell turns off every extension that may not run on the lock screen, all in one go
// and before the first frame of the lock animation. With many extensions that froze the screen for
// seconds. Here the same work waits until the lock screen covers everything, then goes one
// extension at a time so frames and key presses get through. Their stylesheets stay loaded until
// the unlock: each one taken out or put back makes the shell restyle everything on screen.
//
// The session is locked at the same moment as before; only the clean-up behind it is later. Until
// it is finished the top bar, which shows on the lock screen too, is hidden and takes no clicks.
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

const LOCKED = 'unlock-dialog';
const SHOWN_TIMEOUT = 700; // ms; never wait longer than this for the lock animation
const STEP = 10; // ms between two extensions

const METHODS = ['_sessionUpdated', '_callExtensionDisableWithRebase', '_unloadExtensionStylesheet', '_loadExtensionStylesheet'];

export class SmoothLock {
    constructor() {
        const em = Main.extensionManager;
        // an update of the shell may rename these: then leave everything as it is
        if (!Main.screenShield || METHODS.some(m => typeof em[m] !== 'function')) {
            console.warn('lockscreen-extras: this shell locks differently, smooth lock is off');
            return;
        }
        this._em = em;
        this._kept = new Set(); // extensions that are off while their stylesheet is still loaded
        this._waits = new Map(); // source id -> resolve
        this._original = Object.fromEntries(METHODS.map(m => [m, em[m]]));
        const {_sessionUpdated, _callExtensionDisableWithRebase, _unloadExtensionStylesheet, _loadExtensionStylesheet} = this._original;

        em._sessionUpdated = async () => {
            if (!this._isLocked() || this._barHidden) {
                await _sessionUpdated.call(em);
                this._dropKept();
                return;
            }
            this._hideBar();
            try {
                await this._shown();
                await _sessionUpdated.call(em);
            } finally {
                this._showBar();
            }
        };
        em._callExtensionDisableWithRebase = async uuid => {
            await _callExtensionDisableWithRebase.call(em, uuid);
            if (this._isLocked())
                await this._wait(STEP);
        };
        em._unloadExtensionStylesheet = extension => {
            // only one being turned off by the lock itself; any other reason unloads as usual
            if (extension.stylesheet && this._em && this._isLocked() && extension.enabled &&
                extension.state === ExtensionState.DEACTIVATING)
                this._kept.add(extension);
            else
                _unloadExtensionStylesheet.call(em, extension);
        };
        em._loadExtensionStylesheet = extension => {
            // loading a stylesheet twice breaks it, so one that was kept is not loaded again
            if (this._kept.delete(extension) && extension.stylesheet)
                return;
            _loadExtensionStylesheet.call(em, extension);
        };
    }

    destroy() {
        if (!this._em)
            return;
        for (const m of METHODS)
            delete this._em[m]; // the class's own methods show through again
        this._dropKept(true);
        this._em = null;
        // let a lock that is under way finish now
        for (const [id, resolve] of [...this._waits]) {
            GLib.source_remove(id);
            resolve();
        }
        this._waits.clear();
        this._showBar();
    }

    _isLocked() {
        return Main.sessionMode.currentMode === LOCKED;
    }

    _wait(ms) {
        if (!this._em)
            return Promise.resolve();
        return new Promise(resolve => {
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                this._waits.delete(id);
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            this._waits.set(id, resolve);
        });
    }

    // Until the lock screen covers the desktop.
    async _shown() {
        let id = 0;
        const shown = new Promise(resolve => {
            id = Main.screenShield.connect('lock-screen-shown', () => resolve());
        });
        await Promise.race([shown, this._wait(SHOWN_TIMEOUT)]);
        Main.screenShield.disconnect(id);
    }

    // Extensions that were removed or switched off during the lock never ask for theirs again.
    _dropKept(all = false) {
        if (!all && this._isLocked())
            return;
        for (const extension of this._kept) {
            if (extension.state !== ExtensionState.ACTIVE)
                this._original._unloadExtensionStylesheet.call(Main.extensionManager, extension);
        }
        this._kept.clear();
    }

    _hideBar() {
        this._barHidden = true;
        this._barOpacity = Main.panel.opacity;
        Main.panel.opacity = 0;
        Shell.util_set_hidden_from_pick(Main.panel, true);
    }

    _showBar() {
        if (!this._barHidden)
            return;
        this._barHidden = false;
        Shell.util_set_hidden_from_pick(Main.panel, false);
        Main.panel.opacity = this._barOpacity;
    }
}
