// Test-only helper loaded into the throwaway headless GNOME Shell by
// tools/headless-shell.sh. It is never shipped: tools/pack.sh packs
// extension/ only.
//
// It turns on unsafe mode so org.gnome.Shell.Eval answers, and installs
// globalThis.T: real input through virtual devices, actor lookup, geometry,
// screenshots, session changes, and __run(), which runs an async test body
// and writes its result to a JSON file for the Node driver (tests/ui/shell.js).
//
// Everything here is generic. What belongs to one extension (how to reach
// its objects, when it is ready, how to close its popups) lives in
// tests/ui/adapter.js, which the start script copies next to this file.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import * as Adapter from './adapter.js';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
// Virtual input must carry CLUTTER_CURRENT_TIME. Real timestamps make the
// pointer land in the wrong place.
const NOW = Clutter.CURRENT_TIME;
// ExtensionState.ACTIVE in GNOME 45 and later.
const ACTIVE = 1;

function wait(ms) {
    return new Promise(resolve => {
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        });
    });
}

function keyval(name) {
    if (typeof name === 'number')
        return name;
    const value = Clutter[`KEY_${name}`];
    if (value === undefined)
        throw new Error(`unknown key ${name}`);
    return value;
}

function walk(root, visit) {
    if (visit(root))
        return true;
    for (const child of root.get_children()) {
        if (walk(child, visit))
            return true;
    }
    return false;
}

function describeActor(actor) {
    const label = actor instanceof St.Label ? actor.text
        : actor instanceof St.Button ? actor.label ?? '' : '';
    return {
        type: actor.constructor.name,
        name: actor.name || '',
        accessible: actor.accessible_name || '',
        label: label || '',
        style: actor.style_class || '',
        reactive: actor.reactive,
    };
}

class Tester {
    constructor(uuid) {
        const seat = global.stage.context.get_backend().get_default_seat();
        this._pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._settings = null;
        this._settingsFor = null;
        Object.assign(this, {Main, Clutter, Gio, GLib, Meta, Shell, St});
        this.uuid = uuid;
        // The running GNOME Shell's major version, such as 51.
        this.shellVersion = Number(Config.PACKAGE_VERSION.split('.')[0]);
        Adapter.extend?.(this);
    }

    // ---- extension state ----

    // The extension record: state, error, metadata, stateObj.
    get extension() {
        return Main.extensionManager.lookup(this.uuid);
    }

    get active() {
        return this.extension?.state === ACTIVE;
    }

    // The extension's Extension instance (it outlives disable()).
    get ext() {
        return this.extension?.stateObj ?? null;
    }

    // A Gio.Settings for the extension's schema, or null without one.
    get settings() {
        const ext = this.ext;
        if (!ext || !this.extension.metadata['settings-schema'])
            return null;
        if (this._settingsFor !== ext) {
            this._settings = ext.getSettings();
            this._settingsFor = ext;
        }
        return this._settings;
    }

    // Whether the extension finished starting (the adapter decides what that means).
    ready() {
        return this.active && (Adapter.ready?.(this) ?? true);
    }

    // ---- geometry and lookup ----

