// SPDX-License-Identifier: GPL-3.0-or-later
// Adapted from Liquid Glass's isleGlass (MIT, Copyright (c) 2026 Ryosuke Watanabe; see NOTICE-liquid-glass.txt).

// The island's liquid glass: Liquid Glass's renderer, which reads what is behind it from the screen as the screen
// is drawn (no copies of windows or the top bar, so another extension's blur under the island is just pixels to
// it), cut to the island's outline. It lies just under the island, beside it in the same parent; the island's own
// shape (its colour, at Settings' colour opacity, and its rim) is drawn over it.

import GLib from 'gi://GLib';
import St from 'gi://St';

import {BackdropGlass, trackViewPaints, untrackViewPaints} from './rendering/backdropGlass.js';
import {clearShaderSources} from './rendering/pipelines.js';
import {ensureGlassAllocated, isActorValid} from './actors.js';
import {hexToColorArray, startSyncLoop, stopStageLoop} from './animation.js';
import {islandOutline, metricsFromIsland} from './isleShape.js';
import {glassSettings} from './settings.js';

/** Where the shaders are: `shaders/` beside this file. */
const PATH = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
// The island is small. The glass reaches past it, or the rim samples the edge of the blur and the shadow is cut.
const MARGIN = 128;
const SHADOW_MAX = 40;
/** What `_sync` compares to see the island has changed: its place, size and outline. */
const KEY_LENGTH = 11;

/** Glasses alive: the screen's paints are followed while there is one. */
let users = 0;

/** The renderer's logger: only what went wrong (shaders that would not load, an offscreen it could not make). */
const logger = {
    enabled: false,
    log() {},
    debug() {},
    warn: (...args) => console.warn('Isle:', ...args),
    error: (...args) => console.error('Isle:', ...args),
};

function uiScale() {
    return St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
}

/** Liquid glass under `island` (an Island) while `enabled`. */
export class IslandGlass {
    constructor(island) {
        this._island = island;
        this._glass = null;
        this._frameSignal = 0;
        this._frameFirst = 0;
        this._key = new Float64Array(KEY_LENGTH);
        this._lastKey = new Float64Array(KEY_LENGTH).fill(NaN);
    }

    /** Shows the glass under the island, or takes it away. */
    set enabled(enabled) {
        if (enabled && !this._glass)
            this._attach();
        else if (!enabled && this._glass)
            this._detach();
    }

    get enabled() {
        return Boolean(this._glass);
    }

    /** The glass actor under the island, or null while glass is off. */
    get actor() {
        return this._glass;
    }

    destroy() {
        this._detach();
        this._island = null;
    }

    _attach() {
        if (users++ === 0)
            trackViewPaints();
        const glass = new BackdropGlass({extensionPath: PATH, settings: glassSettings, logger, owner: 'isle',
            outline: 'island'});
        glass.setPadding(0);
        glass.setShadowMaxRadius(SHADOW_MAX);
        // The island's corners are arcs of circles: smoothed corners would miss them.
        glass.setCornerSmoothingEnabled(false);
        glass.setTintColor(...hexToColorArray(glassSettings.get_string('island-tint-color')));
        glass.setTintStrength(glassSettings.get_double('island-tint-strength'));
        glass.setBlurRadius(glassSettings.get_int('island-blur-radius'));
        glass.setBrightness(glassSettings.get_double('island-brightness'));
        glass.setContrast(glassSettings.get_double('island-contrast'));
        glass.setSaturation(glassSettings.get_double('island-saturation'));
        glass.hide();
        this._glass = glass;
        this._lastKey.fill(NaN);
        startSyncLoop(this._signalSlot, this._firstSlot, {
            alive: () => Boolean(this._glass) && isActorValid(this._glass),
            honourFreeze: true,
            errorTag: 'Isle glass',
            step: () => {
                ensureGlassAllocated(this._glass);
                this._sync();
            },
        });
        this._sync();
    }

    _detach() {
        stopStageLoop(this._signalSlot, this._firstSlot);
        const glass = this._glass;
        this._glass = null;
        if (!glass)
            return;
        glass.cleanup();
        if (isActorValid(glass))
            glass.destroy();
        if (--users === 0) {
            untrackViewPaints();
            clearShaderSources();
        }
    }

    /** Just under the island, in its parent. */
    _stack() {
        const glass = this._glass, island = this._island;
        const parent = island.get_parent();
        if (!parent) {
            glass.get_parent()?.remove_child(glass);
            return false;
        }
        if (glass.get_parent() !== parent) {
            glass.get_parent()?.remove_child(glass);
            parent.insert_child_below(glass, island);
        } else if (glass.get_next_sibling() !== island) {
            parent.set_child_below_sibling(glass, island);
        }
        return true;
    }

    /** Follows the island's outline, every frame: its springs move it between layouts. */
    _sync() {
        const island = this._island, glass = this._glass;
        if (!island || !glass || !isActorValid(island) || !this._stack())
            return;
        const metrics = island.mapped && island.visible ? metricsFromIsland(island) : null;
        const outline = metrics ? islandOutline(metrics, uiScale()) : null;
        if (!outline) {
            if (glass.visible)
                glass.hide();
            return;
        }
        if (!glass.visible)
            glass.show();
        const [x, y] = island.get_position();
        // The allocation lags the springs by a frame; the glass covers the shape as it is this frame.
        const width = Math.max(island.width, Math.ceil(metrics.width + 2 * metrics.shoulder));
        const height = Math.max(island.height, Math.ceil(metrics.height));
        // Compared in place, to the quarter pixel: this runs every frame, so it allocates nothing.
        const key = this._key;
        key[0] = x;
        key[1] = y;
        key[2] = width;
        key[3] = height;
        key[4] = outline.cx;
        key[5] = outline.bar;
        key[6] = outline.body;
        key[7] = outline.shoulder;
        key[8] = outline.radius;
        key[9] = outline.height;
        key[10] = outline.gap;
        const last = this._lastKey;
        let same = true;
        for (let i = 0; i < KEY_LENGTH; i++) {
            const q = Math.round(key[i] * 4) / 4;
            if (last[i] !== q) {
                last[i] = q;
                same = false;
            }
        }
        if (same) {
            glass.syncSources();
            return;
        }
        glass.set_position(x - MARGIN, y - MARGIN);
        glass.set_size(width + MARGIN * 2, height + MARGIN * 2);
        glass.setResolution(width + MARGIN * 2, height + MARGIN * 2);
        const left = outline.cx - outline.body - outline.shoulder;
        // A pill floats `gap` below the top: the glass starts there, and its top corners are round.
        const top = MARGIN + outline.gap;
        const tall = outline.height - outline.gap;
        glass.setGlassGeometry(MARGIN + left, top, (outline.body + outline.shoulder) * 2, tall);
        glass.setNotch({
            cx: MARGIN + outline.cx, y: top, height: tall,
            bar: outline.bar, body: outline.body, shoulder: outline.shoulder, radius: outline.radius,
            crown: outline.crown,
        });
        glass.syncSources();
    }

    get _signalSlot() {
        return {get: () => this._frameSignal, set: id => (this._frameSignal = id)};
    }

    get _firstSlot() {
        return {get: () => this._frameFirst, set: id => (this._frameFirst = id)};
    }
}
