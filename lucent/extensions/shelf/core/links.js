// SPDX-License-Identifier: GPL-3.0-or-later
// Where the Calendar block leads: the calendar a click on the day opens. Pure functions, no GNOME
// imports, so the tests run them as they are.

// calendarApp in config.json: the name its web app is installed under, and its page for a day.
const PLACES = {
    google: {
        name: 'Google Calendar',
        url: d => `https://calendar.google.com/calendar/r/day/${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`,
    },
    // (no documented address for a day: it opens where it was left)
    notion: {name: 'Notion Calendar', url: () => 'https://calendar.notion.so/'},
};

// {name, url} for `day`, or null for the system's own calendar app.
export function calendarPlace(which, day) {
    if (which === 'system')
        return null;
    const place = PLACES[which] ?? PLACES.google;
    return {name: place.name, url: place.url(day)};
}

// The command that opens `url` in a web app installed from Chrome (or Brave, Chromium, Edge), from
// the command of its launcher; null when the launcher is something else.
export function webAppCommand(command, url) {
    return /\s--app-id=[a-p]{32}(\s|$)/.test(command ?? '')
        ? `${command.replace(/\s%[uUfF]/g, '')} --app-launch-url-for-shortcuts-menu-item=${url}` : null;
}
