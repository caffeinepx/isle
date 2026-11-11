// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

// Rounded corners for a small actor beside the see-through island (a call's preview), cut by a shader. The island's
// own glass is in liquidGlass/.

import {effectPoint, shaderEffect} from './shader.js';

// Covered: a `width` × `height` rect with every corner rounded by `radius`, its edge softened over a pixel.
const CODE = `
vec2 p = ${effectPoint('vec2(width, height)')};
float cover = clamp(min(min(p.x, width - p.x), min(p.y, height - p.y)) + 0.5, 0.0, 1.0);
vec2 c = clamp(p, vec2(radius), vec2(width, height) - radius);
cover = min(cover, clamp(0.5 - (length(p - c) - radius), 0.0, 1.0));
cogl_color_out *= cover;
`;

/** Cuts what it is on to a rounded rect. */
const RoundMask = shaderEffect('RoundMask', {width: 1, height: 1, radius: 1}, CODE);

/** Rounds every corner of `actor` by `radius` (in its pixels) in an offscreen pass, so what is round it shows
 * through the corners; null takes it off. For a small actor only (a call's preview). */
export function roundCorners(actor, radius) {
    let mask = actor._roundMask;
    if (radius === null) {
        if (mask) {
            actor.disconnect(mask._sizeId);
            actor.remove_effect(mask);
            actor._roundMask = null;
        }
        return;
    }
    if (!mask) {
        mask = actor._roundMask = new RoundMask();
        mask._sizeId = actor.connect('notify::allocation', () => syncRound(actor));
        actor.add_effect(mask);
    }
    mask._radius = radius;
    syncRound(actor);
}

function syncRound(actor) {
    const mask = actor._roundMask;
    const [width, height] = actor.get_size();
    mask.setUniforms({width, height, radius: Math.min(mask._radius, width / 2, height / 2)});
}
