// SPDX-License-Identifier: GPL-3.0-or-later

// A picture's main colour, toned to wash the island in (see colors.js, which reads the picture). Worked out in OKLab
// and OKLCH, where lightness and colourfulness are as the eye sees them: averaging RGB, or scaling it to a set
// brightness, greys a deep colour (a red cover came out a pale mauve).

/** The picture is read at this size: small enough to cost nothing, big enough that a colour isn't averaged away
 * with the black or white next to it. */
export const SAMPLE_SIZE = 32;

/** Hues are counted in this many slices (10° each) to find the picture's main one. */
const HUE_SLICES = 36;
/** How a slice's neighbours count with it, by distance: a hue split across slices counts whole. */
const NEIGHBOURS = [1, 0.8, 0.5];
/** Pixels this near the main hue (in radians) make up its colour. */
const HUE_REACH = Math.PI / 6;
/** Less colour than this share of the picture is a grey picture. */
const MIN_COLOR_SHARE = 0.04;
/** The wash's lightness (OKLCH L): dark enough that white text reads on it, light enough that its hue shows. */
const LIGHTNESS = [0.42, 0.62];
/** Its colourfulness (OKLCH C): enough that the hue shows, short of neon. */
const CHROMA = [0.07, 0.17];
/** A grey picture's wash: darker, with a hint of its overall tone (a sepia photo stays warm). */
const GREY_LIGHTNESS = [0.3, 0.42];
const GREY_CHROMA = 0.03;

const clamp = (value, [low, high]) => Math.min(high, Math.max(low, value));
const smooth = (from, to, x) => {
    const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
    return t * t * (3 - 2 * t);
};

const toLinear = byte => {
    const v = byte / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const toGamma = v => {
    v = Math.min(1, Math.max(0, v));
    return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
};

/** sRGB bytes as OKLab [L, a, b]. */
function oklab(r, g, b) {
    const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    return [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ];
}

/** OKLab as linear RGB, which may be out of 0..1. */
function linearRgb(L, a, b) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
    return [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ];
}

/** OKLCH as sRGB 0..1: the chroma lowered until the colour fits, so its hue and lightness stay. */
export function oklchToRgb(L, C, hue) {
    for (let chroma = C; chroma > 0; chroma -= 0.005) {
        const rgb = linearRgb(L, chroma * Math.cos(hue), chroma * Math.sin(hue));
        if (rgb.every(v => v >= -1e-4 && v <= 1 + 1e-4))
            return rgb.map(toGamma);
    }
    return linearRgb(L, 0, 0).map(toGamma);
}

/** Of `channels`-byte pixels (3 RGB or 4 RGBA), `width` × `height`, rows `stride` bytes apart: the main colour as
 * sRGB 0..1, or null for a picture with nothing to see. */
export function washColor(pixels, width, height, channels = 4, stride = width * channels) {
    // Per pixel: L, a, b, hue, and how much it shows the picture's colour.
    const samples = [];
    const slices = new Float64Array(HUE_SLICES);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * stride + x * channels;
            // See-through pixels say nothing about the colour.
            if (channels === 4 && pixels[i + 3] < 128)
                continue;
            const [L, a, b] = oklab(pixels[i], pixels[i + 1], pixels[i + 2]);
            const chroma = Math.hypot(a, b), hue = Math.atan2(b, a);
            // Colour that shows: some chroma, the more the better, and not lost in black or white.
            const weight = smooth(0.02, 0.08, chroma) * (0.5 + 0.5 * Math.min(1, chroma / 0.15)) *
                smooth(0.12, 0.3, L) * (1 - 0.6 * smooth(0.85, 0.98, L));
            samples.push([L, a, b, hue, weight]);
            if (weight > 0)
                slices[Math.floor((hue / (2 * Math.PI) + 1) % 1 * HUE_SLICES) % HUE_SLICES] += weight;
        }
    }
    if (!samples.length)
        return null;

    let best = -1, bestScore = 0;
    for (let index = 0; index < HUE_SLICES; index++) {
        let score = 0;
        for (let step = -2; step <= 2; step++)
            score += slices[(index + step + HUE_SLICES) % HUE_SLICES] * NEIGHBOURS[Math.abs(step)];
        if (score > bestScore) {
            bestScore = score;
            best = index;
        }
    }

    if (best < 0 || bestScore / samples.length < MIN_COLOR_SHARE) {
        let L = 0, a = 0, b = 0;
        for (const sample of samples) {
            L += sample[0];
            a += sample[1];
            b += sample[2];
        }
        const n = samples.length;
        return oklchToRgb(clamp(L / n, GREY_LIGHTNESS), Math.min(GREY_CHROMA, Math.hypot(a, b) / n), Math.atan2(b, a));
    }

    // The colour of the pixels near the main hue, the nearer the more: averaged as a, b, so hues average right.
    const centre = (best + 0.5) / HUE_SLICES * 2 * Math.PI;
    let L = 0, a = 0, b = 0, total = 0;
    for (const [sL, sa, sb, hue, weight] of samples) {
        const distance = Math.abs(Math.atan2(Math.sin(hue - centre), Math.cos(hue - centre)));
        if (weight <= 0 || distance > HUE_REACH)
            continue;
        const k = weight * (1 - 0.5 * distance / HUE_REACH);
        L += sL * k;
        a += sa * k;
        b += sb * k;
        total += k;
    }
    // Its own hue, its lightness and colourfulness brought into the wash's range (a little more colour, as a wash
    // over glass or black shows less of it).
    return oklchToRgb(clamp(L / total, LIGHTNESS), clamp(1.15 * Math.hypot(a, b) / total, CHROMA), Math.atan2(b, a));
}
