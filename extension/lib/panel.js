import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ClipboardPage, GridPage, RecentPage} from './pages.js';
import {GifPage} from './gifPage.js';

const GAP = 6;

const TABS = [
    {id: 'recent', icon: 'document-open-recent-symbolic', name: 'Most recently used'},
    {id: 'emoji', label: '😀', name: 'Emoji'},
    {id: 'gif', label: 'GIF', name: 'GIF'},
    {id: 'kaomoji', label: ';-)', name: 'Kaomoji'},
    {id: 'symbols', label: 'Ω', name: 'Symbols'},
    {id: 'clipboard', icon: 'edit-paste-symbolic', name: 'Clipboard history'},
];

const RECENT_KEYS = {
    emoji: 'recent-emoji',
    kaomoji: 'recent-kaomoji',
    symbols: 'recent-symbols',
};

/**
 * Full-stage transparent backdrop holding the Windows 11 style panel.
 * Clicking the backdrop or pressing Escape closes it.
 */
export const Panel = GObject.registerClass({
    Signals: {'closed': {}},
}, class ClipboardEmojiPanel extends St.Widget {
    _init({settings, store, data, onPaste, onInsert, getGifClient, onGif, openPreferences}) {
        super._init({reactive: true, visible: false, x: 0, y: 0});
        this.add_constraint(new Clutter.BindConstraint({
            source: global.stage,
            coordinate: Clutter.BindCoordinate.ALL,
        }));
        this._settings = settings;
        this._grab = null;
        this._activeTab = null;
        this._returnFocus = null;

        this._box = new St.BoxLayout({
            style_class: 'ce-panel',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });
        this.add_child(this._box);

        // Tab bar
        this._tabBar = new St.BoxLayout({style_class: 'ce-tab-bar'});
        this._tabButtons = new Map();
        for (const tab of TABS) {
            const button = new St.Button({
                style_class: 'ce-tab',
                can_focus: true,
                track_hover: true,
                accessible_name: tab.name,
            });
            if (tab.icon)
                button.child = new St.Icon({icon_name: tab.icon, icon_size: 16});
            else
                button.label = tab.label;
            button.connect('clicked', () => this.showTab(tab.id, {focus: false}));
            this._tabBar.add_child(button);
            this._tabButtons.set(tab.id, button);
        }
        this._box.add_child(this._tabBar);

        // Search
        this._search = new St.Entry({
            style_class: 'ce-search',
            hint_text: 'Search',
            can_focus: true,
            x_expand: true,
            primary_icon: new St.Icon({icon_name: 'edit-find-symbolic', style_class: 'ce-search-icon'}),
        });
        this._search.clutter_text.connect('text-changed', () => this._onSearchChanged());
        this._search.clutter_text.connect('activate', () => this._activePage().focusFirst());
        this._box.add_child(this._search);

        // Pages
        const insert = kind => text => onInsert(text, kind);
        this._pages = new Map([
            ['recent', new RecentPage({
                settings,
                onActivate: (text, key) => onInsert(text, Object.keys(RECENT_KEYS).find(k => RECENT_KEYS[k] === key)),
            })],
            ['emoji', new GridPage({
                kind: 'emoji', categories: data.emoji.categories, columns: 8, buttonStyle: 'ce-emoji',
                settings, withSkinTone: true, onActivate: insert('emoji'),
            })],
            ['gif', new GifPage({
                settings, getClient: getGifClient, onActivate: onGif, openPreferences,
                onSearchHintChanged: () => this._syncSearchHint(),
            })],
            ['kaomoji', new GridPage({
                kind: 'kaomoji', categories: data.kaomoji.categories, columns: 3, buttonStyle: 'ce-kaomoji',
                settings, onActivate: insert('kaomoji'),
            })],
            ['symbols', new GridPage({
                kind: 'symbols', categories: data.symbols.categories, columns: 8, buttonStyle: 'ce-symbol',
                settings, onActivate: insert('symbols'),
            })],
            ['clipboard', new ClipboardPage({store, settings, onPaste})],
        ]);
        this._stack = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        for (const page of this._pages.values()) {
            page.actor.hide();
            this._stack.add_child(page.actor);
        }
        this._box.add_child(this._stack);

        // Click outside closes.
        const outside = new Clutter.LongPressGesture({long_press_duration_ms: 0});
        outside.connect('may-recognize', () => {
            const {x, y} = outside.get_coords_abs();
            const actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            return !actor || !this._box.contains(actor);
        });
        outside.connect('recognize', () => this.close());
        this.add_action(outside);

        const keys = new Clutter.KeyController();
        keys.connect('key-press', controller => this._onKeyPress(controller));
        this.add_action(keys);
    }

    get isOpen() {
        return this.visible;
    }

    get activeTab() {
        return this._activeTab;
    }

    _activePage() {
        return this._pages.get(this._activeTab);
    }

    showTab(id, {focus = true} = {}) {
        if (this._activeTab !== id) {
            this._pages.get(this._activeTab)?.actor.hide();
            this._tabButtons.get(this._activeTab)?.remove_style_class_name('checked');
            this._activeTab = id;
            this._tabButtons.get(id).add_style_class_name('checked');
        }
        const page = this._activePage();
        page.actor.show();
        this._syncSearchHint();
        page.onShow();
        page.setSearch(this._search.text);
        if (focus && !page.focusFirst())
            this._search.grab_key_focus();
    }

    _syncSearchHint() {
        this._search.hint_text = this._activePage().searchHint ?? 'Search';
    }

    _onSearchChanged() {
        const text = this._search.text;
        // Typing on the clipboard or recent tab searches emoji, as on Windows.
        if (text && (this._activeTab === 'clipboard' || this._activeTab === 'recent'))
            this.showTab('emoji', {focus: false});
        else
            this._activePage().setSearch(text);
    }

    _onKeyPress(controller) {
        const [, symbol] = controller.get_key();
        const [, pressed] = controller.get_state();
        const focus = global.stage.get_key_focus();

        if (symbol === Clutter.KEY_Escape) {
            if (this._search.text) {
                this._search.text = '';
                this._search.grab_key_focus();
            } else {
                this.close();
            }
            return Clutter.EVENT_STOP;
        }

        const directions = {
            [Clutter.KEY_Up]: St.DirectionType.UP,
            [Clutter.KEY_Down]: St.DirectionType.DOWN,
            [Clutter.KEY_Left]: St.DirectionType.LEFT,
            [Clutter.KEY_Right]: St.DirectionType.RIGHT,
        };
        if (symbol in directions) {
            if (!focus || !this._box.contains(focus)) {
                this._activePage().focusFirst();
                return Clutter.EVENT_STOP;
            }
            this._box.navigate_focus(focus, directions[symbol], false);
            return Clutter.EVENT_STOP;
        }

        if (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab) {
            const backward = symbol === Clutter.KEY_ISO_Left_Tab || (pressed & Clutter.ModifierType.SHIFT_MASK);
            this._box.navigate_focus(focus,
                backward ? St.DirectionType.TAB_BACKWARD : St.DirectionType.TAB_FORWARD, true);
            return Clutter.EVENT_STOP;
        }

        // Typing anywhere in the panel goes to the search box.
        const modifiers = Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK |
            Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD4_MASK;
        const unicode = Clutter.keysym_to_unicode(symbol);
        if (focus !== this._search.clutter_text && unicode > 0x20 && !(pressed & modifiers)) {
            this._search.grab_key_focus();
            this._search.clutter_text.insert_text(String.fromCodePoint(unicode), -1);
            return Clutter.EVENT_STOP;
        }
        if (focus !== this._search.clutter_text && symbol === Clutter.KEY_BackSpace && this._search.text) {
            this._search.grab_key_focus();
            this._search.text = this._search.text.slice(0, -1);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    /**
     * @param {string} tab - tab id
     * @param {?{x, y, width, height}} anchor - caret or pointer rect, in stage coordinates
     */
    open(tab, anchor) {
        this._search.text = '';
        this.show();
        this.showTab(tab, {focus: false});
        this._place(anchor);
        this._grab = Main.pushModal(this, {actionMode: Shell.ActionMode.POPUP});
        if (!this._activePage().focusFirst())
            this._search.grab_key_focus();
    }

    _place(anchor) {
        const [, , boxWidth, boxHeight] = this._box.get_preferred_size();
        let monitorIndex = global.display.get_current_monitor();
        if (anchor) {
            const found = Main.layoutManager.monitors.findIndex(m =>
                anchor.x >= m.x && anchor.x < m.x + m.width && anchor.y >= m.y && anchor.y < m.y + m.height);
            if (found >= 0)
                monitorIndex = found;
        }
        const area = Main.layoutManager.getWorkAreaForMonitor(monitorIndex);
        let x, y;
        if (anchor) {
            x = anchor.x;
            y = anchor.y + anchor.height + GAP;
            if (y + boxHeight > area.y + area.height)
                y = anchor.y - boxHeight - GAP;
        } else {
            x = area.x + (area.width - boxWidth) / 2;
            y = area.y + (area.height - boxHeight) / 2;
        }
        x = Math.max(area.x + GAP, Math.min(x, area.x + area.width - boxWidth - GAP));
        y = Math.max(area.y + GAP, Math.min(y, area.y + area.height - boxHeight - GAP));
        this._box.set_position(Math.round(x), Math.round(y));
    }

    /** Give keyboard focus back to the app for a moment, to type into it. */
    suspendGrab() {
        if (!this._grab)
            return;
        this._returnFocus = global.stage.get_key_focus();
        Main.popModal(this._grab);
        this._grab = null;
    }

    resumeGrab() {
        if (this._grab || !this.visible)
            return;
        this._grab = Main.pushModal(this, {actionMode: Shell.ActionMode.POPUP});
        if (this._returnFocus && this._box.contains(this._returnFocus))
            this._returnFocus.grab_key_focus();
        else
            this._activePage().focusFirst();
        this._returnFocus = null;
    }

    close() {
        if (!this.visible)
            return;
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        this._returnFocus = null;
        this.hide();
        this.emit('closed');
    }

    destroy() {
        this.close();
        for (const page of this._pages.values())
            page.destroy();
        this._pages.clear();
        super.destroy();
    }
});

export {RECENT_KEYS};
