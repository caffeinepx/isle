// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
    EMOJI_CATEGORIES,
    EMOJIS,
    SKIN_TONES,
    applySkinTone,
    filterEmojis,
    findEmojiByChar,
    recordRecent,
    skinToneSample,
    stripSkinTone,
} from '../../gnome-extension/src/emojiData.js';
import {
    GIPHY_BASE,
    buildGiphyUrl,
    isFavoriteGif,
    layoutMasonry,
    parseFavoriteGifs,
    parseGiphyResponse,
    gifFrameDelayMs,
    parseGiphyPagination,
    shouldLoadMoreGifs,
    animatedPreviewUrl,
    serializeFavoriteGifs,
    toggleFavoriteGif,
} from '../../gnome-extension/src/giphyRules.js';
import {DEFAULT_ORDER, pageOrder} from '../../gnome-extension/src/pageOrder.js';

test('emoji dataset covers full Unicode set across all categories including recent Unicode emojis', () => {
    const validCategories = new Set(EMOJI_CATEGORIES.map(c => c.id).filter(id => id !== 'recent'));
    assert.ok(EMOJIS.length >= 1800, `expected full Unicode set, got ${EMOJIS.length}`);
    const seen = new Set();
    for (const item of EMOJIS) {
        assert.ok(item.char && item.name, 'each emoji has char and name');
        assert.ok(validCategories.has(item.category), `valid category for ${item.name}: ${item.category}`);
        assert.ok(!seen.has(item.char), `no duplicate char: ${item.char}`);
        seen.add(item.char);
    }
    // Recent Unicode 15.1 / 16.0 emojis
    for (const modern of ['🫡', '🫠', '🫰', '🩷', '🩵', '🐦‍🔥', '🍋‍🟩', '🫩', '🫆', '🪾', '🫜', '🪉', '🪏', '🫟', '🇨🇦'])
        assert.ok(findEmojiByChar(modern), `expected modern emoji ${modern}`);
});

test('skin tones apply to tone-capable emojis and leave others untouched', () => {
    assert.equal(SKIN_TONES.length, 6);
    assert.equal(skinToneSample(''), '👋');
    assert.equal(skinToneSample('medium'), '👋🏽');
    assert.equal(skinToneSample('unknown'), '👋');

    const wave = findEmojiByChar('👋');
    assert.equal(wave.tone, true);
    assert.equal(applySkinTone(wave, ''), '👋');
    assert.equal(applySkinTone(wave, 'light'), '👋🏻');
    assert.equal(applySkinTone(wave, 'dark'), '👋🏿');

    const peace = findEmojiByChar('✌️');
    assert.equal(peace.tone, true);
    assert.equal(applySkinTone(peace, 'medium'), '✌🏽');

    const coder = findEmojiByChar('🧑‍💻');
    assert.equal(coder.tone, true);
    assert.equal(applySkinTone(coder, 'medium-dark'), '🧑🏾‍💻');

    const grin = findEmojiByChar('😀');
    assert.equal(grin.tone, false);
    assert.equal(applySkinTone(grin, 'dark'), '😀');

    assert.equal(stripSkinTone('👋🏽'), '👋');
});

test('filterEmojis browses by category, searches across all categories, and resolves recents', () => {
    const flags = filterEmojis('', 'flags');
    assert.ok(flags.length > 200);
    assert.ok(flags.some(e => e.char === '🇨🇦'));

    const recent = filterEmojis('', 'recent', ['🔥', '👋🏽', 'not-an-emoji']);
    assert.deepEqual(recent.map(e => e.char), ['🔥', '👋']);

    const phoenix = filterEmojis('phoenix', 'smileys');
    assert.ok(phoenix.some(e => e.char === '🐦‍🔥'));

    const exact = filterEmojis('fire', 'objects');
    assert.equal(exact[0].char, '🔥');

    assert.deepEqual(filterEmojis('zzzz-nonexistent-emoji', 'smileys'), []);
});

test('recordRecent stores base emoji, deduplicates, and caps length', () => {
    let recent = [];
    recent = recordRecent(recent, '👋🏽', 3);
    recent = recordRecent(recent, '🔥', 3);
    recent = recordRecent(recent, '🍕', 3);
    recent = recordRecent(recent, '👋🏻', 3);
    assert.deepEqual(recent, ['👋', '🍕', '🔥']);
    recent = recordRecent(recent, '🚀', 3);
    assert.deepEqual(recent, ['🚀', '👋', '🍕']);
});

test('buildGiphyUrl returns null when key or query is empty (no trending) and builds search URL', () => {
    assert.equal(buildGiphyUrl('', 'cats'), null);
    assert.equal(buildGiphyUrl('demo-key', ''), null);
    assert.equal(buildGiphyUrl('demo-key', '   '), null);

    const search = new URL(buildGiphyUrl('demo-key', 'happy cat', {limit: 12, offset: 6, rating: 'g'}));
    assert.equal(`${search.origin}${search.pathname}`, `${GIPHY_BASE}/search`);
    assert.equal(search.searchParams.get('api_key'), 'demo-key');
    assert.equal(search.searchParams.get('q'), 'happy cat');
    assert.equal(search.searchParams.get('limit'), '12');
    assert.equal(search.searchParams.get('offset'), '6');
    assert.equal(search.searchParams.get('rating'), 'g');
    assert.equal(search.searchParams.get('lang'), 'en');
});

