// SPDX-License-Identifier: GPL-3.0-or-later
// Writes one event to a calendar, in a process of its own: gjs -m writer.js online|any <iCalendar>
// Saving waits for the network, which must never happen inside GNOME Shell (ui/calendar.js runs this).
//
// online: a calendar of an account in Settings, Online Accounts; the account's own one (named after
// its address) before others. any: those, then the calendars on this computer.
// "list" in place of the event writes nothing. Prints one line of JSON: {ok, calendar, uid} | {ok: false, why}
import ECal from 'gi://ECal?version=2.0';
import EDataServer from 'gi://EDataServer?version=1.2';
import ICalGLib from 'gi://ICalGLib?version=3.0';
import System from 'system';

const [where, text] = ARGV;

// The account a calendar belongs to: its address, '' for a calendar with none.
function identity(registry, source) {
    for (let uid = source.get_parent(); uid;) {
        const parent = registry.ref_source(uid);
        if (parent?.has_extension(EDataServer.SOURCE_EXTENSION_COLLECTION))
            return parent.get_extension(EDataServer.SOURCE_EXTENSION_COLLECTION).get_identity() ?? '';
        uid = parent?.get_parent();
    }
    return '';
}

function rank(registry, source) {
    const who = identity(registry, source);
    if (!who)
        return source.get_uid() === 'system-calendar' ? 2 : 3;
    const path = source.has_extension(EDataServer.SOURCE_EXTENSION_WEBDAV_BACKEND)
        ? source.get_extension(EDataServer.SOURCE_EXTENSION_WEBDAV_BACKEND).get_resource_path() ?? '' : '';
    let plain = path;
    try {
        plain = decodeURIComponent(path);
    } catch {}
    return source.get_display_name() === who || plain.split('/').includes(who) ? 0 : 1;
}

function write(registry) {
    const sources = registry.list_enabled(EDataServer.SOURCE_EXTENSION_CALENDAR)
        .filter(s => s.get_extension(EDataServer.SOURCE_EXTENSION_CALENDAR).get_selected())
        .map(source => ({source, rank: rank(registry, source)}))
        .filter(s => where === 'any' || s.rank < 2)
        .sort((a, b) => a.rank - b.rank);
    if (!sources.length)
        return {ok: false, why: 'no-account'};
    let why = 'read-only';
    for (const {source} of sources) {
        let client;
        try {
            client = ECal.Client.connect_sync(source, ECal.ClientSourceType.EVENTS, 10, null);
        } catch (e) {
            why = e.message;
            continue;
        }
        if (client.is_readonly())
            continue;
        const calendar = source.get_display_name();
        if (text === 'list')
            return {ok: true, calendar};
        // (no second try elsewhere when this fails: the event could end up in two calendars)
        const [, uid] = client.create_object_sync(ICalGLib.Component.new_from_string(text), ECal.OperationFlags.NONE, null);
        return {ok: true, calendar, uid};
    }
    return {ok: false, why};
}

let result, registry;
try {
    registry = EDataServer.SourceRegistry.new_sync(null);
    result = write(registry);
} catch (e) {
    result = {ok: false, why: e.message};
}
print(JSON.stringify(result));
// The registry runs the main loop as it goes; left to the garbage collector at exit, that crashes gjs.
registry?.run_dispose();
System.exit(0);
