import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const SKIN_TONES = ['Default', 'Light', 'Medium-light', 'Medium', 'Medium-dark', 'Dark'];
const POSITIONS = [
    ['caret', 'Next to the text cursor'],
    ['pointer', 'Next to the mouse pointer'],
    ['center', 'Center of the screen'],
];
const GIF_PROVIDERS = [
    ['klipy', 'KLIPY', 'https://partner.klipy.com/'],
    ['giphy', 'GIPHY', 'https://developers.giphy.com/dashboard/'],
];
const GIF_FILTERS = [
    ['off', 'Off'],
    ['low', 'Low'],
    ['medium', 'Medium'],
    ['high', 'Strict'],
];
const GIF_PASTE = [
    ['link', 'Link'],
    ['image', 'GIF image'],
];

function acceleratorLabel(accels) {
    if (accels.length === 0)
        return 'Disabled';
    return accels.map(a => {
        const [ok, key, mods] = Gtk.accelerator_parse(a);
        return ok ? Gtk.accelerator_get_label(key, mods) : a;
    }).join(', ');
}

/** A row that records a new shortcut when activated. */
const ShortcutRow = GObject.registerClass(
class ShortcutRow extends Adw.ActionRow {
    _init(settings, key, title) {
        super._init({title, activatable: true});
        this._settings = settings;
        this._key = key;
        this._label = new Gtk.ShortcutLabel({
            disabled_text: 'Disabled',
            valign: Gtk.Align.CENTER,
        });
        this.add_suffix(this._label);
        const reset = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Reset to default',
            css_classes: ['flat'],
        });
        reset.connect('clicked', () => this._settings.reset(this._key));
        this.add_suffix(reset);
        this._sync();
        this._changedId = settings.connect(`changed::${key}`, () => this._sync());
        this.connect('destroy', () => settings.disconnect(this._changedId));
        this.connect('activated', () => this._capture());
    }

    _sync() {
        const accels = this._settings.get_strv(this._key);
        this._label.accelerator = accels[0] ?? '';
        this.subtitle = accels.length > 1 ? `Also ${acceleratorLabel(accels.slice(1))}` : '';
    }

    _capture() {
        const dialog = new Adw.AlertDialog({
            heading: this.title,
            body: 'Press the new shortcut, Escape to cancel, or Backspace to disable it.',
        });
        dialog.add_response('cancel', 'Cancel');
        const controller = new Gtk.EventControllerKey();
        controller.connect('key-pressed', (_c, keyval, keycode, state) => {
            let mask = state & Gtk.accelerator_get_default_mod_mask();
            mask &= ~Gdk.ModifierType.LOCK_MASK;
            if (mask === 0 && keyval === Gdk.KEY_Escape) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            if (mask === 0 && keyval === Gdk.KEY_BackSpace) {
                this._settings.set_strv(this._key, []);
                dialog.close();
                return Gdk.EVENT_STOP;
            }
            if (!Gtk.accelerator_valid(keyval, mask) || mask === 0)
                return Gdk.EVENT_STOP;
            this._settings.set_strv(this._key, [Gtk.accelerator_name_with_keycode(null, keyval, keycode, mask)]);
            dialog.close();
            return Gdk.EVENT_STOP;
        });
        dialog.add_controller(controller);
        dialog.present(this.get_root());
    }
});

