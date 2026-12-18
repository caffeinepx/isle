import test from 'node:test';
import assert from 'node:assert/strict';

import {islandOutline, metricsFromIsland} from '../../gnome-extension/src/liquidGlass/isleShape.js';

const base = {width: 200, height: 40, radius: 16, shoulder: 8, topInset: 32, fraction: 0};

test('the notch outline keeps its bar, shoulders and square top', () => {
    const o = islandOutline({...base, pillGap: null}, 1);
    assert.equal(o.bar, 32);
    assert.equal(o.crown, 0);
    assert.equal(o.gap, 0);
    assert.ok(o.shoulder > 0);
});

test('a pill is round all over, floats gap below the top, has no bar or shoulders', () => {
    const o = islandOutline({...base, pillGap: 6}, 1);
    assert.equal(o.bar, 0);
    assert.equal(o.shoulder, 0);
    assert.equal(o.gap, 6);
    assert.equal(o.crown, o.radius);
    assert.equal(o.radius, 16);
    assert.equal(o.cx, 8 + 100);
    assert.equal(o.body, 100);
});

test('a pill\'s corners are at most half its body', () => {
    assert.equal(islandOutline({...base, height: 20, pillGap: 6}, 1).crown, 7);
    assert.equal(islandOutline({...base, width: 10, radius: 50, height: 90, pillGap: 0}, 1).crown, 5);
});

test('nothing to draw while the island has no size', () => {
    assert.equal(islandOutline({...base, width: 0, pillGap: 4}, 1), null);
});

test('metricsFromIsland reads the pill gap, and null for a notch', () => {
    const island = {_width: {value: 200}, _height: {value: 40}, _radius: {value: 16}, _shoulder: {value: 8},
        _topInset: 32, _islandFraction: 0, _pillGap: null};
    assert.equal(metricsFromIsland(island).pillGap, null);
    island._pillGap = 5;
    assert.equal(metricsFromIsland(island).pillGap, 5);
});
