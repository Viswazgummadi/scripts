import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as AuthPrompt from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

const LENGTH_FILE = GLib.build_filenamev([GLib.get_user_config_dir(), 'auto-unlock', 'length']);

function readLength() {
    try {
        const [ok, bytes] = GLib.file_get_contents(LENGTH_FILE);
        if (!ok)
            return 0;
        const n = parseInt(new TextDecoder().decode(bytes).trim(), 10);
        return Number.isInteger(n) && n > 0 ? n : 0;
    } catch {
        return 0;
    }
}

export default class AutoUnlockExtension extends Extension {
    enable() {
        this._injections = new InjectionManager();
        this._injections.overrideMethod(AuthPrompt.AuthPrompt.prototype, '_init', original => {
            return function (...args) {
                original.apply(this, args);
                const entry = this._passwordEntry;
                entry?.clutter_text.connect('text-changed', () => {
                    // Only on the lock screen, only for the password field.
                    if (!Main.sessionMode.isLocked || this._entry !== entry || !entry.reactive)
                        return;
                    const S = AuthPrompt.AuthPromptStatus;
                    if (this.verificationStatus !== S.NOT_VERIFYING &&
                        this.verificationStatus !== S.VERIFICATION_FAILED)
                        return;
                    const want = readLength();
                    if (want > 0 && entry.get_text().length === want) {
                        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                            if (this._entry === entry && entry.reactive &&
                                entry.get_text().length === want)
                                this._activateNext();
                            return GLib.SOURCE_REMOVE;
                        });
                    }
                });
            };
        });
    }

    disable() {
        this._injections?.clear();
        this._injections = null;
    }
}
