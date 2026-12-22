// SPDX-License-Identifier: GPL-3.0-or-later
// Small things every part of Lucent Control shares (the same recipe as Lucent Shelf): which side
// (dark or light) is showing, animation lengths that respect the system settings, the glass.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';
import {DARK_CEILING} from '../liquid.js';

export const EASE = Clutter.AnimationMode.EASE_OUT_QUAD;
export const EASE_IN = Clutter.AnimationMode.EASE_IN_QUAD;
export const SPRING = Clutter.AnimationMode.EASE_OUT_BACK;
export const SMOOTH = Clutter.AnimationMode.EASE_OUT_CUBIC;

// A duration in ms, 0 when animations are off (system-wide or in our settings). Just Perfection
// scales every ease() by its slow-down factor; undo that so the timing stays ours.
export function ms(value, config) {
    if (config?.animations === false)
        return 0;
    const s = St.Settings.get();
    if (s.enable_animations === false)
        return 0;
    return s.slow_down_factor >= 0.5 ? Math.round(value / s.slow_down_factor) : value;
}

export function isDark(config, iface) {
    const theme = config?.theme ?? 'auto';
    if (theme === 'dark' || theme === 'light')
        return theme === 'dark';
    const scheme = iface.get_string('color-scheme');
    return scheme !== 'prefer-light' && scheme !== 'default';
}

export function interfaceSettings() {
    return new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
}

// The glass for a widget: the launcher's liquid glass, a little gentler at this smaller size.
export function glassParams(config, dark, radius) {
    const g = config?.glass ?? {};
    const highContrast = St.Settings.get().high_contrast;
    const liquid = (g.style ?? 'liquid') === 'liquid' && !highContrast;
    const clamp = v => Math.max(0, Math.min(1, v));
    const tintA = highContrast ? 0.96 : clamp(liquid ? g.tint ?? 0.36 : g.frostedTint ?? 0.5);
    return {
        radius,
        tint: dark ? [0.11, 0.11, 0.12, tintA] : [0.97, 0.97, 0.98, clamp(tintA + 0.2)],
        sat: liquid ? g.saturation ?? 1.8 : 1.6,
        blur: liquid ? g.blur ?? 18 : g.frostedBlur ?? 48,
        ceiling: dark ? g.ceiling ?? DARK_CEILING : 1,
        liquid: liquid
            ? {band: 22, refraction: 20, dispersion: 0.3, rim: dark ? 0.6 : 0.88, glow: dark ? 0.06 : 0.08}
            : {band: 0, refraction: 0, dispersion: 0, rim: highContrast ? 0.9 : dark ? 0.35 : 0.7, glow: 0},
    };
}

// An icon by name, with a fallback for themes that lack it.
export function icon(name, size, styleClass = null) {
    const params = {icon_name: name, icon_size: size, fallback_icon_name: 'image-missing-symbolic'};
    if (styleClass)
        params.style_class = styleClass;
    return new St.Icon(params);
}
