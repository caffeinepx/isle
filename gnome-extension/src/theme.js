// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

// The island's look: Isle's own black or the GNOME Shell theme's colour (shellColour.js), and glass over what is
// behind it (liquidGlass/), under a smoke of that same colour. What Cairo paints in the island's colour asks here;
// CSS does the rest. Settings loads it too: no shell imports.
//
// The dock and Isle's bar menus still ask for upstream's glass looks (`lookOf`, `blur`); those stay beside the
// island and do not change the island's own Liquid Glass.

import {AI} from './palette.js';

const LOOKS = {
    black: {fill: [0, 0, 0, 1], solid: [0, 0, 0], edge: null},
    // Clear liquid glass: what is behind blurred as it is, its light and colour kept (a touch brighter, as glass
    // gathers light), under a thin cool smoke; a faint hairline rim, the same all round (none brighter on top: it
    // looks wrong over a light wallpaper). Not frosted: the backdrop
    // is not pressed into a band of grey.
    glass: {fill: [0.06, 0.068, 0.09, 0.16], solid: [0.085, 0.09, 0.11],
        edge: {color: [1, 1, 1], top: 0.08, bottom: 0.08}},
};

// Looks the dock and bar menus draw with GlassBackdrop (upstream glass.js).
const BACKDROP_LOOKS = {
    black: {fill: [0, 0, 0, 1], solid: [0, 0, 0], edge: null, blur: null},
    glass: {fill: [0.03, 0.04, 0.05, 0.22], solid: [0.12, 0.13, 0.15],
        edge: {color: [1, 1, 1], top: 0.16, bottom: 0.1},
        blur: {radius: 14, brightness: 1, small: 0.95, large: 1.15, lo: 0.03, span: 0.64, gamma: 1, deep: 0.52,
            knee: 0.22, sheen: 0.03, glow: 0.05, lens: 26, band: 24, spread: 0.7, rim: 0.5, rimWidth: 1.1}},
    clear: {fill: [0.02, 0.025, 0.035, 0.07], solid: [0.12, 0.13, 0.15],
        edge: {color: [1, 1, 1], top: 0.16, bottom: 0.1},
        blur: {radius: 14, brightness: 1, small: 1.0, large: 1.15, lo: 0.02, span: 0.88, gamma: 1, deep: 0.58,
            knee: 0.26, sheen: 0.02, glow: 0.05, lens: 24, band: 26, spread: 0.8, rim: 0.55, rimWidth: 1.1}},
    crystal: {fill: [0, 0, 0, 0], solid: [0.2, 0.21, 0.23],
        edge: {color: [1, 1, 1], top: 0.16, bottom: 0.1},
        blur: {radius: 12, brightness: 1, small: 1, large: 1, lo: 0, span: 1, gamma: 1, deep: 0.6, knee: 0.3,
            sheen: 0, glow: 0, lens: 22, band: 54, spread: 0.117, rim: 0, rimWidth: 1, frost: 0.1, ripple: 0.5, grain: 0.1}},
};

// Glass at its darkest (Settings' tint at 100): dark smoked glass, as GNOME's blurred menus look: what is behind
// blurred, its light dimmed to about two fifths and its colour kept, under a thin dark smoke; a faint rim.
const DARK_GLASS = {fill: [0.02, 0.025, 0.03, 0.3], solid: [0.06, 0.07, 0.07],
    edge: {top: 0.05, bottom: 0.05}};

const DARK_BACKDROP = {fill: [0.02, 0.025, 0.03, 0.3], solid: [0.06, 0.07, 0.07],
    edge: {top: 0.07, bottom: 0.04},
    blur: {radius: 40, small: 0.7, large: 0.85, lo: 0, span: 0.48, gamma: 1, deep: 0.25, knee: 0.55, sheen: 0, glow: 0,
        lens: 0, band: 20, spread: 0, rim: 0, rimWidth: 1.1}};

const mix = (a, b, t) => a + (b - a) * t;

