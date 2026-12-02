// SPDX-License-Identifier: GPL-3.0-or-later
// Keeps Blur my Shell's popup glass off a menu that Lucent Control draws its own glass under.
//
// Blur my Shell blurs a whole popup surface (the menu box) and tints it; under our separate
// blocks that shows as one dark slab around them. It lets another extension opt a surface of its
// own in with the class `bms-popup-blur-target`: that surface is blurred instead, and the popup
// it sits in loses its background. Our surface here is an empty, hidden widget, so nothing is
// blurred at all. When it goes away (Control disabled), Blur my Shell gives the popup its glass
// back.
//
// Blur my Shell looks for such surfaces when a popup is first shown. If the menu was already
// shown before we got here (Control enabled later in the session), it is asked to look again;
// that call is not a public interface, so it is optional: without it the change shows from the
// next login.
import St from 'gi://St';

const OPT_IN = 'bms-popup-blur-target';

export function keepBlurMyShellOff(box, root) {
    const marker = new St.Widget({name: 'lc-bms-off', style_class: OPT_IN, visible: false,
        width: 0, height: 0, reactive: false, can_focus: false});
    box.add_child(marker);
    rescan(root);
    return {
        destroy() {
            marker.destroy();
            rescan(root);
        },
    };
}

function rescan(root) {
    try {
        global.blur_my_shell?._popup?.queue_try_blur?.(root);
    } catch (e) {
        console.debug(`[lucent-control] Blur my Shell rescan: ${e.message}`);
    }
}
