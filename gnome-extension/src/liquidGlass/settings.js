// SPDX-License-Identifier: GPL-3.0-or-later
// The look of Isle's liquid glass: Liquid Glass's settings (see NOTICE-liquid-glass.txt) fixed at the values the
// island was tuned with, read through the part of Gio.Settings its renderer uses. They never change, so nothing
// is ever notified.

const VALUES = {
    'blur-method': 0,
    'glass-ao-intensity': 0.7,
    'glass-ao-radius': 1.0,
    'glass-backdrop-highlights': true,
    'glass-blur-downscale': 2,
    'glass-chroma-strength': 0.0,
    'glass-corner-smoothing': 0.6,
    'glass-debug-diagnostics': false,
    'glass-displacement-scale': 28.0,
    'glass-edge-smoothing': 0.5,
    'glass-ior': 2.4,
    'glass-light-angle-deg': 230.0,
    'glass-max-z': 88.0,
    'glass-profile-shape-n': 3.6,
    'glass-rim-directional-power': 1.9,
    'glass-rim-intensity': 0.5,
    'glass-rim-light-color-intensity': 1.0,
    'glass-rim-power': 3.0,
    'glass-rim-width': 2.3,
    'glass-sheen-intensity': 0.0,
    'glass-shininess': 42.0,
    'glass-specular-intensity': 0.0,
    'output-logs': false,
    'shadow-intensity': 0.07,
    'shadow-radius': 50.0,
    'island-blur-radius': 4,
    'island-brightness': 1.0,
    'island-contrast': 1.0,
    'island-saturation': 1.5,
    'island-tint-color': '#000000',
    'island-tint-strength': 0.08,
    'island-outline-enabled': false,
    'island-outline-width': 1.0,
    'island-outline-color': '#000000',
};

function value(key) {
    if (!(key in VALUES))
        throw new Error(`Isle: no liquid glass setting ${key}`);
    return VALUES[key];
}

/** Liquid Glass's settings, as its renderer reads them. */
export const glassSettings = {
    get_int: value,
    get_double: value,
    get_boolean: value,
    get_string: value,
    connect: () => 0,
    disconnect: () => {},
};
