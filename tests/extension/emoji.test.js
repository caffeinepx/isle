// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {EMOJI_CATEGORIES, EMOJIS, filterEmojis, recordRecent} from '../../gnome-extension/src/emojiData.js';
import {GIPHY_BASE, buildGiphyUrl, parseGiphyResponse} from '../../gnome-extension/src/giphyRules.js';
import {DEFAULT_ORDER, pageOrder} from '../../gnome-extension/src/pageOrder.js';

test('emoji dataset has unique characters and valid categories', () => {
    const validCategories = new Set(EMOJI_CATEGORIES.map(c => c.id).filter(id => id !== 'recent'));
    assert.ok(EMOJIS.length >= 250, 'should bundle a rich offline emoji dataset');
    const chars = new Set();
    for (const item of EMOJIS) {
        assert.ok(item.char && item.name, 'each emoji has char and name');
        assert.ok(validCategories.has(item.category), `valid category for ${item.name}: ${item.category}`);
        assert.ok(!chars.has(item.char), `no duplicate char: ${item.char}`);
        chars.add(item.char);
    }
});

test('filterEmojis browses by category and recent list', () => {
    const food = filterEmojis('', 'food');
    assert.ok(food.length > 20);
    assert.ok(food.every(e => e.category === 'food'));
    assert.ok(food.some(e => e.char === '🍕'));

    const recent = filterEmojis('', 'recent', ['🔥', '🍕', 'not-an-emoji']);
    assert.deepEqual(recent.map(e => e.char), ['🔥', '🍕']);
});

test('filterEmojis searches across all categories with multi-token matching and ranking', () => {
    const coffee = filterEmojis('coffee', 'smileys');
    assert.ok(coffee.some(e => e.char === '☕'));

    const fireHeart = filterEmojis('heart fire', 'smileys');
    assert.ok(fireHeart.some(e => e.char === '❤️‍🔥'));

    const exact = filterEmojis('fire', 'objects');
    assert.equal(exact[0].char, '🔥', 'exact name match ranks first');

    const byChar = filterEmojis('🚀', 'smileys');
    assert.equal(byChar[0].char, '🚀');

    assert.deepEqual(filterEmojis('zzzz-nonexistent-emoji', 'smileys'), []);
});

test('recordRecent prepends, deduplicates, and caps length', () => {
    let recent = [];
    recent = recordRecent(recent, '😀', 3);
    recent = recordRecent(recent, '🔥', 3);
    recent = recordRecent(recent, '🍕', 3);
    recent = recordRecent(recent, '😀', 3);
    assert.deepEqual(recent, ['😀', '🍕', '🔥']);
    recent = recordRecent(recent, '🚀', 3);
    assert.deepEqual(recent, ['🚀', '😀', '🍕']);
});

test('buildGiphyUrl returns null without a key and builds trending or search URLs', () => {
    assert.equal(buildGiphyUrl('', 'cats'), null);
    assert.equal(buildGiphyUrl('   ', ''), null);

    const trending = new URL(buildGiphyUrl('demo-key', '  '));
    assert.equal(`${trending.origin}${trending.pathname}`, `${GIPHY_BASE}/trending`);
    assert.equal(trending.searchParams.get('api_key'), 'demo-key');
    assert.equal(trending.searchParams.get('limit'), '18');
    assert.equal(trending.searchParams.get('rating'), 'pg-13');
    assert.equal(trending.searchParams.has('q'), false);

    const search = new URL(buildGiphyUrl('demo-key', 'happy cat', {limit: 12, offset: 6, rating: 'g'}));
    assert.equal(`${search.origin}${search.pathname}`, `${GIPHY_BASE}/search`);
    assert.equal(search.searchParams.get('q'), 'happy cat');
    assert.equal(search.searchParams.get('limit'), '12');
    assert.equal(search.searchParams.get('offset'), '6');
    assert.equal(search.searchParams.get('rating'), 'g');
    assert.equal(search.searchParams.get('lang'), 'en');
});

test('parseGiphyResponse extracts valid GIFs and skips incomplete entries', () => {
    assert.deepEqual(parseGiphyResponse(null), []);
    assert.deepEqual(parseGiphyResponse({data: 'bad'}), []);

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
            {
                id: 'fallback1',
                title: '',
                images: {
                    fixed_width: {url: 'https://media.giphy.com/f1/200w.gif'},
                },
            },
            {id: '', images: {fixed_width: {url: 'https://media.giphy.com/noid.gif'}}},
            {id: 'noimg', images: {}},
        ],
    });

    assert.equal(items.length, 2);
    assert.deepEqual(items[0], {
        id: 'abc123',
        title: 'Dancing Cat',
        previewUrl: 'https://media.giphy.com/abc123/still.gif',
        gifUrl: 'https://media.giphy.com/abc123/200w.gif',
        shareUrl: 'https://media.giphy.com/abc123/giphy.gif',
        width: 100,
        height: 80,
    });
    assert.equal(items[1].title, 'GIF');
    assert.equal(items[1].previewUrl, 'https://media.giphy.com/f1/200w.gif');
    assert.equal(items[1].shareUrl, 'https://media.giphy.com/f1/200w.gif');
    assert.equal(items[1].width, 200);
    assert.equal(items[1].height, 150);
});

test('emoji page is registered in DEFAULT_ORDER after weather', () => {
    assert.ok(DEFAULT_ORDER.includes('emoji'));
    assert.equal(DEFAULT_ORDER.indexOf('emoji'), DEFAULT_ORDER.indexOf('weather') + 1);
    const migrated = pageOrder(['home', 'weather', 'music']);
    assert.equal(migrated.indexOf('emoji'), migrated.indexOf('weather') + 1);
});
