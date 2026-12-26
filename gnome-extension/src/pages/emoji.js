// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

// Emojis & GIFs page: full offline Unicode emoji picker with persistent skin tones and recents,
// plus Discord-style masonry Giphy GIF search with Favorites and hover-only Copy Link / Favorite actions.

import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';

import {VERTICAL, iconSize, onUiScale, px} from '../compat.js';
import {
    EMOJI_CATEGORIES,
    SKIN_TONES,
    applySkinTone,
    filterEmojis,
    recordRecent,
    skinToneSample,
} from '../emojiData.js';
import {
    buildGiphyUrl,
    isFavoriteGif,
    layoutMasonry,
    parseFavoriteGifs,
    parseGiphyResponse,
    serializeFavoriteGifs,
    toggleFavoriteGif,
} from '../giphyRules.js';
import {Picture, icon, iconButton, label, pressable} from '../widgets.js';
import {Page} from './page.js';

const GIF_SEARCH_DEBOUNCE_MS = 350;
const TOAST_MS = 1600;
const MAX_CACHE_FILES = 140;
const LARGE_THRESHOLD_HEIGHT = 180;

/** Sanitizes a Giphy id into a safe cache filename. */
function safeCacheName(id) {
    return String(id).replace(/[^a-zA-Z0-9_-]/g, '_');
}

