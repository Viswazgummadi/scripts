// SPDX-License-Identifier: GPL-3.0-or-later
// Swipe a pop-up notification away: drag it sideways with the mouse (or two fingers on a
// touchpad, or tilt the wheel) and it slides off and fades. That only takes it off the screen:
// the notification stays in the clock menu, as when a banner times out (GNOME's Escape on a
// banner does the same). A short, slow drag springs back.
//
// The whole banner bin moves (the banner and Lucent's glass under it move together); the
// children fade, because GNOME eases the bin's own opacity when it shows and hides a banner.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {State} from 'resource:///org/gnome/shell/ui/messageTray.js';

const DISMISS_SHARE = 0.35; // of the banner's width
const DISMISS_SPEED = 0.4; // px per ms, the way it was going (GNOME's swipes use 0.3 to 0.6)
const FADE = 0.75; // how much of the opacity is gone at one banner width
const LEAVE_MS = 180;
const BACK_MS = 260;
const GAP = 48; // past the banner's width, so its shadow leaves too
const SCROLL_PX = 10; // one smooth-scroll unit in pixels, as Clutter's scroll views count it
const SCROLL_END_MS = 150; // no lift event (some drivers): the swipe ends after this pause
const TRAIL_MS = 100; // the speed at the end is measured over this much of the swipe

export class BannerSwipe {
    constructor() {
        this._tray = Main.messageTray;
        this._bin = this._tray._bannerBin;
        this._following = false; // a drag or a scroll has the banner
        this._leaving = false; // sliding off: this banner is done
        this._base = 0;
        this._scrolling = false;
        this._scrollTimer = 0;
        this._trail = []; // [time, x] of the last scroll steps

        this._pan = new Clutter.PanGesture({pan_axis: Clutter.PanAxis.X});
        this._pan.connect('may-recognize', () => this._showing());
        this._pan.connect('recognize', () => this._grab());
        this._pan.connect('pan-update', g => this._move(this._base + g.get_accumulated_delta_abs().get_x()));
        this._pan.connect('end', g => this._release(g.get_velocity_abs().get_x()));
        this._pan.connect('cancel', () => this._release(0));
        this._bin.add_action_full('lucent-banner-swipe', Clutter.EventPhase.BUBBLE, this._pan);

        this._bin.connectObject(
            'scroll-event', (_, event) => this._scroll(event),
            'child-removed', (_, child) => {
                // GNOME dropped the banner (hidden after our slide, or any other way): the bin
                // is used again for the next one
                if (child.has_style_class_name?.('notification-banner'))
                    this._reset();
            },
            this);
    }

    _showing() {
        const state = this._tray?._notificationState;
        return !this._leaving && Boolean(this._tray?._banner) &&
            (state === State.SHOWN || state === State.SHOWING);
    }

    _width() {
        return Math.max(1, this._tray?._banner?.width || this._bin.width);
    }

    // A drag caught while the banner springs back goes on from where it is.
    _grab() {
        this._bin.remove_transition('translation-x');
        for (const child of this._bin.get_children())
            child.remove_transition('opacity');
        this._base = this._bin.translation_x;
        this._following = true;
    }

    _move(x) {
        if (!this._following)
            return;
        this._bin.translation_x = x;
        const share = Math.min(1, Math.abs(x) / this._width());
        this._fade(255 * (1 - FADE * share));
    }

    _fade(opacity) {
        for (const child of this._bin.get_children())
            child.opacity = Math.round(opacity);
    }

    _release(speed) {
        if (!this._following)
            return;
        this._following = false;
        const x = this._bin.translation_x;
        const dir = Math.sign(x);
        const far = Math.abs(x) > this._width() * DISMISS_SHARE;
        const flung = dir !== 0 && Math.sign(speed) === dir && Math.abs(speed) > DISMISS_SPEED;
        if (dir !== 0 && (far || flung) && this._showing())
            this._leave(dir);
        else
            this._back();
    }

    _leave(dir) {
        this._leaving = true;
        for (const child of this._bin.get_children())
            child.ease({opacity: 0, duration: LEAVE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        this._bin.ease({
            translation_x: dir * (this._width() + GAP),
            duration: LEAVE_MS,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            // GNOME hides it as if it timed out; it keeps the notification (a transient one
            // was never kept)
            onStopped: () => this._tray?._expireNotification(),
        });
    }

    _back() {
        for (const child of this._bin.get_children())
            child.ease({opacity: 255, duration: BACK_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        this._bin.ease({translation_x: 0, duration: BACK_MS, mode: Clutter.AnimationMode.EASE_OUT_BACK});
    }

    _reset() {
        this._stopScroll();
        this._following = this._leaving = false;
        this._bin.remove_transition('translation-x');
        this._bin.translation_x = 0;
        for (const child of this._bin.get_children()) {
            child.remove_transition('opacity');
            child.opacity = 255;
        }
    }

    // Touchpad: two fingers sideways (natural scrolling: the banner goes with the fingers).
    // A tilting wheel: one notch sends it off.
    _scroll(event) {
        const direction = event.get_scroll_direction();
        if (direction === Clutter.ScrollDirection.LEFT || direction === Clutter.ScrollDirection.RIGHT) {
            if (this._following || !this._showing())
                return Clutter.EVENT_PROPAGATE;
            this._leave(direction === Clutter.ScrollDirection.RIGHT ? 1 : -1);
            return Clutter.EVENT_STOP;
        }
        if (direction !== Clutter.ScrollDirection.SMOOTH)
            return Clutter.EVENT_PROPAGATE;

        const [dx, dy] = event.get_scroll_delta();
        const lifted = (event.get_scroll_finish_flags() & Clutter.ScrollFinishFlags.HORIZONTAL) !== 0;
        if (!this._scrolling) {
            if (lifted || this._following || Math.abs(dx) <= Math.abs(dy) || !this._showing())
                return Clutter.EVENT_PROPAGATE;
            this._grab();
            this._scrolling = true;
            this._trail = [];
        }
        if (lifted) {
            this._endScroll();
            return Clutter.EVENT_STOP;
        }
        const x = this._bin.translation_x - dx * SCROLL_PX;
        this._move(x);
        const time = event.get_time();
        this._trail.push([time, x]);
        while (this._trail.length > 2 && time - this._trail[0][0] > TRAIL_MS)
            this._trail.shift();
        if (this._scrollTimer)
            GLib.source_remove(this._scrollTimer);
        this._scrollTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SCROLL_END_MS, () => {
            this._scrollTimer = 0;
            this._endScroll();
            return GLib.SOURCE_REMOVE;
        });
        return Clutter.EVENT_STOP;
    }

    _endScroll() {
        const trail = this._trail;
        this._stopScroll();
        let speed = 0;
        if (trail.length > 1) {
            const [t0, x0] = trail[0], [t1, x1] = trail[trail.length - 1];
            speed = t1 > t0 ? (x1 - x0) / (t1 - t0) : 0;
        }
        this._release(speed);
    }

    _stopScroll() {
        if (this._scrollTimer)
            GLib.source_remove(this._scrollTimer);
        this._scrollTimer = 0;
        this._scrolling = false;
        this._trail = [];
    }

    destroy() {
        this._stopScroll();
        this._bin.disconnectObject(this);
        this._bin.remove_action(this._pan);
        this._tray = null; // a slide stopped below must not hide the banner
        this._reset();
        this._bin = this._pan = null;
    }
}
