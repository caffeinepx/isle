// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
    GSCONNECT_APP_ID,
    batteryTone,
    buildDeviceActionSpec,
    computeExtraHeight,
    formatBatteryChip,
    hasActivePhoneMedia,
    isGSConnectMprisName,
    isPhoneSftpUri,
    networkDisplayLabel,
    phonePositionUs,
    phoneColumnSplit,
    closedMediaSource,
    isPhoneNotification,
    parseBatteryState,
    parseConnectivityState,
    parseMprisMetadata,
    parseNotificationId,
    pickActiveDevice,
    pickActivePhonePlayer,
    replyKindForNotification,
    shouldRouteNotification,
} from '../../gnome-extension/src/gsconnectRules.js';

test('parseNotificationId parses plain, device, and repliable GSConnect ids', () => {
    assert.deepEqual(parseNotificationId('local-notice'), {
        deviceId: null, remoteId: null, replyId: null, isDeviceNotification: false,
    });
    assert.deepEqual(parseNotificationId('2d7d9aea|0|com.whatsapp|123'), {
        deviceId: '2d7d9aea', remoteId: '0|com.whatsapp|123', replyId: null, isDeviceNotification: true,
    });
    const uuid = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
    assert.deepEqual(parseNotificationId(`2d7d9aea|0|com.whatsapp|123|${uuid}`), {
        deviceId: '2d7d9aea', remoteId: '0|com.whatsapp|123', replyId: uuid, isDeviceNotification: true,
    });
});

test('phone notification routing excludes non-GSConnect, local notices, and pair requests', () => {
    assert.equal(isPhoneNotification(GSCONNECT_APP_ID, '2d7d9aea|notif-1'), true);
    assert.equal(isPhoneNotification(GSCONNECT_APP_ID, '2d7d9aea|pair-request'), false);
    assert.equal(isPhoneNotification(GSCONNECT_APP_ID, 'local-only'), false);
    assert.equal(isPhoneNotification('org.gnome.Nautilus', '2d7d9aea|notif-1'), false);

    assert.equal(shouldRouteNotification(GSCONNECT_APP_ID, '2d7d9aea|notif-1', true), true);
    assert.equal(shouldRouteNotification(GSCONNECT_APP_ID, '2d7d9aea|notif-1', false), false);
});

test('replyKindForNotification distinguishes inline reply, SMS reply, and non-repliable', () => {
    const uuid = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
    assert.deepEqual(
        replyKindForNotification(`dev|n1|${uuid}`, {hasReplyNotification: true, hasReplySms: true, isSms: false}),
        {kind: 'inline', replyId: uuid}
    );
    assert.equal(
        replyKindForNotification(`dev|n1|${uuid}`, {hasReplyNotification: false, hasReplySms: false, isSms: false}),
        null
    );
    assert.deepEqual(
        replyKindForNotification('dev|sms-1', {hasReplyNotification: true, hasReplySms: true, isSms: true}),
        {kind: 'sms', replyId: null}
    );
    assert.equal(
        replyKindForNotification('dev|gmail-1', {hasReplyNotification: true, hasReplySms: true, isSms: false}),
        null
    );
});

test('battery state parsing and color-coding tiers (>= 60 high, 25-59 mid, < 25 low)', () => {
    const parsed = parseBatteryState([true, 'battery-good-charging-symbolic', 33, 2211]);
    assert.deepEqual(parsed, {
        charging: true, iconName: 'battery-good-charging-symbolic', level: 33, time: 2211,
    });
    assert.deepEqual(formatBatteryChip(parsed), {value: '33%', tone: 'mid', charging: true});

    assert.equal(batteryTone({level: 85}), 'high');
    assert.equal(batteryTone({level: 60}), 'high');
    assert.equal(batteryTone({level: 59}), 'mid');
    assert.equal(batteryTone({level: 25}), 'mid');
    assert.equal(batteryTone({level: 24}), 'low');
    assert.equal(batteryTone({level: 5}), 'low');
    assert.equal(batteryTone(null), 'unknown');

    assert.equal(parseBatteryState([false, '', -1, 0]), null);
    assert.equal(parseBatteryState(null), null);
});

test('connectivity state parsing handles LTE/5G tuples and invalid inputs', () => {
    assert.deepEqual(
        parseConnectivityState(['LTE', 'network-cellular-4g-symbolic', 3, 'network-cellular-signal-good-symbolic']),
        {
            networkType: 'LTE',
            label: '4G',
            typeIcon: 'network-cellular-4g-symbolic',
            strength: 3,
            signalIcon: 'network-cellular-signal-good-symbolic',
        }
    );
    assert.equal(parseConnectivityState(['', '', -1, '']), null);
    assert.equal(parseConnectivityState(null), null);
});

test('pickActiveDevice prefers paired connected devices and respects preferredId', () => {
    const d1 = {id: 'a', paired: true, connected: false};
    const d2 = {id: 'b', paired: true, connected: true};
    const d3 = {id: 'c', paired: false, connected: true};
    assert.equal(pickActiveDevice([d3, d1, d2]).id, 'b');
    assert.equal(pickActiveDevice([d3, d1, d2], 'a').id, 'a');
    assert.equal(pickActiveDevice([]), null);
});

test('buildDeviceActionSpec builds app-level device wrapper parameters', () => {
    assert.deepEqual(buildDeviceActionSpec('dev1', 'ring'), {
        deviceId: 'dev1', actionName: 'ring', hasParam: false, paramType: 's', paramValue: '',
    });
    assert.deepEqual(buildDeviceActionSpec('dev1', 'ping', 's', 'Hi'), {
        deviceId: 'dev1', actionName: 'ping', hasParam: true, paramType: 's', paramValue: 'Hi',
    });
});

