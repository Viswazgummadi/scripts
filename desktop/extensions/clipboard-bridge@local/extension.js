import Gio from 'gi://Gio';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const IFACE = `
<node>
  <interface name="org.local.ClipboardBridge">
    <method name="SetText">
      <arg type="s" direction="in" name="text"/>
      <arg type="b" direction="in" name="primary"/>
    </method>
  </interface>
</node>`;

export default class ClipboardBridge extends Extension {
    enable() {
        this._impl = Gio.DBusExportedObject.wrapJSObject(IFACE, {
            SetText(text, primary) {
                St.Clipboard.get_default().set_text(
                    primary ? St.ClipboardType.PRIMARY : St.ClipboardType.CLIPBOARD, text);
            },
        });
        this._impl.export(Gio.DBus.session, '/org/local/ClipboardBridge');
        this._nameId = Gio.bus_own_name_on_connection(Gio.DBus.session,
            'org.local.ClipboardBridge', Gio.BusNameOwnerFlags.NONE, null, null);
    }

    disable() {
        if (this._nameId) {
            Gio.bus_unown_name(this._nameId);
            this._nameId = 0;
        }
        this._impl?.unexport();
        this._impl = null;
    }
}
