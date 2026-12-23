// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

import * as Theme from '../../gnome-extension/src/theme.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../gnome-extension');

test('the schema offers Black, Glass and Clear Glass, Black by default', () => {
    const schema = readFileSync(resolve(root, 'schemas/org.gnome.shell.extensions.isle.gschema.xml'), 'utf8');
    const key = schema.match(/<key name="island-theme"[\s\S]*?<\/key>/)[0];
    assert.deepEqual([...key.matchAll(/<choice value="([^"]+)"\/>/g)].map(m => m[1]), ['black', 'glass', 'clear', 'crystal']);
    assert.match(key, /<default>'black'<\/default>/);
});

test('glass shows what is behind it; black, and any name it doesn\'t know, is solid black', () => {
    Theme.setTheme('glass');
    assert.equal(Theme.translucent(), true);
    assert.ok(Theme.fill()[3] < 1);
    for (const name of ['black', 'gnome', '']) {
        Theme.setTheme(name);
        assert.equal(Theme.translucent(), false);
        assert.deepEqual(Theme.fill(), [0, 0, 0, 1]);
    }
});

test('the glass tint runs from clear glass to dark smoked glass, still see-through', () => {
    // The smoke deepens and its colour darkens along the slider, never past opaque.
    const smoke = () => Theme.fill()[3];
    const shade = () => Theme.solid().reduce((sum, c) => sum + c, 0);
    Theme.setTheme('glass', 0);
    const clear = [...Theme.fill()], light = [smoke(), shade()];
    Theme.setTheme('glass', 50);
    const mid = [smoke(), shade()];
    Theme.setTheme('glass', 100);
    const dark = [smoke(), shade()];
    assert.ok(light[0] < mid[0] && mid[0] < dark[0] && dark[0] < 1);
    assert.ok(light[1] > mid[1] && mid[1] > dark[1]);
    Theme.setTheme('black', 100);
    assert.deepEqual(Theme.fill(), [0, 0, 0, 1]);
    Theme.setTheme('glass', 0);
    assert.deepEqual(Theme.fill(), clear);
});

test('the shell colour lies over glass at its own opacity, whatever the tint', () => {
    Theme.setShellFill([0.2, 0.4, 0.6, 1]);
    Theme.setShellOpacity(0.25);
    for (const tint of [0, 50, 100]) {
        Theme.setTheme('glass', tint);
        assert.deepEqual(Theme.fill(), [0.2, 0.4, 0.6, 0.25]);
    }
    Theme.setShellOpacity(1);
    assert.deepEqual(Theme.solid().map(c => Math.round(c * 1000) / 1000), [0.2, 0.4, 0.6]);
    Theme.setTheme('black');
    assert.deepEqual(Theme.fill(), [0.2, 0.4, 0.6, 1]);
    Theme.setShellFill(null);
});

test('light shell colours flip the island to dark ink and a dark rim', () => {
    Theme.setShellFill(null);
    assert.equal(Theme.isLight(), false);
    Theme.setShellFill([0.12, 0.12, 0.14, 1]);
    assert.equal(Theme.isLight(), false);
    Theme.setShellFill([0.94, 0.93, 0.91, 1]);
    assert.equal(Theme.isLight(), true);
    Theme.setTheme('glass');
    assert.deepEqual(Theme.edge().color, [0, 0, 0]);
    Theme.setShellFill(null);
    Theme.setTheme('black');
});