let current = 'black';
/** Glass with Settings' tint applied (see `setTheme`). */
let tinted = LOOKS.glass;
/** The GNOME Shell theme's colour, RGBA 0..1 (Settings → Appearance → Island → GNOME Shell), or null for Isle's. */
let shellFill = null;
/** How opaque the shell theme's colour lies over glass, 0..1 (Settings → Colour opacity). */
let shellOpacity = 0.45;
/** The look taken from Blur My Shell while Isle follows it (see `setFollowed`), or null. */
let followed = null;

/** Sets the look by its Settings name (anything unknown is black), glass `tintValue` 0 (clear) to 100 (dark). */
export function setTheme(name, tintValue = 0) {
    current = name in LOOKS ? name : 'black';
    const t = Math.min(1, Math.max(0, tintValue / 100));
    // Not one blend: the smoke's grey comes early, its depth evenly, so along the slider the glass only ever greys
    // and settles.
    const early = Math.sqrt(t);
    const clear = LOOKS.glass, dark = DARK_GLASS;
    tinted = {
        fill: clear.fill.map((v, i) => mix(v, dark.fill[i], i < 3 ? early : t)),
        solid: clear.solid.map((v, i) => mix(v, dark.solid[i], early)),
        edge: {...clear.edge, top: mix(clear.edge.top, dark.edge.top, t), bottom: mix(clear.edge.bottom, dark.edge.bottom, t)},
    };
}

/** The island's colour from the GNOME Shell theme, as RGBA 0..1, or null for Isle's own black. Black takes it as
 * it is; glass makes its smoke of it instead of Isle's cool grey. */
export function setShellFill(fill) {
    shellFill = fill ? [...fill] : null;
}

/** How opaque the GNOME Shell theme's colour is over glass, 0 (only the tint shows) to 1 (the colour, solid). Glass
 * tint does not change it: the tint darkens what is behind, this how much of the colour covers it. */
export function setShellOpacity(opacity) {
    shellOpacity = Math.min(1, Math.max(0, opacity));
}

/** The look in use, glass with its tint. */
const look = () => current === 'glass' ? tinted : LOOKS[current];

/** Glass at `tint`, 0 (clear) to 100 (dark), for a backdrop shape beside the island. */
function glassAt(tint) {
    const t = Math.min(1, Math.max(0, tint / 100));
    const early = Math.sqrt(t), late = t * t;
    const ease = {sheen: early, glow: early};
    const clear = BACKDROP_LOOKS.glass, dark = DARK_BACKDROP;
    return {
        fill: clear.fill.map((v, i) => mix(v, dark.fill[i], i < 3 ? early : t)),
        solid: clear.solid.map((v, i) => mix(v, dark.solid[i], early)),
        edge: {...clear.edge, top: mix(clear.edge.top, dark.edge.top, t), bottom: mix(clear.edge.bottom, dark.edge.bottom, t)},
        blur: {...clear.blur, ...Object.fromEntries(Object.entries(dark.blur).map(([k, v]) => [k, mix(clear.blur[k], v, ease[k] ?? late)]))},
    };
}

/** The look `name` ({fill, solid, edge, blur}; glass at `tint`) for a shape beside the island with a look of its own
 * (the dock); Blur My Shell's instead while that is followed. */
export function lookOf(name, tint = 0) {
    return followed ?? (name === 'glass' ? glassAt(tint) : BACKDROP_LOOKS[name] ?? BACKDROP_LOOKS.black);
}

/** A light colour is laid on no thicker than this: all on the island is white, and must read on it. */
const LIGHT_TINT_MOST = 0.18;

/** Follows Blur My Shell (bmsRules.js `followedLook`: its blur's `radius` and `brightness`, its `color` or null), or
 * with null goes back to the look set by name. Used by the dock and bar menus; the island keeps its own look. */
