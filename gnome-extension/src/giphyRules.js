// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

// Pure Giphy API URL building, response parsing, masonry layout, and GIF favorites persistence helpers.
// Kept apart from GNOME so tests run it anywhere (tests/).

export const GIPHY_BASE = 'https://api.giphy.com/v1/gifs';
export const DEFAULT_LIMIT = 24;
export const DEFAULT_RATING = 'pg-13';

function encodeParams(entries) {
    return entries
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join('&');
}

/** Builds the Giphy search URL, or null when either the API key or search query is empty. */
export function buildGiphyUrl(apiKey, query = '', {limit = DEFAULT_LIMIT, offset = 0, rating = DEFAULT_RATING} = {}) {
    const key = String(apiKey ?? '').trim();
    const trimmed = String(query ?? '').trim();
    if (!key || !trimmed)
        return null;
    const params = [
        ['api_key', key],
        ['q', trimmed],
        ['limit', limit],
        ['offset', offset],
        ['rating', rating],
        ['lang', 'en'],
    ];
    return `${GIPHY_BASE}/search?${encodeParams(params)}`;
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
        const preview = images.fixed_width_small?.url ||
            images.fixed_width?.url ||
            images.downsized?.url ||
            images.original?.url || '';
        const gif = images.fixed_width?.url ||
            images.downsized_medium?.url ||
            images.downsized?.url ||
            images.original?.url || '';
        const share = images.original?.url || raw.url || gif;
        if (!preview || !gif)
            continue;
        const dim = images.fixed_width_small || images.fixed_width || {};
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

/** Places GIF items into `columnCount` masonry columns (shortest-column-first), preserving natural aspect ratios. */
export function layoutMasonry(items, columnCount, colWidth, {gap = 8, minHeight = 72, maxHeight = 200} = {}) {
    const count = Math.max(1, Math.floor(columnCount) || 1);
    const columns = Array.from({length: count}, () => []);
    const heights = new Array(count).fill(0);
    for (const item of items ?? []) {
        const w = Math.max(1, Number(item?.width) || 200);
        const h = Math.max(1, Number(item?.height) || 150);
        const natural = Math.round(colWidth * (h / w));
        const clamped = Math.max(minHeight, Math.min(maxHeight, natural));
        let shortest = 0;
        for (let i = 1; i < count; i++) {
            if (heights[i] < heights[shortest])
                shortest = i;
        }
        columns[shortest].push({item, height: clamped});
        heights[shortest] += clamped + gap;
    }
    return columns;
}

/** Whether `id` is in the saved `favorites` array. */
export function isFavoriteGif(favorites, id) {
    return Array.isArray(favorites) && favorites.some(item => item?.id === id);
}

/** Adds `item` to the front of `favorites` if absent, or removes it if already present. */
export function toggleFavoriteGif(favorites, item, limit = 60) {
    const list = Array.isArray(favorites) ? favorites : [];
    if (!item?.id)
        return [...list];
    if (list.some(other => other?.id === item.id))
        return list.filter(other => other?.id !== item.id);
    const clean = {
        id: String(item.id),
        title: String(item.title || 'GIF'),
        previewUrl: String(item.previewUrl || ''),
        gifUrl: String(item.gifUrl || ''),
        shareUrl: String(item.shareUrl || item.gifUrl || ''),
        width: Number(item.width) || 200,
        height: Number(item.height) || 150,
    };
    if (!clean.previewUrl || !clean.gifUrl)
        return [...list];
    return [clean, ...list].slice(0, limit);
}

/** Safely parses persisted favorite GIFs JSON text. */
export function parseFavoriteGifs(text) {
    try {
        const parsed = JSON.parse(String(text ?? '[]'));
        if (!Array.isArray(parsed))
            return [];
        return parsed.filter(item => item && typeof item.id === 'string' && item.previewUrl && item.gifUrl);
    } catch {
        return [];
    }
}

/** Serializes favorite GIFs to JSON text. */
export function serializeFavoriteGifs(favorites) {
    return JSON.stringify(Array.isArray(favorites) ? favorites : [], null, 2);
}

/** Frame delay for an animated GIF, in milliseconds. */
export function gifFrameDelayMs(delay) {
    const n = Number(delay);
    if (!Number.isFinite(n) || n < 0)
        return 80;
    return Math.max(40, n);
}

/** Giphy pagination fields, or zeros when absent. */
export function parseGiphyPagination(payload) {
    const p = payload?.pagination ?? {};
    return {
        totalCount: Math.max(0, Number(p.total_count) || 0),
        count: Math.max(0, Number(p.count) || 0),
        offset: Math.max(0, Number(p.offset) || 0),
    };
}

/** Whether a saved preview URL is a still frame rather than an animated GIF. */
export function isStillPreviewUrl(url) {
    const raw = String(url ?? '').toLowerCase();
    return raw.includes('still') || raw.includes('_s.gif') || raw.includes('_s.png') || raw.endsWith('.png');
}

/** Preview URL to animate: the stored preview unless it is a still, then the GIF itself. */
export function animatedPreviewUrl(item) {
    const preview = String(item?.previewUrl ?? '');
    const gif = String(item?.gifUrl ?? '');
    if (preview && !isStillPreviewUrl(preview))
        return preview;
    return gif || preview;
}

/** True when the scroll position is within threshold px of the bottom and more results remain. */
export function shouldLoadMoreGifs({value = 0, upper = 0, pageSize = 0, offset = 0, totalCount = 0, loadingMore = false, threshold = 140} = {}) {
    if (loadingMore || totalCount <= 0 || offset >= totalCount)
        return false;
    if (upper <= 0)
        return false;
    return value + pageSize >= upper - threshold;
}
