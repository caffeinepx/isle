// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 zickrian

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

import {
    GSCONNECT_APP_ID,
    GSCONNECT_DEVICE_IFACE,
    GSCONNECT_OBJECT_PATH,
    buildDeviceActionSpec,
    isGSConnectMprisName,
    parseBatteryState,
    parseConnectivityState,
    parseMprisMetadata,
} from './gsconnectRules.js';

const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const MPRIS_APP_IFACE = 'org.mpris.MediaPlayer2';
const MPRIS_PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';

/** Soft-dependency D-Bus client for GSConnect 74+. Never throws or starts GSConnect if it is absent. */
export class GSConnectClient extends Signals.EventEmitter {
    constructor() {
        super();
        this._bus = Gio.DBus.session;
        this._cancellable = new Gio.Cancellable();
        this._available = false;
        this._devices = new Map();
        this._deviceSubs = new Map();
        this._omSubs = [];
        this._mpris = new Map();
        this._mprisSubs = new Map();
        this._destroyed = false;

        this._nameSub = this._bus.signal_subscribe(
            'org.freedesktop.DBus',
            'org.freedesktop.DBus',
            'NameOwnerChanged',
            '/org/freedesktop/DBus',
            GSCONNECT_APP_ID,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._destroyed)
                    return;
                const [, , newOwner] = params.recursiveUnpack();
                if (newOwner)
                    this._onAppeared();
                else
                    this._onVanished();
            }
        );

        this._mprisNameSub = this._bus.signal_subscribe(
            'org.freedesktop.DBus',
            'org.freedesktop.DBus',
            'NameOwnerChanged',
            '/org/freedesktop/DBus',
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._destroyed)
                    return;
                const [name, , newOwner] = params.recursiveUnpack();
                if (!isGSConnectMprisName(name))
                    return;
                if (newOwner)
                    this._addMprisPlayer(name);
                else
                    this._removeMprisPlayer(name);
            }
        );

        this._checkInitialOwner();
        this._scanMprisPlayers();
    }

    /** Whether GSConnect is currently running on the session bus. */
    get available() {
        return this._available;
    }

    /** All known devices, paired first, then connected, then by name. */
    get devices() {
        return [...this._devices.values()].sort((a, b) => {
            if (a.paired !== b.paired)
                return a.paired ? -1 : 1;
            if (a.connected !== b.connected)
                return a.connected ? -1 : 1;
            return a.name.localeCompare(b.name);
        });
    }

    /** Active GSConnect phone MPRIS players on the session bus, playing first. */
    get mediaPlayers() {
        return [...this._mpris.values()].sort((a, b) => {
            const ap = a.status === 'Playing' ? 0 : 1;
            const bp = b.status === 'Playing' ? 0 : 1;
            if (ap !== bp)
                return ap - bp;
            return a.identity.localeCompare(b.identity);
        });
    }

    /** Calls a transport method ('Previous', 'PlayPause', 'Next') on a phone MPRIS player. */
    controlMedia(busName, method) {
        if (!busName || !this._mpris.has(busName))
            return false;
        this._bus.call(
            busName,
            MPRIS_PATH,
            MPRIS_PLAYER_IFACE,
            method,
            null,
            null,
            Gio.DBusCallFlags.NO_AUTO_START,
            -1,
            this._cancellable,
            (conn, res) => {
                try {
                    conn.call_finish(res);
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`Isle: phone media ${method} failed: ${e.message}`);
                }
            }
        );
        return true;
    }

    _scanMprisPlayers() {
        this._bus.call(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'ListNames',
            null,
            new GLib.VariantType('(as)'),
            Gio.DBusCallFlags.NONE,
            -1,
            this._cancellable,
            (conn, res) => {
                if (this._destroyed)
                    return;
                try {
                    const [names] = conn.call_finish(res).recursiveUnpack();
                    for (const name of names ?? []) {
                        if (isGSConnectMprisName(name))
                            this._addMprisPlayer(name);
                    }
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`Isle: could not list GSConnect MPRIS players: ${e.message}`);
                }
            }
        );
    }

    _addMprisPlayer(busName) {
        if (this._mpris.has(busName))
            return;
        const player = {
            busName,
            identity: 'Phone',
            status: 'Stopped',
            title: '',
            artist: '',
            album: '',
            artUrl: '',
            lengthUs: 0,
            positionUs: 0,
            sampledAt: 0,
            trackId: '',
            canSeek: false,
            canGoNext: false,
            canGoPrevious: false,
            canPlay: true,
            canPause: true,
        };
        this._mpris.set(busName, player);

        const sub = this._bus.signal_subscribe(
            busName,
            'org.freedesktop.DBus.Properties',
            'PropertiesChanged',
            MPRIS_PATH,
            MPRIS_PLAYER_IFACE,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._destroyed)
                    return;
                const current = this._mpris.get(busName);
                if (!current)
                    return;
                const [, changed] = params.recursiveUnpack();
                this._applyMprisProps(current, changed);
                this.emit('changed');
            }
        );
        const seeked = this._bus.signal_subscribe(
            busName,
            MPRIS_PLAYER_IFACE,
            'Seeked',
            MPRIS_PATH,
            null,
            Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, _signal, params) => {
                if (this._destroyed || !this._mpris.has(busName))
                    return;
                const [position] = params.recursiveUnpack();
                const current = this._mpris.get(busName);
                current.positionUs = Number(position) || 0;
                current.sampledAt = GLib.get_monotonic_time();
                this.emit('position');
            }
        );
        this._mprisSubs.set(busName, [sub, seeked]);

        this._bus.call(
            busName,
            MPRIS_PATH,
            'org.freedesktop.DBus.Properties',
            'Get',
            new GLib.Variant('(ss)', [MPRIS_APP_IFACE, 'Identity']),
            new GLib.VariantType('(v)'),
            Gio.DBusCallFlags.NO_AUTO_START,
            -1,
            this._cancellable,
            (conn, res) => {
                if (this._destroyed || !this._mpris.has(busName))
                    return;
                try {
                    const [id] = conn.call_finish(res).recursiveUnpack();
                    if (id) {
                        this._mpris.get(busName).identity = String(id);
                        this.emit('changed');
                    }
                } catch {
                    // Player may have vanished before replying.
                }
            }
        );

        this._bus.call(
            busName,
            MPRIS_PATH,
            'org.freedesktop.DBus.Properties',
            'GetAll',
            new GLib.Variant('(s)', [MPRIS_PLAYER_IFACE]),
            new GLib.VariantType('(a{sv})'),
            Gio.DBusCallFlags.NO_AUTO_START,
            -1,
            this._cancellable,
            (conn, res) => {
                if (this._destroyed || !this._mpris.has(busName))
                    return;
                try {
                    const [props] = conn.call_finish(res).recursiveUnpack();
                    this._applyMprisProps(this._mpris.get(busName), props);
                    this.emit('changed');
                } catch {
                    // Player may have vanished before replying.
                }
            }
        );
    }

    _applyMprisProps(player, props) {
        if (!props)
            return;
        if (props.PlaybackStatus !== undefined)
            player.status = String(props.PlaybackStatus);
        if (props.Metadata !== undefined) {
            const meta = parseMprisMetadata(props.Metadata);
            player.title = meta.title;
            player.artist = meta.artist;
            player.album = meta.album;
            player.artUrl = meta.artUrl;
            player.lengthUs = meta.lengthUs;
            player.trackId = meta.trackId || '';
        }
        if (props.Position !== undefined) {
            player.positionUs = Number(props.Position) || 0;
            player.sampledAt = GLib.get_monotonic_time();
        }
        if (props.CanSeek !== undefined)
            player.canSeek = Boolean(props.CanSeek);
        if (props.CanGoNext !== undefined)
            player.canGoNext = Boolean(props.CanGoNext);
        if (props.CanGoPrevious !== undefined)
            player.canGoPrevious = Boolean(props.CanGoPrevious);
        if (props.CanPlay !== undefined)
            player.canPlay = Boolean(props.CanPlay);
        if (props.CanPause !== undefined)
            player.canPause = Boolean(props.CanPause);
    }

    _removeMprisPlayer(busName) {
        const subs = this._mprisSubs.get(busName);
        if (subs) {
            for (const id of Array.isArray(subs) ? subs : [subs])
                this._bus.signal_unsubscribe(id);
            this._mprisSubs.delete(busName);
        }
        if (this._mpris.delete(busName))
            this.emit('changed');
    }

    _clearMprisPlayers() {
        for (const busName of [...this._mpris.keys()])
            this._removeMprisPlayer(busName);
    }


    /** GSConnect reports the last position the phone sent, not a running clock.
     * A poll that repeats that sample must not reset the local extrapolation. */
    _acceptPosition(player, next) {
        const now = GLib.get_monotonic_time();
        const previous = Number(player.positionUs) || 0;
        const stale = player.status === 'Playing' && player.sampledAt &&
            Math.abs(next - previous) < 250000;
        if (!stale) {
            player.positionUs = next;
            player.sampledAt = now;
        }
    }

    /** Re-reads Position for one phone player. */
    refreshPosition(busName) {
        const player = this._mpris.get(busName);
        if (!player)
            return;
        this._bus.call(
            busName,
            MPRIS_PATH,
            'org.freedesktop.DBus.Properties',
            'Get',
            new GLib.Variant('(ss)', [MPRIS_PLAYER_IFACE, 'Position']),
            new GLib.VariantType('(v)'),
            Gio.DBusCallFlags.NO_AUTO_START,
            -1,
            this._cancellable,
            (conn, res) => {
                if (this._destroyed || !this._mpris.has(busName))
                    return;
                try {
                    const [value] = conn.call_finish(res).recursiveUnpack();
                    const current = this._mpris.get(busName);
                    this._acceptPosition(current, Number(value) || 0);
                    this.emit('position');
                } catch {
                    // Player may have vanished.
                }
            }
        );
    }

    /** Seeks a phone player to an absolute position in microseconds. */
    seekMedia(busName, positionUs) {
        const player = this._mpris.get(busName);
        if (!player)
            return false;
        const target = Math.max(0, Math.round(positionUs));
        const now = GLib.get_monotonic_time();
        let current = Number(player.positionUs) || 0;
        if (player.status === 'Playing' && player.sampledAt)
            current += Math.max(0, now - player.sampledAt);
        player.positionUs = target;
        player.sampledAt = now;
        this.emit('position');
        const useSetPosition = Boolean(player.trackId);
        const method = useSetPosition ? 'SetPosition' : 'Seek';
        const signature = useSetPosition ? '(ox)' : '(x)';
        const args = useSetPosition ? [player.trackId, target] : [Math.round(target - current)];
        this._bus.call(
            busName,
            MPRIS_PATH,
            MPRIS_PLAYER_IFACE,
            method,
            new GLib.Variant(signature, args),
            null,
            Gio.DBusCallFlags.NO_AUTO_START,
            -1,
            this._cancellable,
            (conn, res) => {
                try {
                    conn.call_finish(res);
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`Isle: phone seek failed: ${e.message}`);
                }
                this.refreshPosition(busName);
            }
        );
        return true;
    }

    /** Activates a GSConnect device action through the app-level `device` wrapper. */
    activateAction(deviceId, actionName, paramType = null, paramValue = null) {
        if (!this._available || !deviceId || !actionName)
            return false;
        const spec = buildDeviceActionSpec(deviceId, actionName, paramType, paramValue);
        const target = new GLib.Variant('(ssbv)', [
            spec.deviceId,
            spec.actionName,
            spec.hasParam,
            new GLib.Variant(spec.paramType, spec.paramValue),
        ]);
        const args = new GLib.Variant('(sava{sv})', ['device', [target], {}]);
        this._bus.call(
            GSCONNECT_APP_ID,
            GSCONNECT_OBJECT_PATH,
            'org.freedesktop.Application',
            'ActivateAction',
            args,
            null,
            Gio.DBusCallFlags.NO_AUTO_START,
            -1,
            this._cancellable,
            (conn, res) => {
                try {
                    conn.call_finish(res);
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`Isle: GSConnect action ${actionName} failed: ${e.message}`);
                }
            }
        );
        return true;
    }

    _checkInitialOwner() {
        this._bus.call(
            'org.freedesktop.DBus',
            '/org/freedesktop/DBus',
            'org.freedesktop.DBus',
            'NameHasOwner',
            new GLib.Variant('(s)', [GSCONNECT_APP_ID]),
            new GLib.VariantType('(b)'),
            Gio.DBusCallFlags.NONE,
            -1,
            this._cancellable,
            (conn, res) => {
                if (this._destroyed)
                    return;
                try {
                    const [owned] = conn.call_finish(res).recursiveUnpack();
                    if (owned)
                        this._onAppeared();
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`Isle: could not check GSConnect owner: ${e.message}`);
                }
            }
        );
    }

    _onAppeared() {
        if (this._available)
            return;
        this._available = true;
        this._subscribeObjectManager();
        this._refreshDevices();
        this.emit('changed');
    }

    _onVanished() {
        if (!this._available && this._devices.size === 0)
            return;
        this._available = false;
        this._clearObjectManager();
        this._clearDevices();
        this.emit('changed');
    }

    _subscribeObjectManager() {
        this._clearObjectManager();
        this._omSubs.push(
            this._bus.signal_subscribe(
                GSCONNECT_APP_ID,
                'org.freedesktop.DBus.ObjectManager',
                'InterfacesAdded',
                GSCONNECT_OBJECT_PATH,
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    if (this._destroyed)
                        return;
                    const [objPath, ifaces] = params.recursiveUnpack();
                    if (ifaces?.[GSCONNECT_DEVICE_IFACE]) {
                        this._upsertDevice(objPath, ifaces[GSCONNECT_DEVICE_IFACE]);
                        this.emit('changed');
                    }
                }
            ),
            this._bus.signal_subscribe(
                GSCONNECT_APP_ID,
                'org.freedesktop.DBus.ObjectManager',
                'InterfacesRemoved',
                GSCONNECT_OBJECT_PATH,
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    if (this._destroyed)
                        return;
                    const [objPath, ifaces] = params.recursiveUnpack();
                    if (Array.isArray(ifaces) && ifaces.includes(GSCONNECT_DEVICE_IFACE)) {
                        this._removeDevice(objPath);
                        this.emit('changed');
                    }
                }
            )
        );
    }

    _clearObjectManager() {
        for (const id of this._omSubs)
            this._bus.signal_unsubscribe(id);
        this._omSubs = [];
    }

    _refreshDevices() {
        this._bus.call(
            GSCONNECT_APP_ID,
            GSCONNECT_OBJECT_PATH,
            'org.freedesktop.DBus.ObjectManager',
            'GetManagedObjects',
            null,
            new GLib.VariantType('(a{oa{sa{sv}}})'),
            Gio.DBusCallFlags.NO_AUTO_START,
            -1,
            this._cancellable,
            (conn, res) => {
                if (this._destroyed || !this._available)
                    return;
                try {
                    const [objects] = conn.call_finish(res).recursiveUnpack();
                    const seen = new Set();
                    for (const [objPath, ifaces] of Object.entries(objects ?? {})) {
                        if (ifaces?.[GSCONNECT_DEVICE_IFACE]) {
                            seen.add(objPath);
                            this._upsertDevice(objPath, ifaces[GSCONNECT_DEVICE_IFACE]);
                        }
                    }
                    for (const objPath of [...this._devices.keys()]) {
                        if (!seen.has(objPath))
                            this._removeDevice(objPath);
                    }
                    this.emit('changed');
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`Isle: GSConnect GetManagedObjects failed: ${e.message}`);
                }
            }
        );
    }

    _upsertDevice(objPath, props) {
        let device = this._devices.get(objPath);
        const isNew = !device;
        if (!device) {
            device = {
                path: objPath,
                id: '',
                name: 'Phone',
                type: 'phone',
                iconName: 'smartphone-symbolic',
                paired: false,
                connected: false,
                encryptionInfo: '',
                actions: new Map(),
                battery: null,
                connectivity: null,
            };
            this._devices.set(objPath, device);
        }
        this._applyDeviceProps(device, props);
        if (isNew) {
            this._watchDevice(objPath);
            this._describeDeviceActions(objPath);
        }
    }

    _applyDeviceProps(device, props) {
        if (!props)
            return;
        if (props.Id !== undefined)
            device.id = String(props.Id);
        if (props.Name !== undefined)
            device.name = String(props.Name);
        if (props.Type !== undefined)
            device.type = String(props.Type);
        if (props.IconName !== undefined)
            device.iconName = String(props.IconName);
        if (props.Paired !== undefined)
            device.paired = Boolean(props.Paired);
        if (props.Connected !== undefined)
            device.connected = Boolean(props.Connected);
        if (props.EncryptionInfo !== undefined)
            device.encryptionInfo = String(props.EncryptionInfo);
    }

    _watchDevice(objPath) {
        const subs = [
            this._bus.signal_subscribe(
                GSCONNECT_APP_ID,
                'org.freedesktop.DBus.Properties',
                'PropertiesChanged',
                objPath,
                GSCONNECT_DEVICE_IFACE,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    if (this._destroyed)
                        return;
                    const device = this._devices.get(objPath);
                    if (!device)
                        return;
                    const [, changed] = params.recursiveUnpack();
                    this._applyDeviceProps(device, changed);
                    if (changed?.Connected)
                        this._describeDeviceActions(objPath);
                    this.emit('changed');
                }
            ),
            this._bus.signal_subscribe(
                GSCONNECT_APP_ID,
                'org.gtk.Actions',
                'Changed',
                objPath,
                null,
                Gio.DBusSignalFlags.NONE,
                (_conn, _sender, _path, _iface, _signal, params) => {
                    if (this._destroyed)
                        return;
                    const device = this._devices.get(objPath);
                    if (!device)
                        return;
                    const [removals, enableChanges, stateChanges, additions] = params.recursiveUnpack();
                    for (const name of removals ?? [])
                        device.actions.delete(name);
                    for (const [name, enabled] of Object.entries(enableChanges ?? {})) {
                        const existing = device.actions.get(name) ?? {enabled: false, paramType: '', state: null};
                        existing.enabled = Boolean(enabled);
                        device.actions.set(name, existing);
                    }
                    for (const [name, state] of Object.entries(stateChanges ?? {})) {
                        const existing = device.actions.get(name) ?? {enabled: true, paramType: '', state: null};
                        existing.state = state;
                        device.actions.set(name, existing);
                    }
                    for (const [name, desc] of Object.entries(additions ?? {})) {
                        const [enabled, paramType, states] = desc;
                        device.actions.set(name, {
                            enabled: Boolean(enabled),
                            paramType: String(paramType ?? ''),
                            state: Array.isArray(states) && states.length ? states[0] : null,
                        });
                    }
                    this._syncDerivedStates(device);
                    this.emit('changed');
                }
            ),
        ];
        this._deviceSubs.set(objPath, subs);
    }

    _describeDeviceActions(objPath) {
        this._bus.call(
            GSCONNECT_APP_ID,
            objPath,
            'org.gtk.Actions',
            'DescribeAll',
            null,
            new GLib.VariantType('(a{s(bgav)})'),
            Gio.DBusCallFlags.NO_AUTO_START,
            -1,
            this._cancellable,
            (conn, res) => {
                if (this._destroyed || !this._available)
                    return;
                const device = this._devices.get(objPath);
                if (!device)
                    return;
                try {
                    const [descs] = conn.call_finish(res).recursiveUnpack();
                    device.actions.clear();
                    for (const [name, desc] of Object.entries(descs ?? {})) {
                        const [enabled, paramType, states] = desc;
                        device.actions.set(name, {
                            enabled: Boolean(enabled),
                            paramType: String(paramType ?? ''),
                            state: Array.isArray(states) && states.length ? states[0] : null,
                        });
                    }
                    this._syncDerivedStates(device);
                    this.emit('changed');
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.warn(`Isle: GSConnect DescribeAll failed: ${e.message}`);
                }
            }
        );
    }

    _syncDerivedStates(device) {
        const bat = device.actions.get('battery');
        device.battery = bat?.enabled ? parseBatteryState(bat.state) : null;
        const conn = device.actions.get('connectivityReport');
        device.connectivity = conn?.enabled ? parseConnectivityState(conn.state) : null;
    }

    _removeDevice(objPath) {
        const subs = this._deviceSubs.get(objPath);
        if (subs) {
            for (const id of subs)
                this._bus.signal_unsubscribe(id);
            this._deviceSubs.delete(objPath);
        }
        this._devices.delete(objPath);
    }

    _clearDevices() {
        for (const objPath of [...this._devices.keys()])
            this._removeDevice(objPath);
    }

    destroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;
        this.disconnectAll();
        this._cancellable.cancel();
        if (this._nameSub) {
            this._bus.signal_unsubscribe(this._nameSub);
            this._nameSub = 0;
        }
        if (this._mprisNameSub) {
            this._bus.signal_unsubscribe(this._mprisNameSub);
            this._mprisNameSub = 0;
        }
        this._clearObjectManager();
        this._clearDevices();
        this._clearMprisPlayers();
    }
}