test('computeExtraHeight compacts when optional modules are turned off', () => {
    assert.equal(computeExtraHeight({userExtraHeight: 160, showClipboard: true, showShare: true, showNotifications: true}), 240);
    assert.equal(computeExtraHeight({userExtraHeight: 160, showClipboard: true, showShare: false, showNotifications: false}), 180);
    assert.equal(computeExtraHeight({userExtraHeight: 160, showClipboard: false, showShare: false, showNotifications: false}), 160);
    assert.equal(computeExtraHeight({userExtraHeight: 0, showClipboard: true, showShare: true, showNotifications: true}), 240);
    assert.equal(computeExtraHeight({userExtraHeight: 260, showClipboard: true, showShare: true, showNotifications: true}), 260);
});

test('GSConnect MPRIS detection, metadata parsing, and active phone player selection', () => {
    assert.equal(isGSConnectMprisName('org.mpris.MediaPlayer2.GSConnect.Pixel9Spotify'), true);
    assert.equal(isGSConnectMprisName('org.mpris.MediaPlayer2.gsconnect.Pixel9YouTube'), true);
    assert.equal(isGSConnectMprisName('org.mpris.MediaPlayer2.GSConnect.'), false);
    assert.equal(isGSConnectMprisName('org.mpris.MediaPlayer2.spotify'), false);

    assert.deepEqual(parseMprisMetadata({
        'xesam:title': 'Midnight City',
        'xesam:artist': ['M83'],
        'xesam:album': 'Hurry Up',
        'mpris:artUrl': 'file:///tmp/art.jpg',
        'mpris:length': 243000000,
    }), {
        title: 'Midnight City',
        artist: 'M83',
        album: 'Hurry Up',
        artUrl: 'file:///tmp/art.jpg',
        lengthUs: 243000000,
        trackId: '',
    });

    const idle = {busName: 'b0', status: 'Stopped', title: ''};
    const paused = {busName: 'b1', status: 'Paused', title: 'Track A'};
    const playing = {busName: 'b2', status: 'Playing', title: 'Track B'};
    assert.equal(hasActivePhoneMedia(idle), false);
    assert.equal(hasActivePhoneMedia(paused), true);
    assert.equal(pickActivePhonePlayer([idle]), null);
    assert.equal(pickActivePhonePlayer([idle, paused, playing]).busName, 'b2');
    assert.equal(pickActivePhonePlayer([idle, paused, playing], 'b1').busName, 'b1');
});

test('phone SFTP mount URIs are recognized on GSConnect ports only', () => {
    assert.equal(isPhoneSftpUri('sftp://192.168.68.63:1739/'), true);
    assert.equal(isPhoneSftpUri('sftp://192.168.68.63:1764/storage/'), true);
    assert.equal(isPhoneSftpUri('sftp://192.168.68.63:22/'), false);
    assert.equal(isPhoneSftpUri('file:///home/latte'), false);
});

test('a stopped phone player with a track still counts as phone media', () => {
    assert.equal(hasActivePhoneMedia({status: 'Stopped', title: 'Виртуальная любовь'}), true);
    assert.equal(hasActivePhoneMedia({status: 'Stopped', title: ''}), false);
});

test('GSConnect LTE is labelled 4G, matching the 4G network-type icon', () => {
    assert.equal(networkDisplayLabel('LTE', 'network-cellular-4g-symbolic'), '4G');
    assert.equal(networkDisplayLabel('5G', 'network-cellular-5g-symbolic'), '5G');
    assert.equal(networkDisplayLabel('UMTS', 'network-cellular-3g-symbolic'), '3G');
    assert.equal(networkDisplayLabel('HSPA', 'network-cellular-hspa-symbolic'), 'HSPA');
    assert.equal(networkDisplayLabel('EDGE', 'network-cellular-edge-symbolic'), 'EDGE');
});

test('phone position advances while playing and stays inside the track', () => {
    const player = {status: 'Playing', positionUs: 10_000_000, sampledAt: 1_000_000, lengthUs: 20_000_000};
    assert.equal(phonePositionUs(player, 4_000_000), 13_000_000);
    assert.equal(phonePositionUs(player, 30_000_000), 20_000_000);
    assert.equal(phonePositionUs({...player, status: 'Paused'}, 8_000_000), 10_000_000);
});

test('closed island prefers playing system media, then playing phone media', () => {
    assert.equal(closedMediaSource({systemPlaying: true, phonePlaying: true}), 'system');
    assert.equal(closedMediaSource({systemPlaying: false, phonePlaying: true, systemTrack: true}), 'phone');
    assert.equal(closedMediaSource({systemTrack: true, phoneTrack: true}), 'system');
    assert.equal(closedMediaSource({phoneTrack: true}), 'phone');
    assert.equal(closedMediaSource({}), null);
});

test('phone column split shares width and gives a hidden side the full width', () => {
    assert.deepEqual(phoneColumnSplit({split: 44, width: 608, spacing: 8}), {left: 264, right: 336, leftPercent: 44});
    assert.equal(phoneColumnSplit({split: 10, width: 608, spacing: 8}).leftPercent, 30);
    assert.equal(phoneColumnSplit({split: 90, width: 608, spacing: 8}).leftPercent, 65);
    assert.deepEqual(phoneColumnSplit({split: 44, width: 600, showRight: false}), {left: 600, right: 0, leftPercent: 100});
    assert.deepEqual(phoneColumnSplit({split: 44, width: 600, showLeft: false}), {left: 0, right: 600, leftPercent: 0});
});
