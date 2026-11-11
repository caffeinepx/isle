// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

// Colours to wash the island in: picked from a picture (a song's cover, a
// file on the shelf; see washColor.js) or, for a file without one, from its type.

import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';

import {SAMPLE_SIZE, washColor} from './washColor.js';
import {memoByFile} from './widgets.js';

/** The picture's main colour (RGB 0..1) toned for a wash, or null (see washColor.js). */
export function vividColor(pixbuf) {
    const sample = pixbuf.get_width() <= SAMPLE_SIZE && pixbuf.get_height() <= SAMPLE_SIZE
        ? pixbuf
        : pixbuf.scale_simple(SAMPLE_SIZE, SAMPLE_SIZE, GdkPixbuf.InterpType.BILINEAR);
    if (!sample)
        return null;
    return washColor(sample.get_pixels(), sample.get_width(), sample.get_height(), sample.get_n_channels(),
        sample.get_rowstride());
}

/** `vividColor` of the picture file at `path`, read small; null if unreadable. */
export const vividColorOfFile = memoByFile(path => {
    if (!path)
        return null;
    try {
        return vividColor(GdkPixbuf.Pixbuf.new_from_file_at_scale(path, SAMPLE_SIZE, SAMPLE_SIZE, false));
    } catch {
        return null;
    }
});

// A clear system palette, for files without a picture.
const TYPE_COLORS = [
    [['application/pdf'], [0.8, 0.22, 0.2]],
    [['audio/'], [0.8, 0.22, 0.38]],
    [['video/'], [0.55, 0.3, 0.8]],
    [['image/'], [0.2, 0.55, 0.8]],
    [['spreadsheet', 'excel', 'text/csv'], [0.2, 0.62, 0.36]],
    [['presentation', 'powerpoint'], [0.8, 0.5, 0.15]],
    [['zip', 'compressed', 'tar', 'archive', 'x-7z', 'x-rar'], [0.62, 0.48, 0.3]],
    [['word', 'opendocument.text', 'rtf', 'text/'], [0.18, 0.45, 0.8]],
];
const OTHER_COLOR = [0.4, 0.38, 0.8];

/** A colour for a file of `contentType` that has no picture to take one from. */
export function typeColor(contentType) {
    const type = (contentType && Gio.content_type_get_mime_type(contentType)) ?? '';
    return TYPE_COLORS.find(([parts]) => parts.some(part => type.includes(part)))?.[1] ?? OTHER_COLOR;
}
