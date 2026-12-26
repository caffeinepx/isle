// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

export const GSCONNECT_APP_ID = 'org.gnome.Shell.Extensions.GSConnect';
export const GSCONNECT_OBJECT_PATH = '/org/gnome/Shell/Extensions/GSConnect';
export const GSCONNECT_DEVICE_IFACE = 'org.gnome.Shell.Extensions.GSConnect.Device';
export const GSCONNECT_MPRIS_PREFIX = 'org.mpris.MediaPlayer2.GSConnect.';

const DEVICE_NOTIF_RE = /^([^|]+)\|([\s\S]+)$/;
const REPLY_NOTIF_RE = /^([^|]+)\|([\s\S]+)\|([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;

/** Parses a GSConnect GNOME notification id into its device id, remote id, and optional reply UUID. */
export function parseNotificationId(id) {
    const raw = String(id ?? '');
    let match = REPLY_NOTIF_RE.exec(raw);
    if (match) {
        return {
            deviceId: match[1],
            remoteId: match[2],
            replyId: match[3],
            isDeviceNotification: true,
        };
    }
    match = DEVICE_NOTIF_RE.exec(raw);
    if (match) {
        return {
            deviceId: match[1],
            remoteId: match[2],
            replyId: null,
            isDeviceNotification: true,
        };
    }
    return {
        deviceId: null,
        remoteId: null,
        replyId: null,
        isDeviceNotification: false,
    };
}

/** Whether a GNOME notification came from a GSConnect paired device (excluding local pair prompts). */
export function isPhoneNotification(appId, notificationId) {
    if (appId !== GSCONNECT_APP_ID)
        return false;
    const parsed = parseNotificationId(notificationId);
    if (!parsed.isDeviceNotification)
        return false;
    return parsed.remoteId !== 'pair-request';
}

/** Whether Isle's main Notifications tab and peeks should route this notification to the Phone page. */
export function shouldRouteNotification(appId, notificationId, routeEnabled) {
    return Boolean(routeEnabled) && isPhoneNotification(appId, notificationId);
}

/** How a phone notification can be replied to, if at all. */
export function replyKindForNotification(notificationId, {hasReplyNotification = false, hasReplySms = false, isSms = false} = {}) {
    const parsed = parseNotificationId(notificationId);
    if (parsed.replyId && hasReplyNotification)
        return {kind: 'inline', replyId: parsed.replyId};
    if (isSms && hasReplySms)
        return {kind: 'sms', replyId: null};
    return null;
}

/** Parses GSConnect's `battery` org.gtk.Actions state tuple `(bsii)`. */
export function parseBatteryState(state) {
    if (!Array.isArray(state) || state.length < 3)
        return null;
    const [charging, iconName, rawLevel, rawTime = 0] = state;
    const level = Number(rawLevel);
    if (!Number.isFinite(level) || level < 0)
        return null;
    const time = Number(rawTime);
    return {
        charging: Boolean(charging),
        iconName: typeof iconName === 'string' && iconName ? iconName : 'battery-missing-symbolic',
        level: Math.max(0, Math.min(100, Math.round(level))),
        time: Number.isFinite(time) ? time : 0,
    };
}

/** Color-coding tier for the battery indicator: high (>= 60%), mid (25-59%), low (< 25%). */
export function batteryTone(battery) {
    if (!battery || !Number.isFinite(battery.level))
        return 'unknown';
    if (battery.level >= 60)
        return 'high';
    if (battery.level >= 25)
        return 'mid';
    return 'low';
}

/** Human-readable battery chip text (percentage only, no "Charging" label). */
export function formatBatteryChip(battery) {
    if (!battery)
        return {value: '—', tone: 'unknown', charging: false};
    return {
        value: `${battery.level}%`,
        tone: batteryTone(battery),
        charging: Boolean(battery.charging),
    };
}

/** Parses GSConnect's `connectivityReport` org.gtk.Actions state tuple `(ssis)`. */

/** GSConnect's panel shows the network-type icon, not the raw radio name.
 * LTE is drawn as the 4G icon (network-cellular-4g-symbolic), so the label matches that. */
export function networkDisplayLabel(networkType, typeIcon = '') {
    const iconName = String(typeIcon ?? '');
    if (iconName.includes('network-cellular-4g'))
        return '4G';
    if (iconName.includes('network-cellular-5g'))
        return '5G';
    if (iconName.includes('network-cellular-3g'))
        return '3G';
    if (iconName.includes('network-cellular-2g'))
        return '2G';
    if (iconName.includes('network-cellular-edge'))
        return 'EDGE';
    if (iconName.includes('network-cellular-gprs'))
        return 'GPRS';
    if (iconName.includes('network-cellular-hspa'))
        return 'HSPA';
    const type = String(networkType ?? '').trim();
    if (type === 'LTE')
        return '4G';
    if (type === 'UMTS' || type === 'CDMA2000')
        return '3G';
    if (type === 'GSM' || type === 'CDMA' || type === 'iDEN')
        return '2G';
    return type || 'Cellular';
}

export function parseConnectivityState(state) {
    if (!Array.isArray(state) || state.length < 4)
        return null;
    const [networkType, typeIcon, rawStrength, signalIcon] = state;
    const type = typeof networkType === 'string' ? networkType.trim() : '';
    const strength = Number(rawStrength);
    if (!type && (!Number.isFinite(strength) || strength < 0))
        return null;
    return {
        networkType: type || 'Cellular',
        label: networkDisplayLabel(type, typeof typeIcon === 'string' ? typeIcon : ''),
        typeIcon: typeof typeIcon === 'string' ? typeIcon : '',
        strength: Number.isFinite(strength) ? strength : -1,
        signalIcon: typeof signalIcon === 'string' && signalIcon
            ? signalIcon
            : 'network-cellular-signal-good-symbolic',
    };
}

/** Picks which device to display on the Phone dashboard. */
export function pickActiveDevice(devices, preferredId = '') {
    if (!Array.isArray(devices) || devices.length === 0)
        return null;
    const paired = devices.filter(device => device?.paired);
    const pool = paired.length ? paired : devices;
    if (preferredId) {
        const chosen = pool.find(device => device.id === preferredId);
        if (chosen)
            return chosen;
    }
    return pool.find(device => device.connected) ?? pool[0];
}

/** Builds the tuple fields for GSConnect's app-level `device` action wrapper `(ssbv)`. */
export function buildDeviceActionSpec(deviceId, actionName, paramType = null, paramValue = null) {
    const hasParam = typeof paramType === 'string' && paramType.length > 0;
    return {
        deviceId: String(deviceId),
        actionName: String(actionName),
        hasParam,
        paramType: hasParam ? paramType : 's',
        paramValue: hasParam ? paramValue : '',
    };
}

/** Computes dynamic extraHeight for the Phone page from enabled modules and the user's height slider. */
export function computeExtraHeight({
    userExtraHeight = 160,
    showClipboard = true,
    showShare = true,
    showNotifications = true,
} = {}) {
    const base = Math.max(0, Math.min(280, Math.round(Number(userExtraHeight) || 0)));
    // The open page is PAGE_HEIGHT (150) plus this extra. At the default island width the
    // command bar, media card and Clipboard/Quick Share card need about 240 extra px,
    // otherwise the bottom row is clipped. A lower slider still gets that floor.
    let floor = 150;
    if (showClipboard && showShare)
        floor = 240;
    else if (showClipboard || showShare)
        floor = 180;
    if (showNotifications)
        floor = Math.max(floor, showClipboard && showShare ? 220 : floor);
    return Math.max(base, floor);
}

/** Whether a session bus name is a GSConnect remote phone MPRIS player. */
export function isGSConnectMprisName(busName) {
    const raw = String(busName ?? '');
    return raw.length > GSCONNECT_MPRIS_PREFIX.length &&
        raw.slice(0, GSCONNECT_MPRIS_PREFIX.length).toLowerCase() === GSCONNECT_MPRIS_PREFIX.toLowerCase();
}

/** Extracts display fields from an unpacked MPRIS Metadata dictionary. */
export function parseMprisMetadata(meta) {
    const src = meta && typeof meta === 'object' ? meta : {};
    const rawTitle = src['xesam:title'];
    const rawArtist = src['xesam:artist'];
    const rawAlbum = src['xesam:album'];
    const rawArt = src['mpris:artUrl'];
    const rawLen = Number(src['mpris:length'] ?? 0);
    const artist = Array.isArray(rawArtist)
        ? rawArtist.map(a => String(a ?? '').trim()).filter(Boolean).join(', ')
        : String(rawArtist ?? '').trim();
    return {
        title: String(rawTitle ?? '').trim(),
        artist,
        album: String(rawAlbum ?? '').trim(),
        artUrl: String(rawArt ?? '').trim(),
        lengthUs: Number.isFinite(rawLen) && rawLen > 0 ? rawLen : 0,
        trackId: String(src['mpris:trackid'] ?? ''),
    };
}

/** Whether a phone MPRIS player has active media worth showing on the Phone page. */
export function hasActivePhoneMedia(player) {
    if (!player)
        return false;
    const status = String(player.status ?? '');
    return Boolean(player.title) || status === 'Playing' || status === 'Paused';
}

/** Picks which active phone MPRIS player to show on the Phone page. */
export function pickActivePhonePlayer(players, preferredBus = '') {
    if (!Array.isArray(players) || players.length === 0)
        return null;
    const active = players.filter(hasActivePhoneMedia);
    if (active.length === 0)
        return null;
    if (preferredBus) {
        const chosen = active.find(p => p.busName === preferredBus);
        if (chosen)
            return chosen;
    }
    return active.find(p => p.status === 'Playing') ?? active[0];
}

/** Whether a GVfs mount URI is a GSConnect phone SFTP mount (ports 1739–1764). */
export function isPhoneSftpUri(uri) {
    const raw = String(uri ?? '');
    const match = /^sftp:\/\/[^/]+:(\d+)(?:\/|$)/i.exec(raw);
    if (!match)
        return false;
    const port = Number(match[1]);
    return port >= 1739 && port <= 1764;
}

/** Position now, in microseconds, advanced from the last sample while the phone player is playing. */
export function phonePositionUs(player, nowUs) {
    if (!player)
        return 0;
    let position = Number(player.positionUs) || 0;
    if (player.status === 'Playing' && player.sampledAt)
        position += Math.max(0, nowUs - player.sampledAt);
    const length = Number(player.lengthUs) || 0;
    if (length > 0)
        position = Math.min(position, length);
    return Math.max(0, position);
}

/** Which media the closed island should show: system while it plays, else phone while it plays,
 * else a paused system track, else a paused phone track. */
export function closedMediaSource({systemPlaying = false, systemTrack = false, phonePlaying = false, phoneTrack = false} = {}) {
    if (systemPlaying)
        return 'system';
    if (phonePlaying)
        return 'phone';
    if (systemTrack)
        return 'system';
    if (phoneTrack)
        return 'phone';
    return null;
}

/** Left and right column widths for the Phone page.
 * `split` is the left column share, 30..65. If either side is hidden, the visible side takes the full width. */
export function phoneColumnSplit({split = 44, width = 0, spacing = 8, showLeft = true, showRight = true} = {}) {
    const percent = Math.max(30, Math.min(65, Math.round(Number(split) || 44)));
    const total = Math.max(0, Math.round(Number(width) || 0));
    if (!showLeft && !showRight)
        return {left: 0, right: 0, leftPercent: percent};
    if (!showRight)
        return {left: total, right: 0, leftPercent: 100};
    if (!showLeft)
        return {left: 0, right: total, leftPercent: 0};
    const inner = Math.max(0, total - Math.max(0, spacing));
    const left = Math.round(inner * percent / 100);
    return {left, right: Math.max(0, inner - left), leftPercent: percent};
}