    box(actor) {
        const [x, y] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        return {
            x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h),
            cx: Math.round(x + w / 2), cy: Math.round(y + h / 2),
        };
    }

    // Whether the actor and all its parents are shown and it is on screen.
    showing(actor) {
        if (!actor?.mapped || actor.opacity === 0)
            return false;
        const {x, y, w, h} = this.box(actor);
        return w > 0 && h > 0 && x + w > 0 && y + h > 0 &&
            x < global.stage.width && y < global.stage.height;
    }

    find(root, predicate) {
        let found = null;
        walk(root, actor => {
            if (predicate(actor)) {
                found = actor;
                return true;
            }
            return false;
        });
        return found;
    }

    findAll(root, predicate) {
        const found = [];
        walk(root, actor => {
            if (predicate(actor))
                found.push(actor);
            return false;
        });
        return found;
    }

    byName(root, name) {
        return this.find(root, a => (a.accessible_name === name || a.name === name) && a.mapped);
    }

    byLabel(root, text) {
        return this.find(root, a => a instanceof St.Label && a.text === text && a.mapped);
    }

    // The reactive ancestor of a label, such as its menu item or button.
    clickable(actor) {
        let a = actor;
        while (a && !a.reactive)
            a = a.get_parent();
        return a ?? actor;
    }

    // Everything showing under root (the whole stage by default), as a flat
    // list with depth, type, names, label and screen box. This is how to
    // find what to click when exploring an extension you did not write.
    tree(root = global.stage, {all = false, maxDepth = 40} = {}) {
        const out = [];
        const visit = (actor, depth) => {
            if (depth > maxDepth || !actor.mapped)
                return;
            const info = describeActor(actor);
            if (all || info.reactive || info.label || info.name || info.accessible)
                out.push({depth, ...info, box: this.box(actor)});
            for (const child of actor.get_children())
                visit(child, depth + 1);
        };
        visit(root, 0);
        return out;
    }

    // Top-bar buttons by role, as Main.panel.addToStatusArea registered them.
    panelRoles() {
        return Object.keys(Main.panel.statusArea);
    }

    indicator(role = Adapter.indicatorRole) {
        return role ? Main.panel.statusArea[role] ?? null : null;
    }

    // The visible items of a PopupMenu, as their labels.
    menuLabels(menu) {
        return menu._getMenuItems()
            .filter(item => item.visible)
            .map(item => item.label?.text ?? item.constructor.name);
    }

    // ---- input ----

    move(x, y) {
        this._pointer.notify_absolute_motion(NOW, x, y);
    }

    async click(x, y, button = Clutter.BUTTON_PRIMARY, count = 1) {
        this.move(x, y);
        await wait(30);
        for (let i = 0; i < count; i++) {
            this._pointer.notify_button(NOW, button, Clutter.ButtonState.PRESSED);
            this._pointer.notify_button(NOW, button, Clutter.ButtonState.RELEASED);
        }
        await wait(120);
    }

    // Waits until the actor stops moving (menus slide, popups fade in).
    async settle(actor) {
        let last = '';
        await this.waitFor(async () => {
            const now = JSON.stringify(this.box(actor));
            const still = now === last;
            last = now;
            await wait(40);
            return still;
        }, {what: 'the target to stop moving'});
    }

    async clickActor(actor, button = Clutter.BUTTON_PRIMARY, count = 1) {
        if (!this.showing(actor))
            throw new Error(`cannot click ${actor}: it is not showing`);
        await this.settle(actor);
        const {cx, cy} = this.box(actor);
        await this.click(cx, cy, button, count);
    }

    async rightClickActor(actor) {
        await this.clickActor(actor, Clutter.BUTTON_SECONDARY);
    }

    // Clicks the visible label with this text under root, through its
    // reactive parent, as a person would.
    async clickLabel(root, text, button = Clutter.BUTTON_PRIMARY) {
        const label = await this.waitFor(() => {
            const found = this.byLabel(root, text);
            return found && this.showing(found) ? found : null;
        }, {what: `a label "${text}"`});
        await this.clickActor(this.clickable(label), button);
    }

    // Opens a PanelMenu.Button's menu by clicking it. Default: the
    // adapter's indicatorRole.
    async openMenu(button = this.indicator()) {
        if (!button)
            throw new Error('no top-bar button; set indicatorRole in tests/ui/adapter.js');
        if (!button.menu.isOpen)
            await this.clickActor(button);
        await this.waitFor(() => button.menu.isOpen && button.menu.actor.mapped,
            {what: 'the menu to open'});
        await this.settle(button.menu.actor);
        return button.menu;
    }

    // Opens the Quick Settings menu (system menu) by clicking it.
    async openQuickSettings() {
        return this.openMenu(Main.panel.statusArea.quickSettings);
    }

    // Motion is spread over frames, like a hand would move.
    async drag(x1, y1, x2, y2, {steps = 12, button = Clutter.BUTTON_PRIMARY, hold = 0} = {}) {
        this.move(x1, y1);
        await wait(30);
        this._pointer.notify_button(NOW, button, Clutter.ButtonState.PRESSED);
        await wait(40 + hold);
        for (let i = 1; i <= steps; i++) {
            this.move(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps);
            await wait(16);
        }
        await wait(40);
        this._pointer.notify_button(NOW, button, Clutter.ButtonState.RELEASED);
        await wait(150);
    }

    async scroll(x, y, down = true) {
        this.move(x, y);
        this._pointer.notify_discrete_scroll(NOW,
            down ? Clutter.ScrollDirection.DOWN : Clutter.ScrollDirection.UP,
            Clutter.ScrollSource.WHEEL);
        await wait(100);
    }

    // key('b', ['Control_L']) presses a chord. Names are Clutter.KEY_* suffixes.
    async key(name, modifiers = []) {
        const mods = modifiers.map(keyval);
        for (const m of mods)
            this._keyboard.notify_keyval(NOW, m, Clutter.KeyState.PRESSED);
        this._keyboard.notify_keyval(NOW, keyval(name), Clutter.KeyState.PRESSED);
        this._keyboard.notify_keyval(NOW, keyval(name), Clutter.KeyState.RELEASED);
        for (const m of mods.toReversed())
            this._keyboard.notify_keyval(NOW, m, Clutter.KeyState.RELEASED);
        await wait(60);
    }

    // Types ASCII through the virtual keyboard (US keymap). Put other text
    // in through the clipboard and Ctrl+V.
    async type(text) {
        for (const ch of text) {
            const value = ch === '\n'
                ? Clutter.KEY_Return
                : Clutter.unicode_to_keysym(ch.codePointAt(0));
            this._keyboard.notify_keyval(NOW, value, Clutter.KeyState.PRESSED);
            this._keyboard.notify_keyval(NOW, value, Clutter.KeyState.RELEASED);
            await wait(8);
        }
        await wait(80);
    }

    // ---- timing ----

    wait(ms) {
        return wait(ms);
    }

    async waitFor(predicate, {timeout = 3000, what = 'condition'} = {}) {
        const end = Date.now() + timeout;
        for (;;) {
            const value = await predicate();
            if (value)
                return value;
            if (Date.now() > end)
                throw new Error(`timed out waiting for ${what}`);
            await wait(25);
        }
    }

    // ---- session ----

    get locked() {
        return Main.sessionMode.isLocked;
    }

    // Locks the screen as the user would. Extensions without unlock-dialog
    // in session-modes are disabled while locked.
    async lock() {
        Main.screenShield.lock(false);
        await this.waitFor(() => Main.sessionMode.isLocked, {timeout: 10000, what: 'the screen to lock'});
        await wait(300);
        // A fresh lock shows a black curtain until the user moves; wake it
        // so a screenshot shows the lock screen (the clock, not the
        // password prompt with the machine's real account on it).
        Main.screenShield._wakeUpScreen?.();
        await wait(1200);
    }

    async unlock() {
        Main.screenShield.deactivate(false);
        await this.waitFor(() => !Main.sessionMode.isLocked, {timeout: 10000, what: 'the screen to unlock'});
        await wait(500);
    }

    // What an extension can leave behind after disable(): actors, top-bar
    // buttons, keybindings, quick settings items, notification sources.
    // Compare one taken while disabled with one taken after an
    // enable/disable cycle.
    snapshot() {
        const qs = Main.panel.statusArea.quickSettings;
        return {
            stageActors: this.findAll(global.stage, () => true).length,
            uiGroupChildren: Main.layoutManager.uiGroup.get_n_children(),
            panelRoles: this.panelRoles().sort(),
            keybindings: Object.keys(Main.wm._allowedKeybindings ?? {}).sort(),
            quickSettingsItems: qs?.menu?._grid?.get_n_children?.() ?? null,
            quickSettingsIndicators: qs?._indicators?.get_n_children?.() ?? null,
            messageSources: Main.messageTray.getSources().length,
            windows: global.get_window_actors().length,
        };
    }

    // ---- screen ----

    shot(path) {
        return new Promise((resolve, reject) => {
            const file = Gio.File.new_for_path(path);
            const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
            new Shell.Screenshot().screenshot(false, stream, (shooter, res) => {
                try {
                    shooter.screenshot_finish(res);
                    stream.close(null);
                    resolve(path);
                } catch (error) {
                    reject(error);
                }
            });
        });
    }

    // Puts the Shell back to a quiet desktop: unlocked, no overview, menus,
    // notifications or windows, the pointer parked in a corner.
    async quiet() {
        if (Main.sessionMode.isLocked)
            await this.unlock();
        Main.overview.hide();
        Main.messageTray.getSources().forEach(source => source.destroy());
        for (const role of this.panelRoles())
            Main.panel.statusArea[role]?.menu?.close?.();
        for (const actor of global.get_window_actors())
            actor.meta_window.delete(global.get_current_time());
        global.stage.set_key_focus(null);
        this.move(global.stage.width - 1, global.stage.height - 1);
        // The headless shell starts in the overview, which animates out.
        await this.waitFor(() => !Main.overview.visible && !Main.overview.animationInProgress,
            {what: 'the overview to close'});
        await Adapter.quiet?.(this);
        if (this.extension?.state === ACTIVE)
            await this.waitFor(() => this.ready(), {timeout: 10000, what: 'the extension to be ready'});
        await wait(250);
    }
}

