// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

// Emojis & GIFs page: offline emoji browser/search and Giphy GIF search with Copy GIF and Copy Link.

import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Soup from 'gi://Soup?version=3.0';
import St from 'gi://St';

import {Choices} from '../choices.js';
import {VERTICAL, iconSize} from '../compat.js';
import {EMOJI_CATEGORIES, filterEmojis, recordRecent} from '../emojiData.js';
import {buildGiphyUrl, parseGiphyResponse} from '../giphyRules.js';
import {Picture, icon, iconButton, label, pressable} from '../widgets.js';
import {Page} from './page.js';

const MODES = [
    {id: 'emojis', label: 'Emojis'},
    {id: 'gifs', label: 'GIFs'},
];

const GIF_SEARCH_DEBOUNCE_MS = 350;
const TOAST_MS = 1600;
const MAX_CACHE_FILES = 120;
const LARGE_THRESHOLD_HEIGHT = 180;

/** Stops vertical scroll events from bubbling to ExpandedView's page-flipper while keeping horizontal swipes. */
function isolateVerticalScroll(scrollView) {
    scrollView.connect('scroll-event', (_actor, event) => {
        const dir = event.get_scroll_direction();
        if (dir === Clutter.ScrollDirection.UP || dir === Clutter.ScrollDirection.DOWN)
            return Clutter.EVENT_STOP;
        if (dir === Clutter.ScrollDirection.SMOOTH) {
            const [dx, dy] = event.get_scroll_delta();
            if (Math.abs(dy) >= Math.abs(dx))
                return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
}

/** Sanitizes a Giphy id into a safe cache filename. */
function safeCacheName(id) {
    return String(id).replace(/[^a-zA-Z0-9_-]/g, '_');
}

export const EmojiPage = GObject.registerClass(
class EmojiPage extends Page {
    _init(daemon, settings, size) {
        super._init(daemon, {
            style_class: 'isle-page isle-emoji-page',
            ...VERTICAL,
            ...size,
        });
        this.name = 'emoji';
        this._settings = settings;
        this._mode = 'emojis';
        this._category = 'smileys';
        this._recent = [];
        this._large = false;
        this._clearingSearch = false;

        this._session = new Soup.Session({timeout: 15});
        this._gifFetchCancel = null;
        this._previewCancels = new Set();
        this._copyCancel = null;
        this._lastGifKey = null;
        this._gifItems = [];
        this._cacheDir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'isle', 'giphy']);

        this.add_child(this._buildBar());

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
        this.add_child(this._body);

        this._modeChoices.choose(this._modeButtons.get('emojis'));
        this._syncCategoryButtons();
        this._renderEmojis();

        this._settings.connectObject('changed::giphy-api-key', () => {
            this._lastGifKey = null;
            if (this._mode === 'gifs' && this.active)
                this._loadGifs({force: true});
        }, this);

        this.connect('destroy', () => this._cleanup());
    }

    get extraHeight() {
        return this._large ? 60 : 90;
    }

    onPageHeight(height) {
        const isLarge = height - this.extraHeight >= LARGE_THRESHOLD_HEIGHT;
        if (isLarge !== this._large) {
            this._large = isLarge;
            this.emit('extra-height-changed');
            this._renderEmojis();
            if (this._gifItems.length)
                this._renderGifs(this._gifItems);
        }
    }

    onActivate() {
        if (this._mode === 'gifs')
            this._loadGifs();
    }

    onDeactivate() {
        this.emit('request-keyboard', false);
        this._cancelGifFetch();
        this._cancelPreviews();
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
        const bar = new St.BoxLayout({style_class: 'isle-emoji-bar'});

        const switcher = this._modeChoices = new Choices({
            style_class: 'isle-segmented',
            litClass: 'isle-segment-lit',
            rowClass: 'isle-segments',
        });
        this._modeButtons = new Map();
        for (const {id, label: text} of MODES) {
            const button = pressable(new St.Button({
                style_class: 'isle-segment',
                label: text,
                can_focus: true,
            }));
            button.connect('clicked', () => this._setMode(id));
            this._modeButtons.set(id, button);
            switcher.add(button);
        }
        bar.add_child(switcher);

        this._search = new St.Entry({
            style_class: 'isle-entry isle-emoji-search',
            hint_text: 'Search emojis…',
            can_focus: true,
            x_expand: true,
        });
        this._search.set_primary_icon(new St.Icon({
            gicon: icon('isle-search'),
            icon_size: iconSize(12),
            style_class: 'isle-shelf-field-icon',
        }));

        this._clearButton = iconButton('isle-close-symbolic', 'isle-button-round isle-button-small isle-emoji-clear',
            () => this._clearSearch(), {size: 11, accessibleName: 'Clear search'});
        this._clearButton.hide();

        const clutterText = this._search.clutter_text;
        clutterText.connect('key-focus-in', () => this.emit('request-keyboard', true));
        clutterText.connect('key-focus-out', () => this.emit('request-keyboard', false));
        clutterText.connect('text-changed', () => this._onSearchChanged());
        clutterText.connect('activate', () => {
            if (this._mode === 'gifs') {
                this.cancel('gif-search');
                this._loadGifs({force: true});
            }
        });
        this._search.connect('captured-event', (_entry, event) => {
            if (event.type() !== Clutter.EventType.KEY_PRESS)
                return Clutter.EVENT_PROPAGATE;
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                if (this._search.text)
                    this._clearSearch();
                else
                    this.emit('request-keyboard', false);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        bar.add_child(this._search);
        bar.add_child(this._clearButton);

        this._toast = label('', 'isle-emoji-toast');
        this._toast.opacity = 0;
        this._toast.hide();
        bar.add_child(this._toast);

        return bar;
    }

    _setMode(mode) {
        if (mode === this._mode)
            return;
        this._mode = mode;
        this._modeChoices.choose(this._modeButtons.get(mode));
        this._emojiPane.visible = mode === 'emojis';
        this._gifPane.visible = mode === 'gifs';
        this._search.hint_text = mode === 'emojis' ? 'Search emojis…' : 'Search Giphy…';
        this._clearingSearch = true;
        this._search.text = '';
        this._clearingSearch = false;
        this._clearButton.hide();
        this.cancel('gif-search');
        if (mode === 'emojis') {
            this._cancelGifFetch();
            this._renderEmojis();
        } else {
            this._loadGifs();
        }
    }

    _clearSearch() {
        this._clearingSearch = true;
        this._search.text = '';
        this._clearingSearch = false;
        this._clearButton.hide();
        if (this._mode === 'emojis') {
            this._renderEmojis();
        } else {
            this.cancel('gif-search');
            this._loadGifs({force: true});
        }
    }

    _onSearchChanged() {
        if (this._clearingSearch)
            return;
        const hasText = Boolean(this._search.text.trim());
        this._clearButton.visible = hasText;
        if (this._mode === 'emojis') {
            this._catBar.visible = !hasText;
            this._renderEmojis();
        } else {
            this.later('gif-search', GIF_SEARCH_DEBOUNCE_MS, () => this._loadGifs({force: true}));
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
        const pane = new St.BoxLayout({
            style_class: 'isle-emoji-pane',
            ...VERTICAL,
            x_expand: true,
            y_expand: true,
        });

        this._catBar = new St.BoxLayout({style_class: 'isle-emoji-cats', x_expand: true});
        this._catButtons = new Map();
        for (const cat of EMOJI_CATEGORIES) {
            const btn = pressable(new St.Button({
                style_class: 'isle-emoji-cat',
                label: cat.icon,
                accessible_name: cat.label,
                can_focus: true,
                x_expand: true,
            }));
            btn.connect('clicked', () => {
                this._category = cat.id;
                this._syncCategoryButtons();
                this._renderEmojis();
            });
            this._catButtons.set(cat.id, btn);
            this._catBar.add_child(btn);
        }
        pane.add_child(this._catBar);

        this._emojiGrid = new St.BoxLayout({
            style_class: 'isle-emoji-grid',
            ...VERTICAL,
            x_expand: true,
        });
        this._emojiScroll = new St.ScrollView({
            style_class: 'isle-emoji-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
        });
        this._emojiScroll.set_child(this._emojiGrid);
        isolateVerticalScroll(this._emojiScroll);
        pane.add_child(this._emojiScroll);

        return pane;
    }

    _syncCategoryButtons() {
        const recentBtn = this._catButtons.get('recent');
        if (recentBtn)
            recentBtn.visible = this._recent.length > 0;
        if (this._category === 'recent' && this._recent.length === 0)
            this._category = 'smileys';
        for (const [id, btn] of this._catButtons) {
            if (id === this._category)
                btn.add_style_class_name('isle-emoji-cat-active');
            else
                btn.remove_style_class_name('isle-emoji-cat-active');
        }
    }

    _renderEmojis() {
        this._emojiGrid.destroy_all_children();
        const query = this._search.text.trim();
        this._catBar.visible = !query;
        const items = filterEmojis(query, this._category, this._recent);
        if (!items.length) {
            const msg = query ? `No emojis match "${query}"` : 'No recent emojis yet';
            this._emojiGrid.add_child(label(msg, 'isle-emoji-empty'));
            return;
        }
        const cols = this._large ? 13 : 11;
        for (let i = 0; i < items.length; i += cols) {
            const row = new St.BoxLayout({style_class: 'isle-emoji-row', x_expand: true});
            const slice = items.slice(i, i + cols);
            for (const item of slice) {
                const cell = pressable(new St.Button({
                    style_class: 'isle-emoji-cell',
                    label: item.char,
                    accessible_name: item.name,
                    can_focus: true,
                    x_expand: true,
                }));
                cell.connect('clicked', () => this._copyEmoji(item));
                row.add_child(cell);
            }
            // Pad last row so buttons keep uniform width.
            for (let pad = slice.length; pad < cols; pad++)
                row.add_child(new St.Widget({style_class: 'isle-emoji-cell-spacer', x_expand: true}));
            this._emojiGrid.add_child(row);
        }
        this._emojiScroll.vadjustment?.set_value(0);
    }

    _copyEmoji(item) {
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, item.char);
        this._recent = recordRecent(this._recent, item.char);
        this._syncCategoryButtons();
        this._showToast(`Copied ${item.char}`);
    }

    // --- GIFs tab (Giphy) ---

    _buildGifPane() {
        const pane = new St.BoxLayout({
            style_class: 'isle-gif-pane',
            ...VERTICAL,
            x_expand: true,
            y_expand: true,
        });

        this._gifStatus = label('', 'isle-emoji-empty');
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
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
        });
        this._gifScroll.set_child(this._gifGrid);
        isolateVerticalScroll(this._gifScroll);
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

    async _loadGifs({force = false} = {}) {
        const apiKey = this._settings.get_string('giphy-api-key').trim();
        const query = this._search.text.trim();
        if (!apiKey) {
            this._cancelGifFetch();
            this._cancelPreviews();
            this._gifItems = [];
            this._lastGifKey = null;
            this._setGifStatus('Add a Giphy API key in Isle Settings → Pages → Emoji & GIFs');
            return;
        }
        const cacheKey = `${apiKey}:${query}`;
        if (!force && cacheKey === this._lastGifKey && this._gifItems.length) {
            this._setGifStatus(null);
            return;
        }

        const url = buildGiphyUrl(apiKey, query);
        if (!url)
            return;

        this._cancelGifFetch();
        this._cancelPreviews();
        const cancellable = new Gio.Cancellable();
        this._gifFetchCancel = cancellable;
        this._setGifStatus(query ? 'Searching Giphy…' : 'Loading trending GIFs…');

        try {
            const bytes = await this._httpGetBytes(url, cancellable);
            if (cancellable.is_cancelled() || this._destroyed)
                return;
            const json = JSON.parse(new TextDecoder().decode(bytes.get_data()));
            const items = parseGiphyResponse(json);
            this._lastGifKey = cacheKey;
            this._gifItems = items;
            if (!items.length) {
                this._setGifStatus(query ? `No GIFs found for "${query}"` : 'No trending GIFs available');
                return;
            }
            this._setGifStatus(null);
            this._renderGifs(items);
        } catch (err) {
            if (cancellable.is_cancelled() || this._destroyed)
                return;
            const msg = err?.message ?? 'Could not reach Giphy';
            this._setGifStatus(msg.includes('401') || msg.includes('403')
                ? 'Invalid Giphy API key — check Isle Settings → Pages → Emoji & GIFs'
                : `Could not load GIFs (${msg})`);
        }
    }

    _renderGifs(items) {
        this._cancelPreviews();
        this._gifGrid.destroy_all_children();
        const cols = this._large ? 4 : 3;
        for (let i = 0; i < items.length; i += cols) {
            const row = new St.BoxLayout({style_class: 'isle-gif-row', x_expand: true});
            const slice = items.slice(i, i + cols);
            for (const item of slice)
                row.add_child(this._buildGifCard(item));
            for (let pad = slice.length; pad < cols; pad++)
                row.add_child(new St.Widget({style_class: 'isle-gif-card-spacer', x_expand: true}));
            this._gifGrid.add_child(row);
        }
        const credit = label('Powered by GIPHY', 'isle-gif-credit');
        this._gifGrid.add_child(credit);
        this._gifScroll.vadjustment?.set_value(0);
    }

    _buildGifCard(item) {
        const card = new St.Widget({
            style_class: 'isle-gif-card',
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
        });

        const frame = new St.Widget({
            style_class: 'isle-gif-thumb',
            x_expand: true,
            y_expand: true,
        });
        card.add_child(frame);

        // Clicking the card preview copies the GIF directly.
        const hitArea = new St.Button({
            style_class: 'isle-gif-hit',
            accessible_name: `Copy GIF: ${item.title}`,
            can_focus: true,
            x_expand: true,
            y_expand: true,
        });
        hitArea.connect('clicked', () => this._copyGifBytes(item));
        card.add_child(hitArea);

        // Bottom overlay bar with explicit Copy GIF and Link actions.
        const actions = new St.BoxLayout({
            style_class: 'isle-gif-actions',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.END,
        });
        const copyGifBtn = pressable(new St.Button({
            style_class: 'isle-gif-action',
            label: 'GIF',
            accessible_name: `Copy GIF image: ${item.title}`,
            can_focus: true,
            x_expand: true,
        }));
        copyGifBtn.connect('clicked', () => this._copyGifBytes(item));

        const copyLinkBtn = pressable(new St.Button({
            style_class: 'isle-gif-action isle-gif-action-link',
            child: new St.Icon({gicon: icon('isle-link'), icon_size: iconSize(12)}),
            accessible_name: `Copy GIF link: ${item.title}`,
            can_focus: true,
        }));
        copyLinkBtn.connect('clicked', () => {
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, item.shareUrl);
            this._showToast('Copied link!');
        });

        actions.add_child(copyGifBtn);
        actions.add_child(copyLinkBtn);
        card.add_child(actions);

        this._loadPreviewInto(frame, item);
        return card;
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
                // Fallback to copying link if GIF download fails.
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
