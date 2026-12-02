// SPDX-License-Identifier: GPL-3.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class LucentRevealPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup({
            title: _('Top bar'),
            description: _('The bar slides away. Push the pointer against the top edge to bring it back.'),
        });

        const rows = [
            ['pressure-threshold', _('Pressure'),
                _('Pixels the pointer pushes against the top edge before the bar comes back'), 10, 500, 10],
            ['hide-delay', _('Hide delay'),
                _('Milliseconds the bar stays after the pointer leaves it'), 0, 3000, 50],
            ['animation-time', _('Animation time'),
                _('Milliseconds the bar takes to slide in or out'), 0, 1000, 10],
        ];
        for (const [key, title, subtitle, lower, upper, step] of rows) {
            const row = new Adw.SpinRow({
                title,
                subtitle,
                adjustment: new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: step * 10}),
            });
            settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
        }

        page.add(group);
        window.add(page);
    }
}
