// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

// The GNOME Shell theme's colour for the island (Settings → Appearance → Island → GNOME Shell). It is read, never
// written: a throwaway widget named `panel` takes the theme's rule for the top bar (#panel), and its background is
// what the island wears. The theme, its stylesheet and Isle's own top bar style are not touched.

import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const SETTLE_MS = 300;

let context = null;
let contextId = 0;
let timer = 0;
let last = null;

/** `colour` as RGBA 0..1 when it can paint an island, else null: a see-through bar would leave the island invisible. */
export function usable(colour) {
    if (!colour || colour.some(c => !Number.isFinite(c)))
        return null;
    return colour[3] < 0.5 ? null : colour;
}

/** The theme's top-bar colour as RGBA 0..1, or null (Isle's black then). Reads a hidden stand-in, not `Main.panel`,
 * whose inline style would be Isle's own. */
export function read() {
    let probe = null;
    try {
        probe = new St.Widget({name: 'panel', visible: false, reactive: false});
        Main.layoutManager.uiGroup.add_child(probe);
        const c = probe.get_theme_node().get_background_color();
        return usable([c.red / 255, c.green / 255, c.blue / 255, c.alpha / 255]);
    } catch (e) {
        console.warn(`Isle: the shell theme's colour was not read: ${e.message}`);
        return null;
    } finally {
        probe?.destroy();
    }
}

const same = (a, b) => a === b || (a && b && a.every((c, i) => Math.abs(c - b[i]) < 1 / 512));

/** Calls `onChange` when the theme changes and the colour with it. */
export function watch(onChange) {
    unwatch();
    last = read();
    context = St.ThemeContext.get_for_stage(global.stage);
    contextId = context.connect('changed', () => {
        if (timer)
            GLib.source_remove(timer);
        // The new stylesheet is loaded by the time the shell has settled.
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
            timer = 0;
            const now = read();
            if (!same(now, last)) {
                last = now;
                onChange();
            }
            return GLib.SOURCE_REMOVE;
        });
    });
}

export function unwatch() {
    if (timer)
        GLib.source_remove(timer);
    timer = 0;
    if (context && contextId)
        context.disconnect(contextId);
    context = null;
    contextId = 0;
    last = null;
}
