// SPDX-License-Identifier: GPL-3.0-or-later
// The Calendar block: the calendar a click on the day opens.
import {equal} from '../../../tools/assert.js';
import {calendarPlace, webAppCommand} from '../core/links.js';

const day = new Date(2026, 11, 5);
const google = {name: 'Google Calendar', url: 'https://calendar.google.com/calendar/r/day/2026/12/5'};

export const tests = {
    'the calendar chosen, on the day where it can'() {
        equal(calendarPlace('google', day), google);
        equal(calendarPlace('notion', day), {name: 'Notion Calendar', url: 'https://calendar.notion.so/'});
        equal(calendarPlace('system', day), null);
        equal(calendarPlace('something else', day), google);
    },
    'an installed web app is asked for the page'() {
        const app = `/opt/google/chrome/google-chrome --profile-directory=Default --app-id=${'k'.repeat(32)}`;
        equal(webAppCommand(app, 'https://x/'), `${app} --app-launch-url-for-shortcuts-menu-item=https://x/`);
        equal(webAppCommand('gnome-calendar %U', 'https://x/'), null);
        equal(webAppCommand(null, 'https://x/'), null);
    },
};
