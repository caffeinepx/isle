// SPDX-License-Identifier: GPL-3.0-or-later

// The colour a cover washes the island in (washColor.js).

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {washColor} from '../../gnome-extension/src/washColor.js';

const SIZE = 32;

/** A SIZE × SIZE RGBA picture, each pixel `paint(x, y)` as [r, g, b] bytes (or [r, g, b, a]). */
function picture(paint) {
    const pixels = new Uint8Array(SIZE * SIZE * 4);
    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
            const [r, g, b, a = 255] = paint(x, y);
            pixels.set([r, g, b, a], (y * SIZE + x) * 4);
        }
    }
    return pixels;
}

const wash = paint => washColor(picture(paint), SIZE, SIZE);
const hueOf = ([r, g, b]) => {
    const max = Math.max(r, g, b), chroma = max - Math.min(r, g, b);
    if (!chroma)
        return null;
    const h = max === r ? ((g - b) / chroma) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
    return (h * 60 + 360) % 360;
};
const saturation = rgb => (Math.max(...rgb) - Math.min(...rgb)) / Math.max(...rgb);

test('red figures among black hair wash a deep red, not a pale mauve', () => {
    // As on a cover of red shirts and black hair: dark reds broken up by near-black.
    const color = wash((x, y) => ((x >> 2) + (y >> 2)) % 2 ? [150, 25, 30] : [18, 14, 14]);
    const hue = hueOf(color);
    assert.ok(hue >= 340 || hue <= 15, `hue ${hue}`);
    assert.ok(saturation(color) > 0.35, `saturation ${saturation(color)}`);
    // White text reads on it.
    assert.ok(Math.max(...color) < 0.75);
});

test('the colour covering most of the picture wins over a small vivid one', () => {
    const color = wash((x, y) => x < 6 && y < 6 ? [255, 220, 0] : [30, 90, 200]);
    const hue = hueOf(color);
    assert.ok(hue > 200 && hue < 240, `hue ${hue}`);
});

test('a black-and-white picture washes grey, darker than a coloured one', () => {
    const color = wash((x, y) => (x + y) % 2 ? [240, 240, 240] : [20, 20, 20]);
    assert.ok(saturation(color) < 0.05, `saturation ${saturation(color)}`);
    assert.ok(Math.max(...color) < 0.45);
});

test('a sepia photo keeps a hint of its warmth', () => {
    const color = wash((x, y) => (x + y) % 3 ? [60, 50, 38] : [25, 22, 18]);
    const hue = hueOf(color);
    assert.ok(hue > 20 && hue < 60, `hue ${hue}`);
});

test('a bright cover keeps its hue, toned so text reads on it', () => {
    const color = wash(() => [30, 210, 90]);
    const hue = hueOf(color);
    assert.ok(hue > 120 && hue < 150, `hue ${hue}`);
    assert.ok(Math.max(...color) < 0.75);
});

test('see-through pixels are left out; a wholly see-through picture has no colour', () => {
    assert.equal(wash(() => [200, 0, 0, 0]), null);
    const color = wash(x => x < 16 ? [255, 255, 255, 0] : [20, 60, 200]);
    const hue = hueOf(color);
    assert.ok(hue > 200 && hue < 240, `hue ${hue}`);
});

test('RGB pictures with padded rows read the same as RGBA', () => {
    const rgba = picture((x, y) => ((x >> 2) + (y >> 2)) % 2 ? [150, 25, 30] : [18, 14, 14]);
    const stride = SIZE * 3 + 4;
    const rgb = new Uint8Array(stride * SIZE);
    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++)
            rgb.set(rgba.subarray((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 3), y * stride + x * 3);
    }
    assert.deepEqual(washColor(rgb, SIZE, SIZE, 3, stride), washColor(rgba, SIZE, SIZE));
});
