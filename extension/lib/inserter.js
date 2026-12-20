import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Terminals paste with Shift+Ctrl+V.
const TERMINALS = [
    'gnome-terminal', 'org.gnome.terminal', 'org.gnome.ptyxis', 'ptyxis', 'org.gnome.console', 'kgx',
    'kitty', 'alacritty', 'foot', 'footclient', 'org.wezfurlong.wezterm', 'wezterm', 'tilix',
    'com.gexperts.tilix', 'konsole', 'org.kde.konsole', 'xterm', 'uxterm', 'terminator', 'xfce4-terminal',
    'com.mitchellh.ghostty', 'ghostty', 'blackbox', 'com.raggesilver.blackbox', 'contour', 'rio',
];

const FOCUS_SETTLE_MS = 40;
const IM_FOCUS_WAIT_MS = 350;
const POLL_MS = 25;
// Upper bound on waiting for the frame that flushes committed text.
const COMMIT_FLUSH_MAX_MS = 100;

/** Puts text into the focused application, either through the input method or Ctrl+V. */
export class Inserter {
    constructor(monitor) {
        this._monitor = monitor;
        const seat = global.stage.context.get_backend().get_default_seat();
        this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._clipboard = St.Clipboard.get_default();
        this._sources = new Set();
    }

    _delay(ms) {
        return new Promise(resolve => {
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                this._sources.delete(id);
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            this._sources.add(id);
        });
    }

    /**
     * Mutter batches input method text and sends it to the app on the next
     * frame. If keyboard focus leaves the app before then (the panel taking
     * its grab back), the app only gets the text when it is focused again,
     * i.e. after the panel closes. Wait for that frame, with a cap in case
     * the stage is not painting.
     */
    _waitForFlush() {
        return new Promise(resolve => {
            let paintId = 0;
            const done = () => {
                if (paintId)
                    global.stage.disconnect(paintId);
                paintId = 0;
                resolve();
            };
            paintId = global.stage.connect('after-paint', () => {
                // Let the frame finish, then carry on.
                this._delay(0).then(done);
                global.stage.disconnect(paintId);
                paintId = 0;
            });
            global.stage.queue_redraw();
            this._delay(COMMIT_FLUSH_MAX_MS).then(done);
        });
    }

    _isTerminal() {
        const win = global.display.focus_window;
        if (!win)
            return false;
        const ids = [win.get_wm_class(), win.get_wm_class_instance(), win.get_gtk_application_id(), win.get_sandboxed_app_id()]
            .filter(Boolean).map(s => s.toLowerCase());
        return ids.some(id => TERMINALS.includes(id));
    }

    _key(keyval, pressed) {
        this._keyboard.notify_keyval(GLib.get_monotonic_time(), keyval,
            pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    }

    /** Send Ctrl+V (or Shift+Ctrl+V in terminals) to the focused window. */
    async sendPaste() {
        await this._delay(FOCUS_SETTLE_MS);
        if (!global.display.focus_window)
            return;
        const terminal = this._isTerminal();
        this._key(Clutter.KEY_Control_L, true);
        if (terminal)
            this._key(Clutter.KEY_Shift_L, true);
        this._key(Clutter.KEY_v, true);
        this._key(Clutter.KEY_v, false);
        if (terminal)
            this._key(Clutter.KEY_Shift_L, false);
        this._key(Clutter.KEY_Control_L, false);
    }

    /**
     * Type text into the focused app without touching the clipboard, like the
     * Windows emoji panel. Falls back to a clipboard paste when the app has no
     * input method focus (X11 apps), then restores the previous clipboard.
     */
    async typeText(text, restore) {
        let waited = 0;
        while (!Main.inputMethod.currentFocus && waited < IM_FOCUS_WAIT_MS) {
            await this._delay(POLL_MS);
            waited += POLL_MS;
        }
        if (Main.inputMethod.currentFocus) {
            Main.inputMethod.commit(text);
            await this._waitForFlush();
            return;
        }
        if (!global.display.focus_window)
            return;
        this._monitor.ignoreNextChange();
        this._clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
        await this.sendPaste();
        await this._delay(400);
        restore?.();
    }

    destroy() {
        for (const id of this._sources)
            GLib.Source.remove(id);
        this._sources.clear();
        // Every key press is released in the same call that sends it, so the
        // virtual device never holds a key here and can simply be dropped.
        this._keyboard = null;
        this._clipboard = null;
        this._monitor = null;
    }
}
