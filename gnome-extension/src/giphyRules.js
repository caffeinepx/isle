// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

// Pure Giphy API URL building and response parsing, kept apart from GNOME so tests run it anywhere (tests/).

export const GIPHY_BASE = 'https://api.giphy.com/v1/gifs';
export const DEFAULT_LIMIT = 18;
export const DEFAULT_RATING = 'pg-13';

function encodeParams(entries) {
    return entries
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join('&');
}

/** Builds the Giphy trending or search URL, or null when no API key is configured. */
export function buildGiphyUrl(apiKey, query = '', {limit = DEFAULT_LIMIT, offset = 0, rating = DEFAULT_RATING} = {}) {
    const key = String(apiKey ?? '').trim();
    if (!key)
        return null;
    const trimmed = String(query ?? '').trim();
    const params = [
        ['api_key', key],
        ['limit', limit],
        ['offset', offset],
        ['rating', rating],
    ];
    if (trimmed) {
        params.push(['q', trimmed], ['lang', 'en']);
        return `${GIPHY_BASE}/search?${encodeParams(params)}`;
    }
    return `${GIPHY_BASE}/trending?${encodeParams(params)}`;
}

/** Parses a Giphy JSON payload into clean card items: `{id, title, previewUrl, gifUrl, shareUrl, width, height}`. */
export function parseGiphyResponse(payload) {
    const list = Array.isArray(payload?.data) ? payload.data : [];
    const items = [];
    for (const raw of list) {
        if (!raw || typeof raw !== 'object')
            continue;
        const id = String(raw.id ?? '').trim();
        if (!id)
            continue;
        const images = raw.images ?? {};
        const preview = images.fixed_width_small_still?.url ||
            images.fixed_width_still?.url ||
            images.fixed_height_small_still?.url ||
            images.downsized_still?.url ||
            images.fixed_width_small?.url ||
            images.fixed_width?.url || '';
        const gif = images.fixed_width?.url ||
            images.downsized_medium?.url ||
            images.downsized?.url ||
            images.original?.url || '';
        const share = images.original?.url || raw.url || gif;
        if (!preview || !gif)
            continue;
        const dim = images.fixed_width_small_still || images.fixed_width_still || images.fixed_width || {};
        const width = Number.parseInt(dim.width, 10) || 200;
        const height = Number.parseInt(dim.height, 10) || 150;
        items.push({
            id,
            title: String(raw.title ?? '').trim() || 'GIF',
            previewUrl: preview,
            gifUrl: gif,
            shareUrl: share,
            width,
            height,
        });
    }
    return items;
}