function writeResult(path, result) {
    const json = JSON.stringify(result, (_key, value) =>
        value instanceof GLib.Error || value instanceof Error ? String(value) : value);
    GLib.file_set_contents(path, json);
}

export default class HeadlessHelper extends Extension {
    enable() {
        // The uuid under test is written next to this file by the start script.
        const [, bytes] = this.dir.get_child('target-uuid').load_contents(null);
        const uuid = new TextDecoder().decode(bytes).trim();
        // Eval over D-Bus only answers in unsafe mode.
        global.context.unsafe_mode = true;
        globalThis.Main = Main;
        globalThis.T = new Tester(uuid);
        globalThis.__run = (src, out) => {
            let body;
            try {
                body = new AsyncFunction('T', src);
            } catch (error) {
                writeResult(out, {ok: false, error: `${error.name}: ${error.message}`, stack: ''});
                return 'started';
            }
            body(globalThis.T).then(
                value => writeResult(out, {ok: true, value: value ?? null}),
                error => writeResult(out, {
                    ok: false,
                    error: `${error?.name ?? 'Error'}: ${error?.message ?? error}`,
                    stack: error?.stack ?? '',
                }));
            return 'started';
        };
    }

    disable() {
        delete globalThis.T;
        delete globalThis.__run;
    }
}