test('parseGiphyResponse extracts valid GIFs and skips incomplete entries', () => {
    assert.deepEqual(parseGiphyResponse(null), []);
    const items = parseGiphyResponse({
        data: [
            {
                id: 'abc123',
                title: 'Dancing Cat',
                url: 'https://giphy.com/gifs/abc123',
                images: {
                    fixed_width_small_still: {url: 'https://media.giphy.com/abc123/still.gif', width: '100', height: '80'},
                    fixed_width: {url: 'https://media.giphy.com/abc123/200w.gif'},
                    original: {url: 'https://media.giphy.com/abc123/giphy.gif'},
                },
            },
            {id: '', images: {fixed_width: {url: 'https://media.giphy.com/noid.gif'}}},
        ],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].id, 'abc123');
    assert.equal(items[0].shareUrl, 'https://media.giphy.com/abc123/giphy.gif');
});

test('favorite GIFs toggle, persist, and parse cleanly', () => {
    const a = {id: 'g1', title: 'Cat', previewUrl: 'https://a/p.gif', gifUrl: 'https://a/g.gif', shareUrl: 'https://a/s.gif'};
    const b = {id: 'g2', title: 'Dog', previewUrl: 'https://b/p.gif', gifUrl: 'https://b/g.gif', shareUrl: 'https://b/s.gif'};

    let favs = [];
    favs = toggleFavoriteGif(favs, a);
    assert.equal(isFavoriteGif(favs, 'g1'), true);
    favs = toggleFavoriteGif(favs, b);
    assert.deepEqual(favs.map(x => x.id), ['g2', 'g1']);

    const roundTrip = parseFavoriteGifs(serializeFavoriteGifs(favs));
    assert.deepEqual(roundTrip.map(x => x.id), ['g2', 'g1']);

    favs = toggleFavoriteGif(favs, a);
    assert.equal(isFavoriteGif(favs, 'g1'), false);
    assert.deepEqual(favs.map(x => x.id), ['g2']);

    assert.deepEqual(parseFavoriteGifs('not-json'), []);
});

test('emoji page is registered in DEFAULT_ORDER after weather', () => {
    assert.ok(DEFAULT_ORDER.includes('emoji'));
    assert.equal(DEFAULT_ORDER.indexOf('emoji'), DEFAULT_ORDER.indexOf('weather') + 1);
    const migrated = pageOrder(['home', 'weather', 'music']);
    assert.equal(migrated.indexOf('emoji'), migrated.indexOf('weather') + 1);
});

test('layoutMasonry places GIFs into shortest column with clamped natural aspect ratio', () => {
    const items = [
        {id: 'tall', width: 100, height: 200},   // 2:1 -> 160 * 2 = 320 -> clamped to 190
        {id: 'wide', width: 200, height: 50},    // 1:4 -> 160 * 0.25 = 40 -> clamped to 74
        {id: 'sq', width: 100, height: 100},     // 1:1 -> 160
        {id: 'next', width: 200, height: 150},   // 3:4 -> 120, goes into shortest column (col 1 with 'wide')
    ];
    const cols = layoutMasonry(items, 3, 160, {gap: 8, minHeight: 74, maxHeight: 190});
    assert.equal(cols.length, 3);
    assert.deepEqual(cols[0].map(e => [e.item.id, e.height]), [['tall', 190]]);
    assert.deepEqual(cols[1].map(e => [e.item.id, e.height]), [['wide', 74], ['next', 120]]);
    assert.deepEqual(cols[2].map(e => [e.item.id, e.height]), [['sq', 160]]);
});

test("gif frame delay clamps tiny delays and defaults negative delays", () => {
    assert.equal(gifFrameDelayMs(0), 40);
    assert.equal(gifFrameDelayMs(10), 40);
    assert.equal(gifFrameDelayMs(120), 120);
    assert.equal(gifFrameDelayMs(-1), 80);
});

test("giphy preview prefers an animated rendition and pagination is read", () => {
    const items = parseGiphyResponse({
        data: [{
            id: "abc123",
            title: "Cat",
            images: {
                fixed_width_small_still: {url: "https://media.giphy.com/abc123/100w_s.gif", width: "100", height: "80"},
                fixed_width_small: {url: "https://media.giphy.com/abc123/100w.gif", width: "100", height: "80"},
                fixed_width: {url: "https://media.giphy.com/abc123/200w.gif"},
                original: {url: "https://media.giphy.com/abc123/giphy.gif"},
            },
        }],
    });
    assert.equal(items[0].previewUrl, "https://media.giphy.com/abc123/100w.gif");
    assert.equal(animatedPreviewUrl({previewUrl: "https://media.giphy.com/abc123/100w_s.gif", gifUrl: "https://media.giphy.com/abc123/200w.gif"}), "https://media.giphy.com/abc123/200w.gif");
    assert.deepEqual(parseGiphyPagination({pagination: {total_count: 80, count: 24, offset: 24}}), {totalCount: 80, count: 24, offset: 24});
});

test("more GIFs load near the bottom until the offset reaches the total", () => {
    assert.equal(shouldLoadMoreGifs({value: 500, upper: 700, pageSize: 180, offset: 24, totalCount: 90}), true);
    assert.equal(shouldLoadMoreGifs({value: 0, upper: 700, pageSize: 180, offset: 24, totalCount: 90}), false);
    assert.equal(shouldLoadMoreGifs({value: 500, upper: 700, pageSize: 180, offset: 90, totalCount: 90}), false);
    assert.equal(shouldLoadMoreGifs({value: 500, upper: 700, pageSize: 180, offset: 24, totalCount: 90, loadingMore: true}), false);
});