export function setFollowed(from) {
    if (!from) {
        followed = null;
        return;
    }
    const [r, g, b, a] = from.color ?? [0, 0, 0, 0];
    const light = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5;
    const span = Math.max(0.2, from.brightness);
    followed = {
        name: 'followed',
        fill: [r, g, b, light ? Math.min(a, LIGHT_TINT_MOST) : a],
        solid: [0.1, 0.11, 0.12].map(v => mix(v * span, light ? v : (r + g + b) / 3, a / 2)),
        edge: {color: [1, 1, 1], top: 0.09, bottom: 0.05},
        blur: {radius: Math.max(1, from.radius), brightness: 1, small: 1, large: 1, lo: 0, span, gamma: 1,
            deep: Math.min(0.5, span), knee: 0.3, sheen: 0, glow: 0, lens: 0, band: 20, spread: 0, rim: 0, rimWidth: 1.1},
        dark: span * (1 - (light ? 0 : a)),
        pale: light && a >= 0.35 && from.brightness >= 0.8,
    };
}

/** The look's name: Settings' ('black' or 'glass'), or 'followed' while Blur My Shell's is used. */
export function name() {
    return followed ? 'followed' : current;
}

/** Whether the followed look is a pale one (a light colour laid on thick, undimmed): Blur My Shell's bar then
 * takes dark text. */
export function followedPale() {
    return Boolean(followed?.pale);
}

/** How much of the light behind a followed look comes through, 0..1 (its brightness under its colour): what its
 * controls are shaded for. 1 for a look of Isle's own. */
export function followedLight() {
    return followed ? followed.dark : 1;
}

/** Whether the island shows what is behind it (glass or clear glass), with all on it made to match. */
export function translucent() {
    return current === 'glass' || current === 'clear';
}

/** The island's colour as RGBA in 0..1; glass lets the blur behind show through. */
export function fill() {
    const own = look().fill;
    if (!shellFill)
        return own;
    // The shell theme's colour as it is; on glass, at Settings' colour opacity over the blur.
    return current === 'glass' ? [...shellFill.slice(0, 3), shellOpacity] : [...shellFill];
}

/** An opaque colour as dark as the island looks, as RGB: for rings and corners painted over it. */
export function solid() {
    if (!shellFill)
        return look().solid;
    const rgb = shellFill.slice(0, 3);
    // On glass, the colour over the tinted glass, as much of it as its opacity.
    const under = look().solid;
    return current === 'glass' ? rgb.map((channel, i) => mix(under[i], channel, shellOpacity)) : rgb;
}

/** Whether the island's surface is light (a light GNOME Shell theme), so text, icons and controls use dark ink. */
export function isLight() {
    if (!shellFill)
        return false;
    const [r, g, b] = shellFill;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b >= 0.45;
}

/** The rim of light round the island ({color, top, bottom}: its alpha at the top and the bottom), or null. */
export function edge() {
    const rim = look().edge;
    if (!rim)
        return null;
    return isLight() ? {color: [0, 0, 0], top: 0.1, bottom: 0.1} : rim;
}

/** A signal colour (green, red, orange…) as RGB for the island: on black as it is, darkened on a light surface,
 * lifted a quarter towards white on dark glass, whose lighter grey would dull it (an icon, a ring, a badge). */
export function semantic(rgb) {
    if (isLight())
        return rgb.map(c => c * 0.8);
    return current === 'black' ? rgb : rgb.map(c => c + (1 - c) * 0.25);
}
/** An alert's colour from its tone's name in `colors`: an AI's own colour (palette.js `AI`) as it is on every look,
 * any other through `semantic`; `colors.neutral` for a tone not known. */
export function toneColor(tone, colors) {
    if (Object.hasOwn(AI, tone ?? ''))
        return AI[tone];
    return semantic(Object.hasOwn(colors, tone ?? '') ? colors[tone] : colors.neutral);
}

/** The island's Liquid Glass does not use a backdrop blur. Bar menus stay unblurred unless Blur My Shell is followed. */
export function blur() {
    return followed?.blur ?? null;
}
