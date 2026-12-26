// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {vividColorOfFile} from '../colors.js';
import {VERTICAL, iconSize} from '../compat.js';
import * as Format from '../format.js';
import {
    computeExtraHeight,
    formatBatteryChip,
    parseNotificationId,
    hasActivePhoneMedia,
    isPhoneSftpUri,
    pickActiveDevice,
    phonePositionUs,
    phoneColumnSplit,
    pickActivePhonePlayer,
    replyKindForNotification,
} from '../gsconnectRules.js';
import {notificationIcon, plainBody} from '../notifications.js';
import {icon, iconButton, label, pillButton, pressable, setEnabled} from '../widgets.js';
import {notificationBadge} from './notifications.js';
import {Page} from './page.js';

const TOAST_MS = 1600;
const REFRESH_AGO_S = 60;

/** Windows Phone Link-style GSConnect dashboard: device status, quick actions, clipboard, share and phone notifications. */
export const GSConnectPage = GObject.registerClass(
class GSConnectPage extends Page {
    _init(daemon, center, gsconnect, settings, size) {
        super._init(daemon, {
            style_class: 'isle-page isle-phone-page',
            layout_manager: new Clutter.BoxLayout({orientation: Clutter.Orientation.VERTICAL}),
            ...size,
        });
        this.name = 'gsconnect';
        this._center = center;
        this._gsconnect = gsconnect;
        this._settings = settings;
        this._selectedDeviceId = '';
        this._selectedPlayerBus = '';
        this._openReplyId = null;
        this._activeEntry = null;
        this._toastTimer = 0;
        this._agoTimer = 0;
        this._progressTimer = 0;
        this._destroyed = false;

        this._extraHeight = this._calcExtraHeight();

        // Fallback container (GSConnect missing / no paired device)
        this._fallback = new St.BoxLayout({
            ...VERTICAL,
            style_class: 'isle-phone-fallback',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._fallbackIcon = new St.Icon({
            gicon: icon('isle-smartphone'),
            icon_size: iconSize(32),
            style_class: 'isle-phone-fallback-icon',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._fallbackTitle = label('', 'isle-phone-fallback-title', {x_align: Clutter.ActorAlign.CENTER});
        this._fallbackSub = label('', 'isle-phone-fallback-sub', {x_align: Clutter.ActorAlign.CENTER});
        this._fallbackSub.clutter_text.line_wrap = true;
        this._fallback.add_child(this._fallbackIcon);
        this._fallback.add_child(this._fallbackTitle);
        this._fallback.add_child(this._fallbackSub);
        this.add_child(this._fallback);

        // Top command bar, then a two-column workspace.
        this._grid = new St.BoxLayout({
            ...VERTICAL,
            style_class: 'isle-phone-grid',
            x_expand: true,
            y_expand: true,
        });
        this._workspace = new St.BoxLayout({
            style_class: 'isle-phone-workspace',
            x_expand: true,
            y_expand: true,
        });
        this._left = new St.BoxLayout({
            ...VERTICAL,
            style_class: 'isle-phone-left',
            y_expand: true,
        });
        this._workspace.add_child(this._left);
        this._workspace.connect('notify::allocation', () => this._syncColumnSplit());

        this._buildDeviceCard();
        this._buildMediaCard();
        this._buildClipboardCard();
        this._buildShareCard();
        this._buildNotificationsPanel();
        this.add_child(this._grid);

        this._gsconnect.connectObject('changed', () => this._refresh(), 'position', () => this._syncProgress(), this);
        this._center.connectObject(
            'changed', () => this._refreshNotifications(),
            'updated', () => this._refreshNotifications(),
            this
        );
        this._settings.connectObject(
            'changed::gsconnect-show-clipboard', () => this._onModulesChanged(),
            'changed::gsconnect-show-share', () => this._onModulesChanged(),
            'changed::gsconnect-show-notifications', () => this._onModulesChanged(),
            'changed::gsconnect-show-media', () => this._onModulesChanged(),
            'changed::gsconnect-extra-height', () => this._syncExtraHeight(),
            'changed::gsconnect-left-split', () => this._syncColumnSplit(),
            this
        );

        this.connect('destroy', () => this._onDestroy());
        this._refresh();
    }

    get extraHeight() {
        return this._extraHeight;
    }

    _calcExtraHeight() {
        return computeExtraHeight({
            userExtraHeight: this._settings.get_int('gsconnect-extra-height'),
            showClipboard: this._settings.get_boolean('gsconnect-show-clipboard'),
            showShare: this._settings.get_boolean('gsconnect-show-share'),
            showNotifications: this._settings.get_boolean('gsconnect-show-notifications'),
        });
    }

    _syncExtraHeight() {
        const next = this._calcExtraHeight();
        if (next !== this._extraHeight) {
            this._extraHeight = next;
            this.emit('extra-height-changed');
        }
    }


    _syncColumnSplit() {
        if (!this._left || !this._workspace)
            return;
        const showNotifications = this._settings.get_boolean('gsconnect-show-notifications');
        const showLeft = Boolean(this._mediaCard?.visible || this._utilityCard?.visible);
        this._left.visible = showLeft || !this._settings.get_boolean('gsconnect-show-notifications');
        const width = this._workspace.get_width();
        const split = phoneColumnSplit({
            split: this._settings.get_int('gsconnect-left-split'),
            width,
            spacing: 8,
            showLeft,
            showRight: showNotifications,
        });
        if (width <= 0)
            return;
        if (!showNotifications || !showLeft) {
            this._left.style = null;
            if (this._notifsCard)
                this._notifsCard.style = null;
            this._left.x_expand = true;
            if (this._notifsCard)
                this._notifsCard.x_expand = true;
            return;
        }
        this._left.x_expand = false;
        this._notifsCard.x_expand = false;
        this._left.style = `width: ${split.left}px;`;
        this._notifsCard.style = `width: ${split.right}px;`;
    }

    _onModulesChanged() {
        this._syncExtraHeight();
        this._refresh();
    }

    onActivate() {
        this._refresh();
        if (!this._progressTimer) {
            this._progressTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                if (this._destroyed || !this.active) {
                    this._progressTimer = 0;
                    return GLib.SOURCE_REMOVE;
                }
                const player = this._activePhonePlayer();
                if (player && player.status === 'Playing')
                    this._gsconnect.refreshPosition(player.busName);
                this._syncProgress(player);
                return GLib.SOURCE_CONTINUE;
            });
        }
        if (!this._agoTimer) {
            this._agoTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, REFRESH_AGO_S, () => {
                if (this._destroyed || !this.active) {
                    this._agoTimer = 0;
                    return GLib.SOURCE_REMOVE;
                }
                this._refreshMedia();
                this._syncProgress();
                this._refreshNotifications();
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    onDeactivate() {
        if (this._agoTimer) {
            GLib.source_remove(this._agoTimer);
            this._agoTimer = 0;
        }
        this._closeInlineReply(true);
        if (this._progressTimer) {
            GLib.source_remove(this._progressTimer);
            this._progressTimer = 0;
        }
    }

    _buildDeviceCard() {
        this._deviceCard = new St.BoxLayout({
            style_class: 'isle-phone-card isle-phone-device-card',
            x_expand: true,
        });

        const header = new St.BoxLayout({style_class: 'isle-phone-header', x_expand: true});
        this._phoneIcon = new St.Icon({
            gicon: icon('isle-phone-hero'),
            icon_size: iconSize(36),
            style_class: 'isle-phone-hero-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        header.add_child(this._phoneIcon);

        const meta = new St.BoxLayout({
            ...VERTICAL,
            style_class: 'isle-phone-meta',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleRow = new St.BoxLayout({style_class: 'isle-phone-title-row', x_expand: true});
        this._deviceName = label('Phone', 'isle-phone-name', {
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._deviceName.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        titleRow.add_child(this._deviceName);

        this._switchBtn = iconButton('isle-chevron-right-symbolic', 'isle-button-flat isle-phone-switch', () => {
            this._cycleDevice();
        }, {size: 12, accessibleName: 'Switch phone'});
        this._switchBtn.visible = false;
        titleRow.add_child(this._switchBtn);
        meta.add_child(titleRow);

        // Compact Windows Phone Link-style status strip: [✓/× badge] [signal + LTE] [colored ⚡battery 33%]
        this._statusStrip = new St.BoxLayout({style_class: 'isle-phone-status-strip'});

        this._connBadge = new St.Icon({
            gicon: icon('isle-status-offline'),
            icon_size: iconSize(14),
            style_class: 'isle-phone-conn-badge',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._statusStrip.add_child(this._connBadge);

        this._signalBox = new St.BoxLayout({
            style_class: 'isle-phone-stat',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._signalIcon = new St.Icon({
            gicon: icon('network-cellular-signal-good-symbolic'),
            icon_size: iconSize(13),
            style_class: 'isle-phone-stat-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._signalLabel = label('', 'isle-phone-stat-text', {y_align: Clutter.ActorAlign.CENTER});
        this._signalBox.add_child(this._signalIcon);
        this._signalBox.add_child(this._signalLabel);
        this._statusStrip.add_child(this._signalBox);

        this._batteryBox = new St.BoxLayout({
            style_class: 'isle-phone-stat isle-phone-bat-unknown',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._batteryIcon = new St.Icon({
            gicon: icon('isle-phone-battery-symbolic'),
            icon_size: iconSize(15),
            style_class: 'isle-phone-bat-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._batteryLabel = label('—', 'isle-phone-bat-text', {y_align: Clutter.ActorAlign.CENTER});
        this._batteryBox.add_child(this._batteryIcon);
        this._batteryBox.add_child(this._batteryLabel);
        this._statusStrip.add_child(this._batteryBox);

        meta.add_child(this._statusStrip);
        header.add_child(meta);
        this._deviceCard.add_child(header);

        // Quick action pills: Ring, Ping, SMS, Files
        this._quickRow = new St.BoxLayout({
            style_class: 'isle-phone-actions',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._actionButtons = {
            ring: this._makeIconPill('isle-phone-ring-symbolic', 'Ring', () => {
                if (this._runAction('ring'))
                    this._flashButton(this._actionButtons.ring, 'Ringing');
            }),
            ping: this._makeIconPill('isle-phone-ping-symbolic', 'Ping', () => {
                if (this._runAction('ping', 's', 'Ping from Isle'))
                    this._flashButton(this._actionButtons.ping, 'Sent');
            }),
            sms: this._makeIconPill('isle-phone-sms-symbolic', 'SMS', () => {
                if (this._runAction('sms'))
                    this.emit('request-close');
            }),
            mount: this._makeIconPill('isle-phone-files-symbolic', 'Files', () => this._openFiles()),
        };
        for (const btn of Object.values(this._actionButtons))
            this._quickRow.add_child(btn);
        this._deviceCard.add_child(this._quickRow);
        this._toastLabel = label('', 'isle-phone-toast', {visible: false});

        this._grid.add_child(this._deviceCard);
    }

    _makeActionPill(text, onClick) {
        const btn = pillButton(text, 'isle-phone-pill', onClick);
        btn.x_expand = true;
        return btn;
    }

    _makeIconPill(iconName, text, onClick) {
        const inner = new St.BoxLayout({
            style_class: 'isle-phone-action-inner',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const actionIcon = new St.Icon({
            gicon: icon(iconName),
            icon_size: iconSize(14),
            style_class: 'isle-phone-action-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const textLabel = label(text, 'isle-phone-action-label', {y_align: Clutter.ActorAlign.CENTER});
        inner.add_child(actionIcon);
        inner.add_child(textLabel);
        const btn = pressable(new St.Button({
            style_class: 'isle-phone-pill isle-phone-action-pill',
            child: inner,
            can_focus: true,
        }), {dims: true});
        btn.connect('clicked', () => onClick());
        btn._label = textLabel;
        btn._caption = text;
        btn._icon = actionIcon;
        btn._iconName = iconName;
        return btn;
    }

    _flashButton(btn, text) {
        if (!btn?._label)
            return;
        if (btn._label.text !== undefined)
            btn._label.text = text;
        else
            btn._label.label = text;
        btn.add_style_class_name('isle-phone-pill-sent');
        if (btn._icon && btn._iconName) {
            const sent = btn._iconName.replace('-symbolic', '-sent-symbolic');
            btn._icon.gicon = icon(sent);
        }
        if (btn._flashTimer)
            GLib.source_remove(btn._flashTimer);
        btn._flashTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1800, () => {
            btn._flashTimer = 0;
            if (!this._destroyed) {
                if (btn._label.text !== undefined)
                    btn._label.text = btn._caption;
                else
                    btn._label.label = btn._caption;
                btn.remove_style_class_name('isle-phone-pill-sent');
                if (btn._icon && btn._iconName)
                    btn._icon.gicon = icon(btn._iconName);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _buildMediaCard() {
        this._mediaCard = new St.Widget({
            style_class: 'isle-phone-card isle-phone-media-card',
            x_expand: true,
            y_expand: true,
            visible: false,
            layout_manager: new Clutter.BinLayout(),
        });

        const stack = new St.BoxLayout({
            ...VERTICAL,
            style_class: 'isle-phone-media-stack',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._mediaArt = new St.Bin({
            style_class: 'isle-phone-media-art',
            x_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                gicon: icon('isle-music'),
                icon_size: iconSize(28),
                style_class: 'isle-phone-media-art-fallback',
            }),
        });
        stack.add_child(this._mediaArt);

        this._mediaTitle = label('', 'isle-phone-media-title', {
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        this._mediaTitle.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._mediaTitle.clutter_text.set_line_alignment?.(Pango.Alignment.CENTER);
        stack.add_child(this._mediaTitle);

        this._mediaArtist = label('', 'isle-phone-media-artist', {
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        this._mediaArtist.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        stack.add_child(this._mediaArtist);

        const seekRow = new St.BoxLayout({
            style_class: 'isle-phone-media-seek',
            x_expand: true,
        });
        this._mediaElapsed = label('0:00', 'isle-phone-media-time', {y_align: Clutter.ActorAlign.CENTER});
        this._mediaTotal = label('0:00', 'isle-phone-media-time isle-phone-media-time-end', {y_align: Clutter.ActorAlign.CENTER});
        this._mediaProgress = new St.Widget({
            style_class: 'isle-phone-media-progress',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
            layout_manager: new Clutter.BinLayout(),
        });
        this._mediaProgress.add_child(new St.Widget({
            style_class: 'isle-phone-media-progress-track',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._mediaProgressFill = new St.Widget({
            style_class: 'isle-phone-media-progress-fill',
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._mediaProgress.add_child(this._mediaProgressFill);
        this._mediaProgress.reactive = true;
        this._mediaProgress.connect('notify::allocation', () => {
            if (!this._seeking)
                this._syncProgress();
        });
        this._mediaProgress.connect('button-press-event', (_actor, event) => this._seekFromEvent(event));
        this._mediaProgress.connect('motion-event', (_actor, event) => {
            if (this._seeking)
                return this._seekFromEvent(event, false);
            return Clutter.EVENT_PROPAGATE;
        });
        this._mediaProgress.connect('button-release-event', (_actor, event) => {
            if (!this._seeking)
                return Clutter.EVENT_PROPAGATE;
            this._seekFromEvent(event, true);
            this._seeking = false;
            return Clutter.EVENT_STOP;
        });
        seekRow.add_child(this._mediaElapsed);
        seekRow.add_child(this._mediaProgress);
        seekRow.add_child(this._mediaTotal);
        stack.add_child(seekRow);
        this._mediaSeekRow = seekRow;

        const controls = new St.BoxLayout({
            style_class: 'isle-phone-media-controls',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._mediaPrevBtn = iconButton('isle-backward-symbolic', 'isle-button-flat isle-phone-media-btn', () => {
            this._controlMedia('Previous');
        }, {size: 16, accessibleName: 'Previous track'});
        this._mediaPlayBtn = iconButton('isle-play-symbolic', 'isle-button-flat isle-phone-media-btn isle-phone-media-play', () => {
            this._controlMedia('PlayPause');
        }, {size: 20, accessibleName: 'Play or pause'});
        this._mediaNextBtn = iconButton('isle-forward-symbolic', 'isle-button-flat isle-phone-media-btn', () => {
            this._controlMedia('Next');
        }, {size: 16, accessibleName: 'Next track'});
        controls.add_child(this._mediaPrevBtn);
        controls.add_child(this._mediaPlayBtn);
        controls.add_child(this._mediaNextBtn);
        stack.add_child(controls);
        this._mediaCard.add_child(stack);

        this._mediaSwitchBtn = iconButton('isle-chevron-right-symbolic', 'isle-button-flat isle-phone-switch', () => {
            this._cyclePhonePlayer();
        }, {size: 12, accessibleName: 'Switch phone player'});
        this._mediaSwitchBtn.visible = false;
        this._mediaSwitchBtn.x_align = Clutter.ActorAlign.END;
        this._mediaSwitchBtn.y_align = Clutter.ActorAlign.START;
        this._mediaCard.add_child(this._mediaSwitchBtn);

        this._lastMediaArtUrl = '';
        this._left.add_child(this._mediaCard);

        this._leftSpacer = new St.Widget({y_expand: true, visible: false});
        this._left.add_child(this._leftSpacer);
    }

    _activePhonePlayer() {
        return pickActivePhonePlayer(this._gsconnect.mediaPlayers, this._selectedPlayerBus);
    }

    _cyclePhonePlayer() {
        const active = this._gsconnect.mediaPlayers.filter(hasActivePhoneMedia);
        if (active.length < 2)
            return;
        const current = this._activePhonePlayer();
        const idx = active.findIndex(p => p.busName === current?.busName);
        this._selectedPlayerBus = active[(idx + 1) % active.length].busName;
        this._refreshMedia();
    }

    _controlMedia(method) {
        const player = this._activePhonePlayer();
        if (!player)
            return;
        this._gsconnect.controlMedia(player.busName, method);
    }

    _refreshMedia() {
        const showMedia = this._settings.get_boolean('gsconnect-show-media');
        const device = this._activeDevice();
        const activePlayers = this._gsconnect.mediaPlayers.filter(hasActivePhoneMedia);
        const player = showMedia && device?.connected ? this._activePhonePlayer() : null;
        if (!player) {
            this._mediaCard.visible = false;
            if (this._leftSpacer)
                this._leftSpacer.visible = true;
            this._syncColumnSplit();
            return;
        }
        if (this._leftSpacer)
            this._leftSpacer.visible = false;
        this._selectedPlayerBus = player.busName;
        this._mediaCard.visible = true;
        this._mediaTitle.text = player.title || player.identity || 'Playing on phone';
        this._mediaArtist.text = player.artist || player.album || player.identity || '';
        this._mediaArtist.visible = Boolean(this._mediaArtist.text);
        this._mediaSwitchBtn.visible = activePlayers.length > 1;

        const playIconName = player.status === 'Playing' ? 'isle-pause-symbolic' : 'isle-play-symbolic';
        this._mediaPlayBtn.child.gicon = icon(playIconName);
        setEnabled(this._mediaPrevBtn, player.canGoPrevious);
        setEnabled(this._mediaPlayBtn, player.canPlay || player.canPause);
        setEnabled(this._mediaNextBtn, player.canGoNext);
        this._syncProgress(player);

        if (player.artUrl !== this._lastMediaArtUrl) {
            this._lastMediaArtUrl = player.artUrl;
            let artChild = null;
            if (player.artUrl && player.artUrl.startsWith('file://')) {
                try {
                    const file = Gio.File.new_for_uri(player.artUrl);
                    if (file.query_exists(null)) {
                        artChild = new St.Icon({
                            gicon: new Gio.FileIcon({file}),
                            icon_size: iconSize(96),
                            style_class: 'isle-phone-media-cover',
                        });
                    }
                } catch {
                    artChild = null;
                }
            }
            this._mediaArt.child = artChild ?? new St.Icon({
                gicon: icon('isle-music'),
                icon_size: iconSize(28),
                style_class: 'isle-phone-media-art-fallback',
            });
            this._applyMediaWash(player.artUrl);
        }
        this._syncColumnSplit();
    }

    _applyMediaWash(artUrl) {
        let tint = null;
        if (artUrl && artUrl.startsWith('file://')) {
            try {
                const path = Gio.File.new_for_uri(artUrl).get_path();
                tint = path ? vividColorOfFile(path) : null;
            } catch {
                tint = null;
            }
        }
        if (!tint) {
            this._mediaCard.style = null;
            return;
        }
        const [r, g, b] = tint.map(c => Math.round(Math.max(0, Math.min(1, c)) * 255));
        this._mediaCard.style = 'background-gradient-direction: vertical; background-gradient-start: rgba(' +
            r + ', ' + g + ', ' + b + ', 0.30); background-gradient-end: rgba(' +
            r + ', ' + g + ', ' + b + ', 0.05);';
    }



    _syncProgress(player = this._activePhonePlayer()) {
        if (!this._mediaProgress || !this._mediaProgressFill)
            return;
        if (!player || !this._mediaCard?.visible) {
            this._mediaProgress.visible = false;
            if (this._mediaSeekRow)
                this._mediaSeekRow.visible = false;
            return;
        }
        const length = Number(player.lengthUs) || 0;
        this._mediaProgress.visible = length > 0;
        if (this._mediaSeekRow)
            this._mediaSeekRow.visible = length > 0;
        if (length <= 0)
            return;
        const position = this._seeking && this._seekPreviewUs != null
            ? this._seekPreviewUs
            : phonePositionUs(player, GLib.get_monotonic_time());
        const fraction = Math.max(0, Math.min(1, position / length));
        const width = this._mediaProgress.get_width();
        if (width > 0)
            this._mediaProgressFill.set_width(Math.round(width * fraction));
        if (this._mediaElapsed)
            this._mediaElapsed.text = Format.duration(position / 1000);
        if (this._mediaTotal)
            this._mediaTotal.text = Format.duration(length / 1000);
    }

    _seekFromEvent(event, commit = true) {
        const player = this._activePhonePlayer();
        const length = Number(player?.lengthUs) || 0;
        if (!player || length <= 0)
            return Clutter.EVENT_PROPAGATE;
        const [stageX] = event.get_coords();
        const [, localX] = this._mediaProgress.transform_stage_point(stageX, 0);
        const width = this._mediaProgress.get_width() || 1;
        const fraction = Math.max(0, Math.min(1, localX / width));
        const target = Math.round(fraction * length);
        this._seeking = true;
        this._seekPreviewUs = target;
        this._mediaProgressFill.set_width(Math.round(width * fraction));
        if (commit) {
            this._gsconnect.seekMedia(player.busName, target);
            this._seekPreviewUs = null;
        }
        return Clutter.EVENT_STOP;
    }

    _buildClipboardCard() {
        this._utilityCard = new St.BoxLayout({
            ...VERTICAL,
            style_class: 'isle-phone-card isle-phone-utility-card',
            x_expand: true,
        });

        this._clipCard = new St.BoxLayout({style_class: 'isle-phone-utility-row', x_expand: true});
        this._clipCard.add_child(new St.Icon({
            gicon: icon('isle-phone-clipboard'),
            icon_size: iconSize(16),
            style_class: 'isle-phone-card-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._clipCard.add_child(label('Clipboard', 'isle-phone-card-title', {
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const clipActions = new St.BoxLayout({
            style_class: 'isle-phone-utility-actions',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._pushBtn = this._makeActionPill('Push', () => {
            if (this._runAction('clipboardPush'))
                this._flashButton(this._pushBtn, 'Pushed');
        });
        this._pullBtn = this._makeActionPill('Pull', () => {
            if (this._runAction('clipboardPull'))
                this._flashButton(this._pullBtn, 'Pulled');
        });
        this._pushBtn._label = this._pushBtn;
        this._pushBtn._caption = 'Push';
        this._pullBtn._label = this._pullBtn;
        this._pullBtn._caption = 'Pull';
        clipActions.add_child(this._pushBtn);
        clipActions.add_child(this._pullBtn);
        this._clipCard.add_child(clipActions);
        this._utilityCard.add_child(this._clipCard);

        this._utilityDivider = new St.Widget({
            style_class: 'isle-phone-utility-divider',
            x_expand: true,
        });
        this._utilityCard.add_child(this._utilityDivider);

        this._shareCard = new St.BoxLayout({style_class: 'isle-phone-utility-row', x_expand: true});
        this._shareCard.add_child(new St.Icon({
            gicon: icon('isle-share-file'),
            icon_size: iconSize(16),
            style_class: 'isle-phone-card-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._shareCard.add_child(label('Quick Share', 'isle-phone-card-title', {
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const shareActions = new St.BoxLayout({
            style_class: 'isle-phone-utility-actions',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._shareBtn = pressable(new St.Button({
            style_class: 'isle-phone-pill isle-phone-share-btn',
            label: 'Send file',
            x_expand: true,
            can_focus: true,
        }), {dims: true});
        this._shareBtn.connect('clicked', () => {
            if (this._runAction('share'))
                this.emit('request-close');
        });
        shareActions.add_child(this._shareBtn);
        this._shareCard.add_child(shareActions);
        this._utilityCard.add_child(this._shareCard);

        this._clipToast = label('', 'isle-phone-inline-toast', {visible: false});
        this._left.add_child(this._utilityCard);
    }

    _buildShareCard() {
    }

    _buildNotificationsPanel() {
        this._notifsCard = new St.BoxLayout({
            ...VERTICAL,
            style_class: 'isle-phone-card isle-phone-notifs-card',
            x_expand: true,
            y_expand: true,
        });

        const head = new St.BoxLayout({style_class: 'isle-phone-notifs-head', x_expand: true});
        head.add_child(label('Phone Notifications', 'isle-phone-card-title', {
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._notifCount = label('0', 'isle-phone-count-badge', {
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        head.add_child(this._notifCount);

        this._clearAllBtn = pillButton('Clear all', 'isle-phone-pill isle-phone-clear-btn', () => {
            this._clearAllNotifications();
        });
        this._clearAllBtn.y_align = Clutter.ActorAlign.CENTER;
        head.add_child(this._clearAllBtn);
        this._notifsCard.add_child(head);

        this._notifsEmpty = label('No phone notifications', 'isle-phone-notifs-empty', {
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._notifsCard.add_child(this._notifsEmpty);

        this._notifsList = new St.BoxLayout({
            ...VERTICAL,
            style_class: 'isle-phone-notifs-list',
            x_expand: true,
        });
        this._notifsScroll = new St.ScrollView({
            style_class: 'isle-phone-notifs-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
        });
        this._notifsScroll.set_child(this._notifsList);
        this._notifsCard.add_child(this._notifsScroll);

        this._workspace.add_child(this._notifsCard);
        this._grid.add_child(this._workspace);
    }

    _activeDevice() {
        return pickActiveDevice(this._gsconnect.devices, this._selectedDeviceId);
    }

    _cycleDevice() {
        const paired = this._gsconnect.devices.filter(d => d.paired);
        if (paired.length < 2)
            return;
        const current = this._activeDevice();
        const idx = paired.findIndex(d => d.id === current?.id);
        this._selectedDeviceId = paired[(idx + 1) % paired.length].id;
        this._closeInlineReply(true);
        this._refresh();
    }

    _hasAction(device, name) {
        return Boolean(device?.connected && device.actions.get(name)?.enabled);
    }


    /** Mounts the phone if needed, then opens its storage in the file manager. */
    _openFiles() {
        const device = this._activeDevice();
        if (!device?.connected)
            return;
        const existing = this._phoneMountUri();
        if (existing) {
            this._launchFiles(existing);
            return;
        }
        if (!this._hasAction(device, 'mount'))
            return;
        this._gsconnect.activateAction(device.id, 'mount');
        this._showToast('Mounting files');
        this._waitForMount();
    }

    _phoneMountUri() {
        try {
            for (const mount of Gio.VolumeMonitor.get().get_mounts()) {
                const uri = mount.get_root().get_uri();
                if (isPhoneSftpUri(uri))
                    return uri;
            }
        } catch (e) {
            console.warn(`Isle: could not list mounts: ${e.message}`);
        }
        return null;
    }

    _waitForMount() {
        this._stopMountWait();
        this._mountMonitor = Gio.VolumeMonitor.get();
        this._mountWatch = this._mountMonitor.connect('mount-added', (_monitor, mount) => {
            const uri = mount.get_root().get_uri();
            if (!isPhoneSftpUri(uri))
                return;
            this._stopMountWait();
            this._launchFiles(uri);
        });
        this._mountTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 12, () => {
            this._mountTimer = 0;
            const uri = this._phoneMountUri();
            this._stopMountWait();
            if (uri)
                this._launchFiles(uri);
            else if (!this._destroyed)
                this._showToast('Could not open phone files');
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopMountWait() {
        if (this._mountWatch && this._mountMonitor) {
            this._mountMonitor.disconnect(this._mountWatch);
            this._mountWatch = 0;
        }
        if (this._mountTimer) {
            GLib.source_remove(this._mountTimer);
            this._mountTimer = 0;
        }
    }

    _launchFiles(uri) {
        Gio.AppInfo.launch_default_for_uri_async(uri, null, null, (_source, res) => {
            try {
                Gio.AppInfo.launch_default_for_uri_finish(res);
                if (!this._destroyed)
                    this.emit('request-close');
            } catch (e) {
                console.warn(`Isle: could not open phone files: ${e.message}`);
                if (!this._destroyed)
                    this._showToast('Could not open phone files');
            }
        });
    }

    _runAction(name, paramType = null, paramValue = null, toast = '', onClip = false) {
        const device = this._activeDevice();
        if (!this._hasAction(device, name))
            return false;
        const ok = this._gsconnect.activateAction(device.id, name, paramType, paramValue);
        if (ok && toast)
            this._showToast(toast, onClip);
        return ok;
    }

    _showToast(text, onClip = false) {
        if (this._toastTimer) {
            GLib.source_remove(this._toastTimer);
            this._toastTimer = 0;
        }
        const target = onClip ? this._clipToast : this._toastLabel;
        const other = onClip ? this._toastLabel : this._clipToast;
        other.visible = false;
        target.text = text;
        target.visible = true;
        this._toastTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TOAST_MS, () => {
            this._toastTimer = 0;
            if (!this._destroyed)
                target.visible = false;
            return GLib.SOURCE_REMOVE;
        });
    }

    _refresh() {
        if (this._destroyed)
            return;
        if (!this._gsconnect.available) {
            this._grid.visible = false;
            this._fallback.visible = true;
            this._fallbackTitle.text = 'GSConnect is not running';
            this._fallbackSub.text = 'Install and enable the GSConnect extension to view your phone here.';
            return;
        }
        const device = this._activeDevice();
        if (!device || !device.paired) {
            this._grid.visible = false;
            this._fallback.visible = true;
            this._fallbackTitle.text = 'No phone paired';
            this._fallbackSub.text = 'Pair your phone in GSConnect preferences to use the Phone dashboard.';
            return;
        }

        this._selectedDeviceId = device.id;
        this._fallback.visible = false;
        this._grid.visible = true;

        const pairedCount = this._gsconnect.devices.filter(d => d.paired).length;
        this._switchBtn.visible = pairedCount > 1;
        this._deviceName.text = device.name || 'Phone';

        // Connection badge icon only (no "Connected" / "Disconnected" text)
        this._connBadge.gicon = icon(device.connected ? 'isle-status-connected' : 'isle-status-offline');
        this._connBadge.accessible_name = device.connected ? 'Connected' : 'Disconnected';

        // Signal / cellular indicator
        if (device.connected && device.connectivity) {
            this._signalIcon.gicon = icon(device.connectivity.signalIcon);
            this._signalLabel.text = device.connectivity.label || device.connectivity.networkType;
            this._signalBox.visible = true;
        } else {
            this._signalBox.visible = false;
        }

        // Color-coded battery icon (with inline bolt when charging) + percentage only
        const bat = device.connected ? formatBatteryChip(device.battery) : formatBatteryChip(null);
        this._batteryIcon.gicon = icon(bat.charging
            ? 'isle-phone-battery-charging-symbolic'
            : 'isle-phone-battery-symbolic');
        this._batteryLabel.text = bat.value;
        this._batteryBox.style_class = `isle-phone-stat isle-phone-bat-${bat.tone}`;
        this._batteryBox.visible = device.connected && Boolean(device.battery);

        // Quick actions
        for (const [actionName, btn] of Object.entries(this._actionButtons)) {
            const exists = device.actions.has(actionName);
            btn.visible = exists;
            setEnabled(btn, this._hasAction(device, actionName));
        }

        // Module visibility
        const showClipboard = this._settings.get_boolean('gsconnect-show-clipboard');
        const showShare = this._settings.get_boolean('gsconnect-show-share');
        const showNotifications = this._settings.get_boolean('gsconnect-show-notifications');

        this._clipCard.visible = showClipboard;
        setEnabled(this._pushBtn, this._hasAction(device, 'clipboardPush'));
        setEnabled(this._pullBtn, this._hasAction(device, 'clipboardPull'));

        this._shareCard.visible = showShare;
        setEnabled(this._shareBtn, this._hasAction(device, 'share'));
        this._utilityDivider.visible = showClipboard && showShare;
        this._utilityCard.visible = showClipboard || showShare;

        this._notifsCard.visible = showNotifications;
        this._left.x_expand = !showNotifications;
        if (showNotifications)
            this._left.remove_style_class_name('isle-phone-left-full');
        else
            this._left.add_style_class_name('isle-phone-left-full');
        this._syncColumnSplit();

        this._refreshMedia();
        this._syncColumnSplit();
        this._refreshNotifications();
    }

    _refreshNotifications() {
        if (this._destroyed || !this._notifsCard.visible)
            return;
        const device = this._activeDevice();
        const items = device ? this._center.phoneNotifications(device.id) : [];

        this._notifCount.text = String(items.length);
        this._notifCount.visible = items.length > 0;
        this._clearAllBtn.visible = items.length > 0;
        this._notifsEmpty.visible = items.length === 0;
        this._notifsScroll.visible = items.length > 0;

        // If the open reply notification vanished, release keyboard cleanly
        if (this._openReplyId && !items.some(n => String(n.id) === this._openReplyId))
            this._closeInlineReply(true);

        const hadFocus = this._activeEntry && global.stage.get_key_focus() === this._activeEntry.clutter_text;
        const draftText = this._activeEntry?.text ?? '';
        this._activeEntry = null;
        this._notifsList.destroy_all_children();

        for (const notification of items)
            this._notifsList.add_child(this._buildNotificationCard(device, notification, draftText, hadFocus));
    }

    _buildNotificationCard(device, notification, draftText, restoreFocus) {
        const card = new St.BoxLayout({
            ...VERTICAL,
            style_class: 'isle-phone-notif-row',
            x_expand: true,
        });

        const top = new St.BoxLayout({style_class: 'isle-phone-notif-top', x_expand: true});
        const badge = notificationBadge(notificationIcon(notification));
        top.add_child(badge);

        const titleText = (notification.title || 'Phone').replace(/\s+/g, ' ').trim();
        const agoText = Format.ago(notification.datetime);
        const headerLine = label(agoText ? `${titleText}  ·  ${agoText}` : titleText, 'isle-phone-notif-title', {
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        headerLine.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        top.add_child(headerLine);

        const isSms = String(notification.id ?? '').toLowerCase().includes('sms') ||
            notification.gicon?.names?.includes('sms-symbolic');
        const replyKind = replyKindForNotification(notification.id, {
            hasReplyNotification: this._hasAction(device, 'replyNotification'),
            hasReplySms: this._hasAction(device, 'replySms'),
            isSms,
        });

        if (replyKind) {
            const replyBtn = pillButton('Reply', 'isle-phone-pill isle-phone-reply-btn', () => {
                if (replyKind.kind === 'sms') {
                    if (this._runAction('replySms', 's', titleText))
                        this.emit('request-close');
                    return;
                }
                const notifId = String(notification.id);
                if (this._openReplyId === notifId) {
                    this._closeInlineReply(true);
                } else {
                    this._openReplyId = notifId;
                    this._refreshNotifications();
                    this._activeEntry?.grab_key_focus();
                }
            });
            replyBtn.y_align = Clutter.ActorAlign.CENTER;
            top.add_child(replyBtn);
        }

        const dismissBtn = iconButton('isle-close-symbolic', 'isle-button-flat isle-phone-dismiss-btn', () => {
            if (this._openReplyId === String(notification.id))
                this._closeInlineReply(true);
            notification.destroy(MessageTray.NotificationDestroyedReason.DISMISSED);
        }, {size: 10, accessibleName: 'Dismiss'});
        dismissBtn.y_align = Clutter.ActorAlign.CENTER;
        top.add_child(dismissBtn);

        card.add_child(top);

        const bodyText = plainBody(notification).replace(/\s+/g, ' ').trim();
        if (bodyText) {
            const body = label(bodyText, 'isle-phone-notif-body', {x_expand: true});
            body.clutter_text.line_wrap = true;
            body.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            card.add_child(body);
        }

        if (replyKind?.kind === 'inline' && this._openReplyId === String(notification.id)) {
            const replyRow = new St.BoxLayout({style_class: 'isle-phone-reply-row', x_expand: true});
            const entry = new St.Entry({
                style_class: 'isle-phone-reply-entry',
                hint_text: 'Write a reply...',
                text: draftText,
                can_focus: true,
                x_expand: true,
            });
            this._activeEntry = entry;

            const sendReply = () => {
                const msg = entry.text.trim();
                if (!msg)
                    return;
                const parsed = parseNotificationId(notification.id);
                if (!parsed.replyId)
                    return;
                this._gsconnect.activateAction(device.id, 'replyNotification', '(ssa{ss})', [
                    parsed.replyId,
                    msg,
                    {appName: titleText, title: titleText, text: bodyText},
                ]);
                this._closeInlineReply(true);
                this._showToast('Reply sent');
            };

            entry.clutter_text.connect('key-focus-in', () => {
                if (this.active)
                    this.emit('request-keyboard', true);
            });
            entry.clutter_text.connect('key-focus-out', () => {
                if (!this.active)
                    this.emit('request-keyboard', false);
            });
            entry.clutter_text.connect('key-press-event', (_actor, event) => {
                if (event.get_key_symbol() === Clutter.KEY_Escape) {
                    this._closeInlineReply(true);
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
            entry.clutter_text.connect('activate', () => sendReply());

            const sendBtn = pillButton('Send', 'isle-phone-pill isle-phone-send-btn', () => sendReply());
            replyRow.add_child(entry);
            replyRow.add_child(sendBtn);
            card.add_child(replyRow);

            if (restoreFocus && this.active)
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    if (!this._destroyed && this.active && this._activeEntry === entry)
                        entry.grab_key_focus();
                    return GLib.SOURCE_REMOVE;
                });
        }

        return card;
    }

    _closeInlineReply(releaseKeyboard = false) {
        const hadReply = Boolean(this._openReplyId || this._activeEntry);
        this._openReplyId = null;
        if (this._activeEntry) {
            const focus = global.stage.get_key_focus();
            if (focus && (focus === this._activeEntry || focus === this._activeEntry.clutter_text))
                global.stage.set_key_focus(null);
            this._activeEntry = null;
        }
        if (releaseKeyboard)
            this.emit('request-keyboard', false);
        if (hadReply && !this._destroyed && this._notifsCard.visible)
            this._refreshNotifications();
    }

    _clearAllNotifications() {
        const device = this._activeDevice();
        if (!device)
            return;
        this._closeInlineReply(true);
        for (const notification of this._center.phoneNotifications(device.id))
            notification.destroy(MessageTray.NotificationDestroyedReason.DISMISSED);
    }

    _onDestroy() {
        this._destroyed = true;
        if (this._toastTimer) {
            GLib.source_remove(this._toastTimer);
            this._toastTimer = 0;
        }
        if (this._agoTimer) {
            GLib.source_remove(this._agoTimer);
            this._agoTimer = 0;
        }
        this._stopMountWait();
        this._gsconnect.disconnectObject(this);
        this._center.disconnectObject(this);
        this._settings.disconnectObject(this);
    }
});
