import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {ClipboardStore} from './lib/store.js';
import {ClipboardMonitor} from './lib/monitor.js';
import {Inserter} from './lib/inserter.js';
import {Panel, RECENT_KEYS} from './lib/panel.js';
import {loadData} from './lib/data.js';
import {GifClient} from './lib/gif.js';

const RECENT_LIMIT = 32;
const SHELL_KEYBINDINGS = 'org.gnome.shell.keybindings';
const MESSAGE_TRAY_KEY = 'toggle-message-tray';
const KEYBINDING_MODES = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP;

export default class ClipboardEmojiExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._shellKeybindings = new Gio.Settings({schema_id: SHELL_KEYBINDINGS});
        this._store = new ClipboardStore(this.uuid, this._settings);
        this._monitor = new ClipboardMonitor(this._store, this._settings);
        this._inserter = new Inserter(this._monitor);
        this._clipboard = St.Clipboard.get_default();
        this._panel = null;
        this._gifClient = null;
        this._cancellable = new Gio.Cancellable();
        this._dataPromise = null;

        this._settingsIds = [
            this._settings.connect('changed::history-enabled', () => {
                // Turning history off on Windows clears it, pinned items stay.
                if (!this._settings.get_boolean('history-enabled'))
                    this._store.clearUnpinned();
            }),
            this._settings.connect('changed::clear-request', () => this._store.clearUnpinned()),
            this._settings.connect('changed::history-size', () => this._store.applyLimit()),
            this._settings.connect('changed::show-indicator', () => this._syncIndicator()),
            this._settings.connect('changed::clipboard-shortcut', () => this._rebind()),
            this._settings.connect('changed::emoji-shortcut', () => this._rebind()),
            this._settings.connect('changed::free-conflicting-shortcuts', () => this._rebind()),
        ];

        this._bindKeys();
        this._syncIndicator();
    }

    disable() {
        this._unbindKeys();
        this._settingsIds.forEach(id => this._settings.disconnect(id));
        this._settingsIds = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._panel?.destroy();
        this._panel = null;
        this._gifClient?.destroy();
        this._gifClient = null;
        this._cancellable.cancel();
        this._cancellable = null;
        this._dataPromise = null;
        this._inserter.destroy();
        this._inserter = null;
        this._monitor.destroy();
        this._monitor = null;
        this._store.destroy();
        this._store = null;
        this._clipboard = null;
        this._shellKeybindings = null;
        this._settings = null;
    }

    /* Keybindings ---------------------------------------------------------- */

    _bindKeys() {
        if (this._settings.get_boolean('free-conflicting-shortcuts'))
            this._freeShortcuts();
        Main.wm.addKeybinding('clipboard-shortcut', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            KEYBINDING_MODES, () => this._toggle('clipboard'));
        Main.wm.addKeybinding('emoji-shortcut', this._settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            KEYBINDING_MODES, () => this._toggle('emoji'));
    }

    _unbindKeys() {
        Main.wm.removeKeybinding('clipboard-shortcut');
        Main.wm.removeKeybinding('emoji-shortcut');
        this._restoreShortcuts();
    }

    _rebind() {
        this._unbindKeys();
        this._bindKeys();
    }

    _ourAccelerators() {
        return new Set([
            ...this._settings.get_strv('clipboard-shortcut'),
            ...this._settings.get_strv('emoji-shortcut'),
        ].map(a => a.toLowerCase()));
    }

    /** GNOME binds Super+V to the notification list; lend it to us while enabled. */
    _freeShortcuts() {
        const ours = this._ourAccelerators();
        const current = this._shellKeybindings.get_strv(MESSAGE_TRAY_KEY);
        const taken = current.filter(a => ours.has(a.toLowerCase()));
        if (taken.length === 0)
            return;
        const freed = new Set([...this._settings.get_strv('freed-shortcuts'), ...taken]);
        this._settings.set_strv('freed-shortcuts', [...freed]);
        this._shellKeybindings.set_strv(MESSAGE_TRAY_KEY, current.filter(a => !ours.has(a.toLowerCase())));
    }

    _restoreShortcuts() {
        const freed = this._settings.get_strv('freed-shortcuts');
        if (freed.length === 0)
            return;
        const current = this._shellKeybindings.get_strv(MESSAGE_TRAY_KEY);
        const missing = freed.filter(a => !current.some(c => c.toLowerCase() === a.toLowerCase()));
        this._shellKeybindings.set_strv(MESSAGE_TRAY_KEY, [...missing, ...current]);
        this._settings.set_strv('freed-shortcuts', []);
    }

    /* Indicator ------------------------------------------------------------ */

    _syncIndicator() {
        const show = this._settings.get_boolean('show-indicator');
        if (show && !this._indicator) {
            this._indicator = new PanelMenu.Button(0.5, this.metadata.name, true);
            this._indicator.add_child(new St.Icon({icon_name: 'edit-paste-symbolic', style_class: 'system-status-icon'}));
            const click = new Clutter.ClickGesture();
            click.connect('recognize', () => this._openFromIndicator());
            this._indicator.add_action(click);
            Main.panel.addToStatusArea(this.uuid, this._indicator);
        } else if (!show && this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
    }

    async _openFromIndicator() {
        const [x, y] = this._indicator.get_transformed_position();
        const [, height] = this._indicator.get_transformed_size();
        const panel = await this._ensurePanel();
        panel?.open('clipboard', {x, y, width: 0, height});
    }

    /* Panel ---------------------------------------------------------------- */

    /**
     * The panel is built on first use, once the emoji tables are read.
     * Resolves to null when the extension was turned off meanwhile.
     */
    async _ensurePanel() {
        if (this._panel)
            return this._panel;
        this._dataPromise ??= loadData(this.path, this._cancellable);
        const cancellable = this._cancellable;
        let data;
        try {
            data = await this._dataPromise;
        } catch (e) {
            if (!cancellable.is_cancelled())
                console.error(`clipboard-emoji: could not read emoji data: ${e.message}`);
            return null;
        }
        if (cancellable.is_cancelled())
            return null;
        if (!this._panel) {
            this._panel = new Panel({
                settings: this._settings,
                store: this._store,
                data,
                onPaste: item => this._pasteItem(item),
                onInsert: (text, kind) => this._insertText(text, kind),
                getGifClient: create => this._getGifClient(create),
                onGif: gif => this._insertGif(gif),
                openPreferences: () => {
                    this._panel.close();
                    this.openPreferences();
                },
            });
            Main.layoutManager.uiGroup.add_child(this._panel);
        }
        return this._panel;
    }

    _anchor() {
        const position = this._settings.get_string('position');
        if (position === 'center')
            return null;
        const win = global.display.focus_window;
        // Shell keeps the last caret rectangle reported through the input method.
        const caret = Main.inputMethod._cursorRect;
        if (position === 'caret' && win && Main.inputMethod.currentFocus && caret) {
            const frame = win.get_frame_rect();
            const inside = caret.x >= frame.x && caret.x <= frame.x + frame.width &&
                caret.y >= frame.y && caret.y <= frame.y + frame.height;
            if (inside)
                return {...caret};
        }
        const [x, y] = global.get_pointer();
        return {x, y, width: 0, height: 0};
    }

    async _toggle(tab) {
        // Where the caret or pointer is now, not after the first panel is built.
        const anchor = this._anchor();
        const panel = await this._ensurePanel();
        if (!panel)
            return;
        if (panel.isOpen) {
            if (panel.activeTab === tab)
                panel.close();
            else
                panel.showTab(tab);
            return;
        }
        panel.open(tab, anchor);
    }

    _pasteItem(item) {
        this._panel.close();
        const finish = () => {
            this._store.touch(item);
            if (this._settings.get_boolean('auto-paste'))
                this._inserter.sendPaste();
        };
        if (item.kind === 'text') {
            this._monitor.ignoreNextChange();
            this._clipboard.set_text(St.ClipboardType.CLIPBOARD, item.text);
            finish();
        } else if (item.kind === 'files') {
            // One mimetype per source is all St offers; uri-list is read by
            // file managers, browsers and toolkits alike.
            const list = `${item.uris.join('\r\n')}\r\n`;
            this._monitor.ignoreNextChange();
            this._clipboard.set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list',
                new GLib.Bytes(new TextEncoder().encode(list)));
            finish();
        } else {
            this._store.loadImageBytes(item, bytes => {
                if (!bytes || !this._store)
                    return;
                this._monitor.ignoreNextChange();
                this._clipboard.set_content(St.ClipboardType.CLIPBOARD, item.mime, bytes);
                finish();
            });
        }
    }

    /** The GIF client exists only once the GIF tab has been used with GIFs turned on. */
    _getGifClient(create) {
        if (!this._gifClient && create)
            this._gifClient = new GifClient(this.uuid, this._settings);
        return this._gifClient;
    }

    /** Put the GIF (or its link) on the clipboard and paste it, as Windows does. */
    async _insertGif(gif) {
        this._panel.close();
        const client = this._gifClient;
        let bytes = null;
        if (this._settings.get_string('gif-paste-mode') === 'image') {
            try {
                bytes = await client.loadBytes(gif.full.url);
            } catch (e) {
                // Offline or cancelled: paste the link instead.
                console.warn(`clipboard-emoji: could not download GIF: ${e.message}`);
            }
        }
        if (!this._monitor)
            return;
        this._monitor.ignoreNextChange();
        if (bytes)
            this._clipboard.set_content(St.ClipboardType.CLIPBOARD, 'image/gif', bytes);
        else
            this._clipboard.set_text(St.ClipboardType.CLIPBOARD, gif.full.url);
        if (this._settings.get_boolean('auto-paste'))
            this._inserter.sendPaste();
    }

    _addRecent(kind, text) {
        const key = RECENT_KEYS[kind];
        if (!key)
            return;
        const list = this._settings.get_strv(key).filter(t => t !== text);
        list.unshift(text);
        this._settings.set_strv(key, list.slice(0, RECENT_LIMIT));
    }

    async _insertText(text, kind) {
        this._addRecent(kind, text);
        const keepOpen = this._settings.get_boolean('keep-open-after-emoji');
        const panel = this._panel;
        if (keepOpen)
            panel.suspendGrab();
        else
            panel.close();

        // If the app cannot take input method text, the clipboard is borrowed;
        // put the latest history item back afterwards.
        const previous = this._store.items[0];
        const restore = () => {
            if (previous?.kind === 'text' && this._monitor) {
                this._monitor.ignoreNextChange();
                this._clipboard.set_text(St.ClipboardType.CLIPBOARD, previous.text);
            }
        };
        await this._inserter.typeText(text, restore);
        if (keepOpen && this._panel === panel && panel.isOpen)
            panel.resumeGrab();
    }
}