export const EmojiPage = GObject.registerClass(
class EmojiPage extends Page {
    _init(daemon, settings, size) {
        super._init(daemon, {
            style_class: 'isle-page isle-emoji-page',
            // BinLayout lets the skin-tone dropdown float cleanly over the page with zero layout shift.
            layout_manager: new Clutter.BinLayout(),
            ...size,
        });
        this.name = 'emoji';
        this._settings = settings;
        this._mode = 'emojis';
        this._category = 'smileys';
        this._skinTone = settings.get_string('emoji-skin-tone') || '';
        this._recent = settings.get_strv('recent-emojis') || [];
        this._extraHeight = settings.get_int('emoji-extra-height');
        this._large = false;
        this._clearingSearch = false;
        this._emojiDirty = true;

        this._session = new Soup.Session({timeout: 15});
        this._gifFetchCancel = null;
        this._previewCancels = new Set();
        this._copyCancel = null;
        this._gifItems = [];
        this._gifQuery = '';

        this._cacheDir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'isle', 'giphy']);
        this._favDir = GLib.build_filenamev([GLib.get_user_data_dir(), 'isle']);
        this._favPath = GLib.build_filenamev([this._favDir, 'favorite-gifs.json']);
        this._favorites = this._loadFavorites();

        // Main vertical column
        this._content = new St.BoxLayout({
            style_class: 'isle-emoji-content',
            ...VERTICAL,
            x_expand: true,
            y_expand: true,
        });
        onUiScale(this._content, scale => (this._content.layout_manager.spacing = Math.round(7 * scale)));

        this._content.add_child(this._buildBar());
        this._content.add_child(this._buildCategoryBar());
        this._divider = new St.Widget({style_class: 'isle-emoji-divider', x_expand: true});
        this._content.add_child(this._divider);

        this._body = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });
        this._emojiPane = this._buildEmojiPane();
        this._gifPane = this._buildGifPane();
        this._gifPane.hide();
        this._body.add_child(this._emojiPane);
        this._body.add_child(this._gifPane);

        // Floating toast inside body so feedback never shifts the top bar.
        this._toast = label('', 'isle-emoji-toast', {
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
            x_expand: true,
            y_expand: true,
            reactive: false,
        });
        this._toast.opacity = 0;
        this._toast.hide();
        this._body.add_child(this._toast);
        this._content.add_child(this._body);

        this.add_child(this._content);
        // Floating skin-tone dropdown anchored beneath the 👋 ▾ button (no layout shift).
        this.add_child(this._buildTonePopover());

        this._syncCategoryButtons();
        this._syncToneButtons();
        this._syncModeUi();

        this._settings.connectObject(
            'changed::giphy-api-key', () => {
                if (this._mode === 'gifs' && this.active)
                    this._refreshGifView();
            },
            'changed::emoji-extra-height', () => {
                const next = this._settings.get_int('emoji-extra-height');
                if (next !== this._extraHeight) {
                    this._extraHeight = next;
                    this.emit('extra-height-changed');
                }
            },
            'changed::emoji-skin-tone', () => {
                const next = this._settings.get_string('emoji-skin-tone') || '';
                if (next !== this._skinTone) {
                    this._skinTone = next;
                    this._toneSample.text = skinToneSample(next);
                    this._syncToneButtons();
                    this._emojiDirty = true;
                    if (this._mode === 'emojis' && this.active)
                        this._renderEmojis();
                }
            },
            'changed::recent-emojis', () => {
                this._recent = this._settings.get_strv('recent-emojis') || [];
                this._emojiDirty = true;
                if (this._mode === 'emojis' && this.active)
                    this._renderEmojis();
            },
            this
        );

        this.connect('destroy', () => this._cleanup());
    }

    get extraHeight() {
        return this._extraHeight;
    }

    onPageHeight(height) {
        const isLarge = height - this.extraHeight >= LARGE_THRESHOLD_HEIGHT;
        if (isLarge !== this._large) {
            this._large = isLarge;
            this._emojiDirty = true;
            if (this.active) {
                if (this._mode === 'emojis')
                    this._renderEmojis();
                else
                    this._refreshGifView();
            }
        }
    }

    onActivate() {
        if (this._mode === 'emojis') {
            if (this._emojiDirty)
                this._renderEmojis();
        } else {
            this._refreshGifView();
        }
    }

    onDeactivate() {
        this.emit('request-keyboard', false);
        if (this._search?.clutter_text?.has_key_focus())
            global.stage.set_key_focus(null);
        this._tonePopover.hide();
        this._resetSearchAndGifs();
    }

    _cleanup() {
        this._settings.disconnectObject(this);
        this._cancelGifFetch();
        this._cancelPreviews();
        if (this._copyCancel) {
            this._copyCancel.cancel();
            this._copyCancel = null;
        }
        this._session?.abort();
        this._session = null;
    }

    // --- Header bar ---

    _buildBar() {
        const bar = new St.BoxLayout({style_class: 'isle-emoji-bar', x_expand: true});

        this._search = new St.Entry({
            style_class: 'isle-entry isle-emoji-search',
            hint_text: 'Search emojis…',
            can_focus: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._search.set_primary_icon(new St.Icon({
            gicon: icon('isle-search'),
            icon_size: iconSize(13),
            style_class: 'isle-emoji-search-icon',
        }));
        this._clearIcon = new St.Icon({
            gicon: icon('isle-close-symbolic'),
            icon_size: iconSize(12),
            style_class: 'isle-emoji-clear-icon',
        });
        this._search.connect('secondary-icon-clicked', () => this._clearSearch());

        const clutterText = this._search.clutter_text;
        clutterText.connect('key-focus-in', () => {
            this._tonePopover.hide();
            if (this.active)
                this.emit('request-keyboard', true);
        });
        clutterText.connect('key-focus-out', () => {
            if (!this.active)
                this.emit('request-keyboard', false);
        });
        clutterText.connect('text-changed', () => this._onSearchChanged());
        clutterText.connect('activate', () => {
            if (this._mode === 'gifs') {
                this.cancel('gif-search');
                this._searchGifs(this._search.text.trim());
            }
        });
        this._search.connect('captured-event', (_entry, event) => {
            if (event.type() !== Clutter.EventType.KEY_PRESS)
                return Clutter.EVENT_PROPAGATE;
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                if (this._tonePopover.visible) {
                    this._tonePopover.hide();
                    return Clutter.EVENT_STOP;
                }
                if (this._search.text)
                    this._clearSearch();
                else
                    this.emit('request-keyboard', false);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        bar.add_child(this._search);

        // Skin tone selector button (👋 ▾).
        const toneBox = new St.BoxLayout({style_class: 'isle-emoji-tone-box'});
        this._toneSample = label(skinToneSample(this._skinTone), 'isle-emoji-tone-glyph');
        const caret = new St.Icon({
            gicon: icon('pan-down-symbolic'),
            icon_size: iconSize(11),
            style_class: 'isle-emoji-tone-caret',
            y_align: Clutter.ActorAlign.CENTER,
        });
        toneBox.add_child(this._toneSample);
        toneBox.add_child(caret);
        this._toneButton = pressable(new St.Button({
            style_class: 'isle-emoji-tone-btn',
            child: toneBox,
            accessible_name: 'Select emoji skin tone',
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._toneButton.connect('clicked', () => {
            this._tonePopover.visible = !this._tonePopover.visible;
        });
        bar.add_child(this._toneButton);

        // GIF mode toggle button, styled after Calendar's world clock toggle with custom thin-stroke GIF icon.
        this._gifToggle = iconButton('isle-gif', 'isle-button-flat isle-cal-world-toggle isle-emoji-gif-toggle',
            () => this._setMode(this._mode === 'gifs' ? 'emojis' : 'gifs'),
            {size: 16, accessibleName: 'Toggle GIF search'});
        this._gifToggle.y_align = Clutter.ActorAlign.CENTER;
        this._gifToggle.child.opacity = 165;
        bar.add_child(this._gifToggle);

        return bar;
    }

    /** Floating skin-tone dropdown anchored beneath the 👋 ▾ button so opening it never shifts page content. */
    _buildTonePopover() {
        this._tonePopover = new St.BoxLayout({
            style_class: 'isle-emoji-tone-popover',
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.START,
            x_expand: true,
            y_expand: true,
            visible: false,
        });
        this._toneButtons = new Map();
        for (const tone of SKIN_TONES) {
            const btn = pressable(new St.Button({
                style_class: 'isle-emoji-tone-option',
                child: label(tone.sample, 'isle-emoji-tone-glyph', {
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                }),
                accessible_name: `${tone.label} skin tone`,
                can_focus: true,
            }));
            btn.connect('clicked', () => this._selectSkinTone(tone.id));
            this._toneButtons.set(tone.id, btn);
            this._tonePopover.add_child(btn);
        }
        return this._tonePopover;
    }

    _selectSkinTone(toneId) {
        this._skinTone = toneId;
        this._settings.set_string('emoji-skin-tone', toneId);
        this._toneSample.text = skinToneSample(toneId);
        this._syncToneButtons();
        this._tonePopover.hide();
        this._renderEmojis();
    }

    _syncToneButtons() {
        for (const [id, btn] of this._toneButtons) {
            if (id === this._skinTone)
                btn.add_style_class_name('isle-emoji-tone-option-active');
            else
                btn.remove_style_class_name('isle-emoji-tone-option-active');
        }
    }

    _buildCategoryBar() {
        this._catBar = new St.BoxLayout({style_class: 'isle-emoji-cats'});
        this._catButtons = new Map();
        for (const cat of EMOJI_CATEGORIES) {
            const inner = new St.BoxLayout({style_class: 'isle-emoji-cat-inner'});
            inner.add_child(new St.Icon({
                gicon: icon(cat.icon),
                icon_size: iconSize(13),
                style_class: 'isle-emoji-cat-icon',
                y_align: Clutter.ActorAlign.CENTER,
            }));
            inner.add_child(label(cat.label, 'isle-emoji-cat-label'));
            const btn = pressable(new St.Button({
                style_class: 'isle-emoji-cat',
                child: inner,
                accessible_name: cat.title,
                can_focus: true,
            }));
            btn.connect('clicked', () => {
                this._tonePopover.hide();
                if (this._search.text) {
                    this._clearingSearch = true;
                    this._search.text = '';
                    this._search.set_secondary_icon(null);
                    this._clearingSearch = false;
                }
                this._category = cat.id;
                this._syncCategoryButtons();
                this._renderEmojis();
            });
            this._catButtons.set(cat.id, btn);
            this._catBar.add_child(btn);
        }
        this._catScroll = new St.ScrollView({
            style_class: 'isle-emoji-cat-scroll',
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            x_expand: true,
        });
        this._catScroll.set_child(this._catBar);
        return this._catScroll;
    }

    _syncModeUi() {
        const isGifs = this._mode === 'gifs';
        this._emojiPane.visible = !isGifs;
        this._gifPane.visible = isGifs;
        this._catScroll.visible = !isGifs;
        this._divider.visible = !isGifs;
        this._toneButton.visible = !isGifs;
        if (isGifs)
            this._tonePopover.hide();
        this._search.hint_text = isGifs ? 'Search Giphy…' : 'Search emojis…';
        if (isGifs) {
            this._gifToggle.add_style_pseudo_class('checked');
            this._gifToggle.child.opacity = 255;
        } else {
            this._gifToggle.remove_style_pseudo_class('checked');
            this._gifToggle.child.opacity = 165;
        }
    }

    _setMode(mode) {
        if (mode === this._mode)
            return;
        this._mode = mode;
        this._tonePopover.hide();
        this._resetSearchAndGifs();
        this._syncModeUi();
        if (mode === 'emojis')
            this._renderEmojis();
        else
            this._refreshGifView();
    }

    _resetSearchAndGifs() {
        this.cancel('gif-search');
        this._cancelGifFetch();
        this._cancelPreviews();
        this._clearingSearch = true;
        this._search.text = '';
        this._search.set_secondary_icon(null);
        this._clearingSearch = false;
        this._gifItems = [];
        this._gifQuery = '';
        this._emojiDirty = true;
    }

    _clearSearch() {
        this._clearingSearch = true;
        this._search.text = '';
        this._search.set_secondary_icon(null);
        this._clearingSearch = false;
        if (this._mode === 'emojis') {
            this._renderEmojis();
        } else {
            this.cancel('gif-search');
            this._cancelGifFetch();
            this._gifItems = [];
            this._gifQuery = '';
            this._refreshGifView();
        }
    }

    _onSearchChanged() {
        if (this._clearingSearch)
            return;
        const query = this._search.text.trim();
        this._search.set_secondary_icon(query ? this._clearIcon : null);
        if (this._mode === 'emojis') {
            this._renderEmojis();
        } else {
            this.cancel('gif-search');
            if (!query) {
                this._cancelGifFetch();
                this._gifItems = [];
                this._gifQuery = '';
                this._refreshGifView();
                return;
            }
            this.later('gif-search', GIF_SEARCH_DEBOUNCE_MS, () => this._searchGifs(query));
        }
    }

    _showToast(message) {
        this._toast.text = message;
        this._toast.show();
        this._toast.remove_all_transitions();
        this._toast.opacity = 255;
        this.later('toast', TOAST_MS, () => {
            this._toast.ease({
                opacity: 0,
                duration: 220,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    if (this._toast.opacity === 0)
                        this._toast.hide();
                },
            });
        });
    }

    // --- Emojis tab ---

    _buildEmojiPane() {
        this._emojiGrid = new St.BoxLayout({
            style_class: 'isle-emoji-grid',
            ...VERTICAL,
            x_expand: true,
        });
        this._emojiScroll = new St.ScrollView({
            style_class: 'isle-emoji-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.EXTERNAL,
            x_expand: true,
            y_expand: true,
        });
        this._emojiScroll.set_child(this._emojiGrid);
        return this._emojiScroll;
    }

    _syncCategoryButtons() {
        for (const [id, btn] of this._catButtons) {
            if (id === this._category)
                btn.add_style_class_name('isle-emoji-cat-active');
            else
                btn.remove_style_class_name('isle-emoji-cat-active');
        }
    }

    _appendEmojiSection(title, items, cols) {
        this._emojiGrid.add_child(label(title, 'isle-emoji-section'));
        for (let i = 0; i < items.length; i += cols) {
            const row = new St.BoxLayout({style_class: 'isle-emoji-row', x_expand: true});
            const slice = items.slice(i, i + cols);
            for (const item of slice) {
                const glyph = applySkinTone(item, this._skinTone);
                const cell = pressable(new St.Button({
                    style_class: 'isle-emoji-cell',
                    child: label(glyph, 'isle-emoji-glyph', {
                        x_align: Clutter.ActorAlign.CENTER,
                        y_align: Clutter.ActorAlign.CENTER,
                    }),
                    accessible_name: item.name,
                    can_focus: true,
                    x_expand: true,
                }));
                cell.connect('clicked', () => {
                    this._tonePopover.hide();
                    this._copyEmoji(item, glyph);
                });
                row.add_child(cell);
            }
            for (let pad = slice.length; pad < cols; pad++)
                row.add_child(new St.Widget({style_class: 'isle-emoji-cell-spacer', x_expand: true}));
            this._emojiGrid.add_child(row);
        }
    }

    _renderEmojis() {
        this._emojiDirty = false;
        this._emojiGrid.destroy_all_children();
        const query = this._search.text.trim();
        const cols = this._large ? 14 : 12;

        if (query) {
            const items = filterEmojis(query, this._category, this._recent);
            if (!items.length)
                this._emojiGrid.add_child(label(`No emojis match "${query}"`, 'isle-emoji-empty'));
            else
                this._appendEmojiSection('Search Results', items, cols);
            if (this._emojiScroll.vadjustment)
                this._emojiScroll.vadjustment.value = 0;
            return;
        }

        if (this._category === 'recent') {
            const recents = filterEmojis('', 'recent', this._recent);
            if (!recents.length)
                this._emojiGrid.add_child(label('No recent emojis yet — click any emoji to copy', 'isle-emoji-empty'));
            else
                this._appendEmojiSection('Recent', recents, cols);
            if (this._emojiScroll.vadjustment)
                this._emojiScroll.vadjustment.value = 0;
            return;
        }

        const recents = filterEmojis('', 'recent', this._recent).slice(0, cols);
        if (recents.length)
            this._appendEmojiSection('Recent', recents, cols);

        const cat = EMOJI_CATEGORIES.find(c => c.id === this._category);
        const items = filterEmojis('', this._category, this._recent);
        this._appendEmojiSection(cat?.title ?? 'Emojis', items, cols);

        if (this._emojiScroll.vadjustment)
            this._emojiScroll.vadjustment.value = 0;
    }

    _copyEmoji(item, glyph) {
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, glyph);
        const updated = recordRecent(this._recent, item.char);
        this._recent = updated;
        this._settings.set_strv('recent-emojis', updated);
        this._showToast(`Copied ${glyph}`);
    }

    // --- GIFs tab (Giphy + Favorites, Discord-style masonry) ---

    _buildGifPane() {
        const pane = new St.BoxLayout({
            style_class: 'isle-gif-pane',
            ...VERTICAL,
            x_expand: true,
            y_expand: true,
        });

        this._gifStatus = label('', 'isle-emoji-empty', {
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
        });
        this._gifStatus.hide();
        pane.add_child(this._gifStatus);

        this._gifGrid = new St.BoxLayout({
            style_class: 'isle-gif-grid',
            ...VERTICAL,
            x_expand: true,
        });
        this._gifScroll = new St.ScrollView({
            style_class: 'isle-emoji-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.EXTERNAL,
            x_expand: true,
            y_expand: true,
        });
        this._gifScroll.set_child(this._gifGrid);
        pane.add_child(this._gifScroll);

        return pane;
    }

    _setGifStatus(text) {
        if (text) {
            this._gifStatus.text = text;
            this._gifStatus.show();
            this._gifScroll.hide();
        } else {
            this._gifStatus.hide();
            this._gifScroll.show();
        }
    }

    _cancelGifFetch() {
        if (this._gifFetchCancel) {
            this._gifFetchCancel.cancel();
            this._gifFetchCancel = null;
        }
    }

    _cancelPreviews() {
        for (const cancel of this._previewCancels)
            cancel.cancel();
        this._previewCancels.clear();
    }

    /** Shows Favorites (no hint footer) when search is empty and favorites exist, else empty prompt or results. */
    _refreshGifView() {
        const apiKey = this._settings.get_string('giphy-api-key').trim();
        const query = this._search.text.trim();
        if (!query) {
            if (this._favorites.length) {
                this._setGifStatus(null);
                this._renderGifs(this._favorites, {sectionTitle: 'Favorites', centeredTitle: true});
            } else if (!apiKey) {
                this._setGifStatus('Add a Giphy API key in Isle Settings → Pages → Emoji & GIFs');
            } else {
                this._setGifStatus('Start typing to search GIFs');
            }
            return;
        }
        if (this._gifQuery === query && this._gifItems.length) {
            this._setGifStatus(null);
            this._renderGifs(this._gifItems, {footer: 'Powered by GIPHY'});
        } else {
            this._searchGifs(query);
        }
    }

    async _searchGifs(query) {
        const trimmed = String(query ?? '').trim();
        if (!trimmed) {
            this._refreshGifView();
            return;
        }
        const apiKey = this._settings.get_string('giphy-api-key').trim();
        if (!apiKey) {
            this._setGifStatus('Add a Giphy API key in Isle Settings → Pages → Emoji & GIFs');
            return;
        }
        const url = buildGiphyUrl(apiKey, trimmed);
        if (!url)
            return;

        this._cancelGifFetch();
        this._cancelPreviews();
        const cancellable = new Gio.Cancellable();
        this._gifFetchCancel = cancellable;
        this._setGifStatus('Searching Giphy…');

        try {
            const bytes = await this._httpGetBytes(url, cancellable);
            if (cancellable.is_cancelled() || this._destroyed || this._mode !== 'gifs')
                return;
            const json = JSON.parse(new TextDecoder().decode(bytes.get_data()));
            const items = parseGiphyResponse(json);
            this._gifQuery = trimmed;
            this._gifItems = items;
            if (!items.length) {
                this._setGifStatus(`No GIFs found for "${trimmed}"`);
                return;
            }
            this._setGifStatus(null);
            this._renderGifs(items, {footer: 'Powered by GIPHY'});
        } catch (err) {
            if (cancellable.is_cancelled() || this._destroyed)
                return;
            const msg = err?.message ?? 'Could not reach Giphy';
            this._setGifStatus(msg.includes('401') || msg.includes('403')
                ? 'Invalid Giphy API key — check Isle Settings → Pages → Emoji & GIFs'
                : `Could not load GIFs (${msg})`);
        }
    }

    _renderGifs(items, {sectionTitle = null, centeredTitle = false, footer = null} = {}) {
        this._cancelPreviews();
        this._gifGrid.destroy_all_children();
        if (sectionTitle) {
            this._gifGrid.add_child(label(sectionTitle,
                centeredTitle ? 'isle-emoji-section isle-gif-favorites-title' : 'isle-emoji-section',
                centeredTitle ? {x_align: Clutter.ActorAlign.CENTER, x_expand: true} : {}));
        }

        const cols = this._large ? 4 : 3;
        const approxColWidth = this._large ? 162 : 178;
        const columns = layoutMasonry(items, cols, approxColWidth, {gap: 8, minHeight: 74, maxHeight: 190});
        const masonry = new St.BoxLayout({style_class: 'isle-gif-masonry', x_expand: true});
        for (const colItems of columns) {
            const col = new St.BoxLayout({
                style_class: 'isle-gif-col',
                ...VERTICAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.START,
            });
            for (const entry of colItems)
                col.add_child(this._buildGifCard(entry.item, entry.height));
            masonry.add_child(col);
        }
        this._gifGrid.add_child(masonry);

        if (footer)
            this._gifGrid.add_child(label(footer, 'isle-gif-credit'));
        if (this._gifScroll.vadjustment)
            this._gifScroll.vadjustment.value = 0;
    }

    _buildGifCard(item, cardHeight) {
        const card = new St.Widget({
            style_class: 'isle-gif-card',
            layout_manager: new Clutter.BinLayout(),
            reactive: true,
            track_hover: true,
            x_expand: true,
            height: px(cardHeight),
        });

        const frame = new St.Widget({
            style_class: 'isle-gif-thumb',
            x_expand: true,
            y_expand: true,
        });
        card.add_child(frame);

        // Clicking anywhere on the GIF card copies the GIF itself.
        const hitArea = new St.Button({
            style_class: 'isle-gif-hit',
            accessible_name: `Copy GIF: ${item.title}`,
            can_focus: true,
            x_expand: true,
            y_expand: true,
        });
        hitArea.connect('clicked', () => this._copyGifBytes(item));
        card.add_child(hitArea);

        // Always allocated (opacity-only toggle) so hovering NEVER triggers a layout/size jump.
        const actions = new St.BoxLayout({
            style_class: 'isle-gif-hover-actions',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.START,
            opacity: 0,
        });

        const isFav = isFavoriteGif(this._favorites, item.id);
        const favIcon = new St.Icon({
            gicon: icon(isFav ? 'isle-star-fill' : 'isle-star'),
            icon_size: iconSize(12),
        });
        const favBtn = pressable(new St.Button({
            style_class: isFav ? 'isle-gif-icon-btn isle-gif-fav isle-gif-fav-active' : 'isle-gif-icon-btn isle-gif-fav',
            child: favIcon,
            accessible_name: 'Favorite GIF',
            can_focus: true,
            reactive: false,
        }));
        favBtn.connect('clicked', () => {
            this._favorites = toggleFavoriteGif(this._favorites, item);
            this._saveFavorites();
            const nowFav = isFavoriteGif(this._favorites, item.id);
            favIcon.gicon = icon(nowFav ? 'isle-star-fill' : 'isle-star');
            if (nowFav)
                favBtn.add_style_class_name('isle-gif-fav-active');
            else
                favBtn.remove_style_class_name('isle-gif-fav-active');
            this._showToast(nowFav ? 'Saved to Favorites' : 'Removed from Favorites');
            if (!this._search.text.trim())
                this._refreshGifView();
        });

        const copyLinkBtn = pressable(new St.Button({
            style_class: 'isle-gif-icon-btn',
            child: new St.Icon({gicon: icon('isle-gif-link'), icon_size: iconSize(12)}),
            accessible_name: `Copy GIF link: ${item.title}`,
            can_focus: true,
            reactive: false,
        }));
        copyLinkBtn.connect('clicked', () => {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, item.shareUrl);
            this._showToast('Copied link!');
        });

        actions.add_child(favBtn);
        actions.add_child(copyLinkBtn);
        card.add_child(actions);

        card.connect('notify::hover', () => {
            const hovered = card.hover;
            favBtn.reactive = hovered;
            copyLinkBtn.reactive = hovered;
            actions.remove_all_transitions();
            actions.ease({
                opacity: hovered ? 255 : 0,
                duration: 120,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        });

        this._loadPreviewInto(frame, item);
        return card;
    }

    _loadFavorites() {
        try {
            const file = Gio.File.new_for_path(this._favPath);
            if (!file.query_exists(null))
                return [];
            const [ok, bytes] = file.load_contents(null);
            if (!ok)
                return [];
            return parseFavoriteGifs(new TextDecoder().decode(bytes));
        } catch {
            return [];
        }
    }

    _saveFavorites() {
        try {
            GLib.mkdir_with_parents(this._favDir, 0o755);
            const file = Gio.File.new_for_path(this._favPath);
            const data = new TextEncoder().encode(serializeFavoriteGifs(this._favorites));
            file.replace_contents(data, null, false, Gio.FileCreateFlags.NONE, null);
        } catch (err) {
            console.warn(`Isle: could not save favorite GIFs: ${err.message}`);
        }
    }

    async _loadPreviewInto(frame, item) {
        const cachePath = GLib.build_filenamev([this._cacheDir, `${safeCacheName(item.id)}.png`]);
        const cached = Gio.File.new_for_path(cachePath);
        if (cached.query_exists(null)) {
            this._attachPicture(frame, cachePath);
            return;
        }
        const cancellable = new Gio.Cancellable();
        this._previewCancels.add(cancellable);
        try {
            const bytes = await this._httpGetBytes(item.previewUrl, cancellable);
            if (cancellable.is_cancelled() || this._destroyed || !frame.get_parent())
                return;
            GLib.mkdir_with_parents(this._cacheDir, 0o755);
            const loader = new GdkPixbuf.PixbufLoader();
            loader.write_bytes(bytes);
            loader.close();
            const pixbuf = loader.get_pixbuf();
            if (!pixbuf)
                return;
            pixbuf.savev(cachePath, 'png', [], []);
            this._pruneCache();
            if (!cancellable.is_cancelled() && !this._destroyed && frame.get_parent())
                this._attachPicture(frame, cachePath);
        } catch {
            // Leave neutral placeholder card on network/decode error.
        } finally {
            this._previewCancels.delete(cancellable);
        }
    }

    _attachPicture(frame, pngPath) {
        const picture = new Picture(frame);
        if (picture.load(pngPath)) {
            picture.size = 'cover';
            frame.add_child(picture);
        } else {
            picture.destroy();
        }
    }

    async _copyGifBytes(item) {
        if (this._copyCancel)
            this._copyCancel.cancel();
        const cancellable = new Gio.Cancellable();
        this._copyCancel = cancellable;
        this._showToast('Copying GIF…');
        try {
            const bytes = await this._httpGetBytes(item.gifUrl, cancellable);
            if (cancellable.is_cancelled() || this._destroyed)
                return;
            St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'image/gif', bytes);
            this._showToast('Copied GIF!');
        } catch {
            if (!cancellable.is_cancelled() && !this._destroyed) {
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, item.shareUrl);
                this._showToast('Copied link');
            }
        } finally {
            if (this._copyCancel === cancellable)
                this._copyCancel = null;
        }
    }

    _httpGetBytes(url, cancellable) {
        return new Promise((resolve, reject) => {
            if (!this._session) {
                reject(new Error('Session closed'));
                return;
            }
            const message = Soup.Message.new('GET', url);
            if (!message) {
                reject(new Error('Invalid URL'));
                return;
            }
            this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (session, result) => {
                try {
                    const bytes = session.send_and_read_finish(result);
                    const status = message.get_status();
                    if (status < 200 || status >= 300) {
                        reject(new Error(`HTTP ${status}`));
                        return;
                    }
                    resolve(bytes);
                } catch (err) {
                    reject(err);
                }
            });
        });
    }

    _pruneCache() {
        try {
            const dir = Gio.File.new_for_path(this._cacheDir);
            const enumerator = dir.enumerate_children('standard::name,time::modified',
                Gio.FileQueryInfoFlags.NONE, null);
            const files = [];
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                files.push({
                    name: info.get_name(),
                    mtime: info.get_attribute_uint64('time::modified'),
                });
            }
            enumerator.close(null);
            if (files.length <= MAX_CACHE_FILES)
                return;
            files.sort((a, b) => a.mtime - b.mtime);
            for (const old of files.slice(0, files.length - MAX_CACHE_FILES)) {
                try {
                    dir.get_child(old.name).delete(null);
                } catch {
                    // Best-effort cache cleanup.
                }
            }
        } catch {
            // Ignore cache pruning errors.
        }
    }
});