export default class ClipboardEmojiPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(620, 720);
        window.add(this._clipboardPage(settings));
        window.add(this._emojiPage(settings));
        window.add(this._gifPage(settings));
    }

    /** A combo row bound to a string key with fixed choices. */
    _choiceRow(settings, key, title, choices, subtitle = '') {
        const row = new Adw.ComboRow({title, subtitle, model: Gtk.StringList.new(choices.map(c => c[1]))});
        const sync = () => {
            row.selected = Math.max(0, choices.findIndex(c => c[0] === settings.get_string(key)));
        };
        sync();
        const id = settings.connect(`changed::${key}`, sync);
        row.connect('destroy', () => settings.disconnect(id));
        row.connect('notify::selected', () => {
            if (choices[row.selected][0] !== settings.get_string(key))
                settings.set_string(key, choices[row.selected][0]);
        });
        return row;
    }

    _gifPage(settings) {
        const page = new Adw.PreferencesPage({title: 'GIF', icon_name: 'image-x-generic-symbolic'});

        const service = new Adw.PreferencesGroup({
            title: 'GIF search',
            description: 'The GIF tab is the only part of this extension that uses the internet. ' +
                'When it is on, opening the tab and typing in its search box sends your search words, ' +
                'language and IP address to the service below. Tenor, which Windows uses, closed its API in 2026.',
        });
        service.add(this._switch(settings, 'gif-enabled', 'Search GIFs online'));
        service.add(this._choiceRow(settings, 'gif-provider', 'Service', GIF_PROVIDERS));

        const keyRow = new Adw.PasswordEntryRow({show_apply_button: true});
        const link = new Gtk.LinkButton({valign: Gtk.Align.CENTER, label: 'Get a free key'});
        keyRow.add_suffix(link);
        const syncKey = () => {
            const [id, name, url] = GIF_PROVIDERS.find(p => p[0] === settings.get_string('gif-provider')) ?? GIF_PROVIDERS[0];
            keyRow.title = `${name} API key`;
            keyRow.text = settings.get_string(`gif-api-key-${id}`);
            link.uri = url;
        };
        syncKey();
        keyRow.connect('apply', () => {
            settings.set_string(`gif-api-key-${settings.get_string('gif-provider')}`, keyRow.text.trim());
        });
        const providerId = settings.connect('changed::gif-provider', syncKey);
        keyRow.connect('destroy', () => settings.disconnect(providerId));
        service.add(keyRow);
        settings.bind('gif-enabled', keyRow, 'sensitive', Gio.SettingsBindFlags.GET);
        page.add(service);

        const behaviour = new Adw.PreferencesGroup({title: 'Results and pasting'});
        behaviour.add(this._choiceRow(settings, 'gif-content-filter', 'Content filter', GIF_FILTERS,
            'Hide GIFs that are not suitable for everyone'));
        behaviour.add(this._choiceRow(settings, 'gif-paste-mode', 'Paste as', GIF_PASTE,
            'Chat apps show a link as a GIF. Not every app accepts pasted images.'));
        page.add(behaviour);
        return page;
    }

    _switch(settings, key, title, subtitle = '') {
        const row = new Adw.SwitchRow({title, subtitle});
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _clipboardPage(settings) {
        const page = new Adw.PreferencesPage({title: 'Clipboard', icon_name: 'edit-paste-symbolic'});

        const history = new Adw.PreferencesGroup({
            title: 'Clipboard history',
            description: 'Save multiple items to the clipboard to use later. Press the shortcut to view your history and paste from it.',
        });
        history.add(this._switch(settings, 'history-enabled', 'Clipboard history'));
        const size = new Adw.SpinRow({
            title: 'Items to keep',
            subtitle: 'Pinned items do not count and are never removed',
            adjustment: new Gtk.Adjustment({lower: 5, upper: 200, step_increment: 1, page_increment: 5}),
        });
        settings.bind('history-size', size, 'value', Gio.SettingsBindFlags.DEFAULT);
        history.add(size);
        const maxSize = new Adw.SpinRow({
            title: 'Largest item (MB)',
            subtitle: 'Bigger text or images are not saved',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 64, step_increment: 1, page_increment: 4}),
        });
        settings.bind('max-item-size', maxSize, 'value', Gio.SettingsBindFlags.DEFAULT);
        history.add(maxSize);
        history.add(this._switch(settings, 'keep-after-restart', 'Keep history after restart',
            'Windows keeps only pinned items when the computer restarts'));
        history.add(this._switch(settings, 'auto-paste', 'Paste automatically',
            'Choosing an item pastes it into the app you were using'));
        history.add(this._switch(settings, 'ignore-secrets', 'Ignore passwords',
            'Skip content that password managers mark as secret'));
        page.add(history);

        const clear = new Adw.PreferencesGroup({title: 'Clear clipboard data'});
        const clearRow = new Adw.ActionRow({
            title: 'Clear everything except pinned items',
        });
        const clearButton = new Gtk.Button({label: 'Clear', valign: Gtk.Align.CENTER, css_classes: ['destructive-action']});
        clearButton.connect('clicked', () => {
            settings.set_int('clear-request', settings.get_int('clear-request') + 1);
            clearButton.label = 'Cleared';
            clearButton.sensitive = false;
        });
        clearRow.add_suffix(clearButton);
        clear.add(clearRow);
        page.add(clear);

        const keys = new Adw.PreferencesGroup({title: 'Shortcuts'});
        keys.add(new ShortcutRow(settings, 'clipboard-shortcut', 'Open clipboard history'));
        keys.add(new ShortcutRow(settings, 'emoji-shortcut', 'Open emoji panel'));
        keys.add(this._switch(settings, 'free-conflicting-shortcuts', 'Take over Super+V',
            'GNOME uses Super+V for the notification list. It gets it back when this extension is off.'));
        page.add(keys);

        const look = new Adw.PreferencesGroup({title: 'Panel'});
        const position = new Adw.ComboRow({
            title: 'Open the panel',
            model: Gtk.StringList.new(POSITIONS.map(p => p[1])),
        });
        const syncPosition = () => {
            position.selected = Math.max(0, POSITIONS.findIndex(p => p[0] === settings.get_string('position')));
        };
        syncPosition();
        position.connect('notify::selected', () => settings.set_string('position', POSITIONS[position.selected][0]));
        look.add(position);
        look.add(this._switch(settings, 'show-indicator', 'Show icon in the top bar'));
        page.add(look);
        return page;
    }

    _emojiPage(settings) {
        const page = new Adw.PreferencesPage({title: 'Emoji', icon_name: 'face-smile-symbolic'});
        const group = new Adw.PreferencesGroup({title: 'Emoji, kaomoji and symbols'});
        const tone = new Adw.ComboRow({
            title: 'Skin tone',
            model: Gtk.StringList.new(SKIN_TONES),
        });
        tone.selected = settings.get_int('skin-tone');
        tone.connect('notify::selected', () => settings.set_int('skin-tone', tone.selected));
        group.add(tone);
        group.add(this._switch(settings, 'keep-open-after-emoji', 'Keep the panel open',
            'Insert several emoji in a row; press Escape or click elsewhere to close'));
        const recent = new Adw.ActionRow({title: 'Most recently used'});
        const clearRecent = new Gtk.Button({label: 'Clear', valign: Gtk.Align.CENTER});
        clearRecent.connect('clicked', () => {
            ['recent-emoji', 'recent-kaomoji', 'recent-symbols'].forEach(k => settings.reset(k));
        });
        recent.add_suffix(clearRecent);
        group.add(recent);
        page.add(group);
        return page;
    }
}
