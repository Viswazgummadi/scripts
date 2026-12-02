import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import GLib from 'gi://GLib';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const DIR = GLib.build_filenamev([GLib.get_user_config_dir(), 'auto-unlock']);
const LENGTH_FILE = GLib.build_filenamev([DIR, 'length']);

function readLength() {
    try {
        const [ok, bytes] = GLib.file_get_contents(LENGTH_FILE);
        const n = ok ? parseInt(new TextDecoder().decode(bytes).trim(), 10) : 0;
        return Number.isInteger(n) && n > 0 ? n : 0;
    } catch {
        return 0;
    }
}

function writeLength(n) {
    GLib.mkdir_with_parents(DIR, 0o700);
    GLib.file_set_contents(LENGTH_FILE, `${n}\n`);
    GLib.chmod(LENGTH_FILE, 0o600);
}

export default class AutoUnlockPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window.set_default_size(560, 460);
        const page = new Adw.PreferencesPage({title: 'Auto Unlock', icon_name: 'system-lock-screen-symbolic'});
        window.add(page);

        const group = new Adw.PreferencesGroup({
            title: 'Password length',
            description: 'On the lock screen, your password is submitted automatically as soon as you type this many characters. Set it to 0 to turn auto-unlock off. Only the number is saved, never the password.',
        });
        page.add(group);

        const spin = new Adw.SpinRow({
            title: 'Number of characters',
            subtitle: '0 = off (press Enter as usual)',
            adjustment: new Gtk.Adjustment({lower: 0, upper: 128, step_increment: 1, page_increment: 4}),
        });
        spin.set_value(readLength());
        spin.connect('notify::value', () => writeLength(Math.round(spin.get_value())));
        group.add(spin);

        const measure = new Adw.PasswordEntryRow({
            title: 'Or type your password to count it',
            show_apply_button: true,
        });
        measure.connect('apply', () => {
            const n = measure.get_text().length;
            measure.set_text('');
            if (n > 0) {
                spin.set_value(n);
                window.add_toast(new Adw.Toast({title: `Saved: ${n} characters`, timeout: 3}));
            }
        });
        const measureGroup = new Adw.PreferencesGroup({
            description: 'The password is only counted, then cleared immediately. Nothing is stored except the count.',
        });
        measureGroup.add(measure);
        page.add(measureGroup);
    }
}
