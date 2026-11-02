// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

// The island's look: Isle's own black or the GNOME Shell theme's colour (shellTheme.js), and glass over what is
// behind it, a blur under a smoke of that same colour. What Cairo paints in the island's colour asks here; CSS does
// the rest. Settings loads it too: no shell imports.

// What is behind is blurred and toned in one pass (glass.js): its lightness mapped to lo + span × l^gamma, its
// colour kept × saturation (`small` on a closed island or an alert, `large` open), a sheen and a glow added.
const LOOKS = {
    black: {fill: [0, 0, 0, 1], solid: [0, 0, 0], edge: null, blur: null},
    // Clear, calm glass: a thin cool smoke over a backdrop held in a narrow, even band of light, its brightest a fifth
    // deeper (a white page ends near GNOME's menu grey, text reads), its colour soft; a faint rim lit from above, a sheen.
    glass: {fill: [0.06, 0.068, 0.09, 0.45], solid: [0.085, 0.09, 0.11],
        edge: {color: [1, 1, 1], top: 0.13, bottom: 0.05},
        blur: {radius: 40, brightness: 1, small: 0.35, large: 1.6, lo: 0.12, span: 0.345, gamma: 0.6, deep: 0.21,
            sheen: 0.11, glow: 0.05}},
};

// Glass at its darkest (Settings' tint at 100): dark smoked glass, as GNOME's blurred menus look: what is behind
// blurred, its light dimmed to about two fifths and its colour kept, under a thin dark smoke; a faint rim.
const DARK_GLASS = {fill: [0.02, 0.025, 0.03, 0.3], solid: [0.06, 0.07, 0.07],
    edge: {top: 0.07, bottom: 0.04},
    blur: {small: 0.7, large: 0.85, lo: 0, span: 0.48, gamma: 1, deep: 0.25, sheen: 0, glow: 0}};

/** The blur's radius (px) at the ends of Settings' Liquid glass slider: barely refracting, and a strong blur. */
const RADIUS_LEAST = 2, RADIUS_MOST = 48;

let current = 'black';
/** Settings' tint, 0 (clear) to 1 (dark). */
let tint = 0;
/** Glass with Settings' tint applied (see `setTheme`). */
let tinted = LOOKS.glass;
/** The GNOME Shell theme's colour, RGBA 0..1 (Settings → Appearance → Island → GNOME Shell), or null for Isle's. */
let shellFill = null;
/** The blur's radius from Settings' Liquid glass slider, or null for the look's own. */
let radius = null;

const mix = (a, b, t) => a + (b - a) * t;

/** Sets the look by its Settings name (anything unknown is black), glass `tintValue` 0 (clear) to 100 (dark). */
export function setTheme(name, tintValue = 0) {
    current = name in LOOKS ? name : 'black';
    const t = Math.min(1, Math.max(0, tintValue / 100));
    tint = t;
    // Not one blend: the smoke's grey comes early and the sheen goes early, the backdrop's tone late, so along the
    // slider the glass only ever greys and settles (a plain blend dipped darker than both ends halfway).
    const early = Math.sqrt(t), late = t * t;
    const ease = {sheen: early, glow: early};
    const clear = LOOKS.glass, dark = DARK_GLASS;
    tinted = {
        fill: clear.fill.map((v, i) => mix(v, dark.fill[i], i < 3 ? early : t)),
        solid: clear.solid.map((v, i) => mix(v, dark.solid[i], early)),
        edge: {...clear.edge, top: mix(clear.edge.top, dark.edge.top, t), bottom: mix(clear.edge.bottom, dark.edge.bottom, t)},
        blur: {...clear.blur, ...Object.fromEntries(Object.entries(dark.blur).map(([k, v]) => [k, mix(clear.blur[k], v, ease[k] ?? late)]))},
    };
}

/** The island's colour from the GNOME Shell theme, as RGBA 0..1, or null for Isle's own black. Black takes it as
 * it is; glass makes its smoke of it instead of Isle's cool grey. */
export function setShellFill(fill) {
    shellFill = fill ? [...fill] : null;
}

/** How far glass refracts what is behind it, 0 (barely) to 1 (a strong liquid-glass blur); null for the look's own. */
export function setRefraction(refraction) {
    radius = refraction === null ? null : Math.round(mix(RADIUS_LEAST, RADIUS_MOST, Math.min(1, Math.max(0, refraction))));
}

/** The look in use, glass with its tint. */
const look = () => current === 'glass' ? tinted : LOOKS[current];

/** Whether the island shows what is behind it (glass), with all on it made to match. */
export function translucent() {
    return current === 'glass';
}

/** The island's colour as RGBA in 0..1; glass lets the blur behind show through. */
export function fill() {
    const own = look().fill;
    if (!shellFill)
        return own;
    // The shell theme's colour as it is; on glass, its hue in the smoke, as deep as the smoke is.
    return current === 'glass' ? [...shellFill.slice(0, 3), own[3]] : [...shellFill];
}

/** An opaque colour as dark as the island looks, as RGB: for rings and corners painted over it. */
export function solid() {
    if (!shellFill)
        return look().solid;
    const rgb = shellFill.slice(0, 3);
    // Glass over the shell theme's colour looks darker than that colour, the more the deeper the tint.
    return current === 'glass' ? rgb.map(channel => channel * (0.45 + 0.55 * tint)) : rgb;
}

/** The rim of light round the island ({color, top, bottom}: its alpha at the top and the bottom), or null. */
export function edge() {
    return look().edge;
}

/** A signal colour (green, red, orange…) as RGB for the island: on black as it is, lifted a quarter towards white on
 * glass, whose lighter grey would dull it (an icon, a ring, a badge). */
export function semantic(rgb) {
    return current === 'black' ? rgb : rgb.map(c => c + (1 - c) * 0.25);
}

/** How what is behind the island is blurred and toned (see above and glass.js), or null for not at all. */
export function blur() {
    const own = look().blur;
    return own && radius !== null ? {...own, radius} : own;
}
