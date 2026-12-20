import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';

const PREVIEW_LINES = 4;
const PREVIEW_CHARS = 280;
const SEARCH_LIMIT = 180;

const SKIN_TONE_SAMPLES = ['✋', '✋🏻', '✋🏼', '✋🏽', '✋🏾', '✋🏿'];

function makeScroll() {
    const scroll = new St.ScrollView({
        style_class: 'ce-scroll',
        hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.AUTOMATIC,
        overlay_scrollbars: true,
        x_expand: true,
        y_expand: true,
    });
    return scroll;
}

function keepVisible(scroll, actor) {
    actor.connect('key-focus-in', () => ensureActorVisibleInScrollView(scroll, actor));
}

function previewText(text) {
    let lines = text.replace(/\t/g, '    ').split('\n');
    while (lines.length > 0 && lines[0].trim() === '')
        lines.shift();
    const truncated = lines.length > PREVIEW_LINES;
    lines = lines.slice(0, PREVIEW_LINES);
    let out = lines.join('\n');
    if (out.length > PREVIEW_CHARS)
        out = `${out.slice(0, PREVIEW_CHARS)}…`;
    else if (truncated)
        out += '…';
    return out;
}

/** Every query word must start some word of the entry ("cat" finds "cat face", not "indicator"). */
function matches(query, ...fields) {
    const words = fields.join(' ').toLowerCase().split(/[\s\-_:,.()]+/);
    return query.split(/\s+/).every(q => words.some(w => w.startsWith(q)));
}

/**
 * A vertical list of rows, each holding up to `columns` buttons.
 */
function buildGrid(scroll, entries, columns, styleClass, onActivate) {
    const grid = new St.BoxLayout({
        orientation: Clutter.Orientation.VERTICAL,
        style_class: 'ce-grid',
        x_expand: true,
    });
    let row = null;
    entries.forEach((entry, index) => {
        if (index % columns === 0) {
            row = new St.BoxLayout({style_class: 'ce-grid-row'});
            grid.add_child(row);
        }
        const button = new St.Button({
            style_class: styleClass,
            label: entry.text,
            can_focus: true,
            track_hover: true,
            accessible_name: entry.name ?? entry.text,
        });
        button.connect('clicked', () => onActivate(entry.text));
        keepVisible(scroll, button);
        row.add_child(button);
    });
    return grid;
}

const FILE_LIST_SHOWN = 3;

/** A file row: icon (or a thumbnail for images), name and folder. */
function makeFileRow(uri, compact) {
    const file = Gio.File.new_for_uri(uri);
    const name = file.get_basename() ?? uri;
    const parent = file.get_parent()?.get_path() ?? '';
    const [contentType] = Gio.content_type_guess(name, null);

    const row = new St.BoxLayout({style_class: compact ? 'ce-file-row compact' : 'ce-file-row', x_expand: true});
    const iconBin = new St.Bin({style_class: compact ? 'ce-file-icon compact' : 'ce-file-icon', y_align: Clutter.ActorAlign.CENTER});
    const icon = new St.Icon({
        gicon: Gio.content_type_get_symbolic_icon(contentType),
        icon_size: compact ? 16 : 32,
    });
    iconBin.child = icon;
    row.add_child(iconBin);

    const text = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
    const nameLabel = new St.Label({style_class: 'ce-file-name', text: name});
    nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
    text.add_child(nameLabel);
    let detail = null;
    if (!compact) {
        detail = new St.Label({style_class: 'ce-file-detail', text: parent.replace(GLib.get_home_dir(), '~')});
        detail.clutter_text.ellipsize = Pango.EllipsizeMode.START;
        text.add_child(detail);
    }
    row.add_child(text);

    // Folders, missing files and real thumbnails need the file itself.
    let destroyed = false;
    row.connect('destroy', () => (destroyed = true));
    file.query_info_async('standard::symbolic-icon,standard::content-type,standard::type,standard::size',
        Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, null, (f, res) => {
            let info;
            try {
                info = f.query_info_finish(res);
            } catch {
                if (destroyed)
                    return;
                row.add_style_class_name('missing');
                if (detail)
                    detail.text = 'No longer available';
                return;
            }
            if (destroyed)
                return;
            const type = info.get_content_type() ?? '';
            if (!compact && type.startsWith('image/') && info.get_size() < 64 * 1024 * 1024) {
                iconBin.child = new St.Widget({
                    style_class: 'ce-file-thumb',
                    style: `background-image: url("${f.get_uri()}");`,
                });
                icon.destroy();
            } else if (info.get_symbolic_icon()) {
                icon.gicon = info.get_symbolic_icon();
            }
            if (detail && info.get_file_type() !== Gio.FileType.DIRECTORY)
                detail.text = `${GLib.format_size(info.get_size())} · ${detail.text}`;
        });
    return row;
}

function makeFilesContent(uris) {
    const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'ce-files', x_expand: true});
    if (uris.length === 1) {
        box.add_child(makeFileRow(uris[0], false));
        return box;
    }
    box.add_child(new St.Label({style_class: 'ce-files-count', text: `${uris.length} items`}));
    uris.slice(0, FILE_LIST_SHOWN).forEach(uri => box.add_child(makeFileRow(uri, true)));
    if (uris.length > FILE_LIST_SHOWN)
        box.add_child(new St.Label({style_class: 'ce-file-detail', text: `and ${uris.length - FILE_LIST_SHOWN} more`}));
    return box;
}

/* ------------------------------------------------------------------------ */
/* Clipboard                                                                 */
/* ------------------------------------------------------------------------ */

export class ClipboardPage {
    constructor({store, settings, onPaste}) {
        this._store = store;
        this._settings = settings;
        this._onPaste = onPaste;
        this._expandedId = null;

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ce-page',
            x_expand: true,
            y_expand: true,
        });

        const header = new St.BoxLayout({style_class: 'ce-page-header'});
        header.add_child(new St.Label({
            text: 'Clipboard',
            style_class: 'ce-page-title',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this._clearButton = new St.Button({
            style_class: 'ce-text-button',
            label: 'Clear all',
            can_focus: true,
            track_hover: true,
        });
        this._clearButton.connect('clicked', () => this._store.clearUnpinned());
        header.add_child(this._clearButton);
        this.actor.add_child(header);

        this._scroll = makeScroll();
        this._list = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ce-clip-list',
            x_expand: true,
        });
        this._scroll.child = this._list;
        this.actor.add_child(this._scroll);

        this._message = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ce-message',
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._messageIcon = new St.Icon({style_class: 'ce-message-icon', icon_name: 'edit-paste-symbolic'});
        this._messageTitle = new St.Label({style_class: 'ce-message-title', x_align: Clutter.ActorAlign.CENTER});
        this._messageBody = new St.Label({style_class: 'ce-message-body', x_align: Clutter.ActorAlign.CENTER});
        this._messageBody.clutter_text.line_wrap = true;
        this._messageBody.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._messageBody.clutter_text.line_alignment = Pango.Alignment.CENTER;
        this._turnOnButton = new St.Button({
            style_class: 'ce-accent-button',
            label: 'Turn on',
            can_focus: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._turnOnButton.connect('clicked', () => this._settings.set_boolean('history-enabled', true));
        this._message.add_child(this._messageIcon);
        this._message.add_child(this._messageTitle);
        this._message.add_child(this._messageBody);
        this._message.add_child(this._turnOnButton);
        this.actor.add_child(this._message);

        this._dirty = true;
        this._storeChangedId = this._store.connect('changed', () => {
            this._dirty = true;
            if (this.actor.mapped)
                this.refresh();
        });
        this._enabledChangedId = this._settings.connect('changed::history-enabled', () => this.refresh());
    }

    refresh() {
        const focused = global.stage.get_key_focus();
        const hadFocusIndex = focused ? this._list.get_children().findIndex(c => c.contains(focused)) : -1;
        this._dirty = false;
        this._list.destroy_all_children();

        const enabled = this._settings.get_boolean('history-enabled');
        const items = this._store.items;
        const showMessage = !enabled || items.length === 0;
        this._message.visible = showMessage;
        this._scroll.visible = !showMessage;
        this._clearButton.visible = enabled && items.some(i => !i.pinned);
        this._turnOnButton.visible = !enabled;

        if (!enabled) {
            this._messageIcon.icon_name = 'edit-paste-symbolic';
            this._messageTitle.text = 'Clipboard history is off';
            this._messageBody.text = 'Turn it on to see things you copy here, and paste them again later.';
            return;
        }
        if (items.length === 0) {
            this._messageIcon.icon_name = 'edit-paste-symbolic';
            this._messageTitle.text = 'Nothing here yet';
            this._messageBody.text = 'You\'ll see your clipboard history here once you\'ve copied something.';
            return;
        }
        items.forEach(item => this._list.add_child(this._makeCard(item)));

        if (hadFocusIndex >= 0) {
            const cards = this._list.get_children();
            cards[Math.min(hadFocusIndex, cards.length - 1)]?.grab_key_focus();
        }
    }

    _makeCard(item) {
        const card = new St.Button({
            style_class: 'ce-card',
            can_focus: true,
            track_hover: true,
            x_expand: true,
            accessible_name: {text: item.text?.slice(0, 120), image: 'Image', files: `${item.uris?.length} files`}[item.kind],
        });
        if (item.pinned)
            card.add_style_class_name('pinned');

        const outer = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        const row = new St.BoxLayout({x_expand: true});
        outer.add_child(row);
        card.child = outer;

        row.add_child(this._makeContent(item));

        const side = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ce-card-side',
            y_align: Clutter.ActorAlign.START,
        });
        const more = new St.Button({
            style_class: 'ce-icon-button',
            child: new St.Icon({icon_name: 'view-more-horizontal-symbolic', icon_size: 16}),
            can_focus: true,
            track_hover: true,
            accessible_name: 'See more',
        });
        side.add_child(more);
        const pinIndicator = new St.Icon({
            style_class: 'ce-pin-indicator',
            icon_name: 'view-pin-symbolic',
            icon_size: 14,
            visible: item.pinned,
        });
        side.add_child(pinIndicator);
        row.add_child(side);

        // The "See more" flyout of Windows 11: Delete, Pin/Unpin.
        const actions = new St.BoxLayout({style_class: 'ce-card-actions', visible: this._expandedId === item.id});
        const del = this._actionButton('user-trash-symbolic', 'Delete', () => this._store.remove(item));
        const pin = this._actionButton('view-pin-symbolic', item.pinned ? 'Unpin' : 'Pin',
            () => this._store.setPinned(item, !item.pinned));
        if (item.pinned)
            pin.add_style_class_name('checked');
        actions.add_child(del);
        actions.add_child(pin);
        outer.add_child(actions);

        more.connect('clicked', () => {
            actions.visible = !actions.visible;
            this._expandedId = actions.visible ? item.id : null;
            if (actions.visible)
                del.grab_key_focus();
        });
        card.connect('clicked', () => this._onPaste(item));

        const keys = new Clutter.KeyController();
        keys.connect('key-press', controller => {
            const [, symbol] = controller.get_key();
            if (symbol === Clutter.KEY_Delete || symbol === Clutter.KEY_KP_Delete) {
                this._store.remove(item);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        card.add_action(keys);
        keepVisible(this._scroll, card);
        return card;
    }

    _makeContent(item) {
        if (item.kind === 'text') {
            const label = new St.Label({
                style_class: 'ce-card-text',
                text: previewText(item.text),
                x_expand: true,
                y_align: Clutter.ActorAlign.START,
            });
            label.clutter_text.line_wrap = true;
            label.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
            label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            return label;
        }
        if (item.kind === 'image') {
            const uri = GLib.filename_to_uri(this._store.imagePath(item), null);
            return new St.Widget({
                style_class: 'ce-card-image',
                style: `background-image: url("${uri}");`,
                x_expand: true,
            });
        }
        return makeFilesContent(item.uris);
    }

    _actionButton(icon, label, callback) {
        const box = new St.BoxLayout({style_class: 'ce-action-content'});
        box.add_child(new St.Icon({icon_name: icon, icon_size: 16}));
        box.add_child(new St.Label({text: label, y_align: Clutter.ActorAlign.CENTER}));
        const button = new St.Button({
            style_class: 'ce-action-button',
            child: box,
            can_focus: true,
            track_hover: true,
        });
        button.connect('clicked', callback);
        return button;
    }

    onShow() {
        this._expandedId = null;
        this.refresh();
    }

    focusFirst() {
        const first = this._list.get_first_child();
        if (this._scroll.visible && first)
            first.grab_key_focus();
        else if (this._turnOnButton.visible)
            this._turnOnButton.grab_key_focus();
        else
            return false;
        return true;
    }

    setSearch() {
    }

    destroy() {
        this._store.disconnect(this._storeChangedId);
        this._settings.disconnect(this._enabledChangedId);
        this.actor.destroy();
        this.actor = null;
    }
}

/* ------------------------------------------------------------------------ */
/* Emoji, kaomoji and symbols                                                */
/* ------------------------------------------------------------------------ */

/**
 * One category at a time with a category bar at the bottom, as in the
 * Windows 11 panel. `categories` is [{id, name, icon, items: [{e, n, k, t}]}].
 */
export class GridPage {
    constructor({kind, categories, columns, buttonStyle, settings, onActivate, withSkinTone = false}) {
        this._kind = kind;
        this._categories = categories;
        this._columns = columns;
        this._buttonStyle = buttonStyle;
        this._settings = settings;
        this._onActivate = onActivate;
        this._withSkinTone = withSkinTone;
        this._current = 0;
        this._query = '';
        this._grids = new Map();

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ce-page',
            x_expand: true,
            y_expand: true,
        });
        const header = new St.BoxLayout({style_class: 'ce-page-header'});
        this._title = new St.Label({style_class: 'ce-page-title', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        header.add_child(this._title);
        this.actor.add_child(header);

        this._scroll = makeScroll();
        this._content = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this._scroll.child = this._content;
        this.actor.add_child(this._scroll);

        this._noResults = new St.Label({
            style_class: 'ce-message-body',
            text: 'No results',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: true,
            visible: false,
        });
        this.actor.add_child(this._noResults);

        if (withSkinTone) {
            this._tonePicker = new St.BoxLayout({style_class: 'ce-tone-picker', visible: false});
            SKIN_TONE_SAMPLES.forEach((sample, tone) => {
                const button = new St.Button({
                    style_class: 'ce-category ce-tone',
                    label: sample,
                    can_focus: true,
                    track_hover: true,
                });
                button.connect('clicked', () => {
                    this._settings.set_int('skin-tone', tone);
                    this._tonePicker.hide();
                });
                this._tonePicker.add_child(button);
            });
            this.actor.add_child(this._tonePicker);
        }

        this._bar = new St.BoxLayout({style_class: 'ce-category-bar', x_expand: true});
        const barScroll = new St.ScrollView({
            style_class: 'ce-category-scroll',
            hscrollbar_policy: St.PolicyType.EXTERNAL,
            vscrollbar_policy: St.PolicyType.NEVER,
            x_expand: true,
        });
        barScroll.child = this._bar;
        this._barButtons = categories.map((category, index) => {
            const button = new St.Button({
                style_class: 'ce-category',
                label: category.icon,
                can_focus: true,
                track_hover: true,
                toggle_mode: false,
                accessible_name: category.name,
            });
            button.connect('clicked', () => this.showCategory(index));
            button.connect('key-focus-in', () => ensureActorVisibleInScrollView(this._barScroll, button));
            this._bar.add_child(button);
            return button;
        });
        if (withSkinTone) {
            this._bar.add_child(new St.Widget({x_expand: true}));
            this._toneButton = new St.Button({
                style_class: 'ce-category ce-tone-toggle',
                can_focus: true,
                track_hover: true,
                accessible_name: 'Skin tone',
            });
            this._toneButton.connect('clicked', () => {
                this._tonePicker.visible = !this._tonePicker.visible;
                if (this._tonePicker.visible)
                    this._tonePicker.get_child_at_index(this._settings.get_int('skin-tone')).grab_key_focus();
            });
            this._bar.add_child(this._toneButton);
            this._toneChangedId = this._settings.connect('changed::skin-tone', () => this._onToneChanged());
            this._updateToneButton();
        }
        this.actor.add_child(barScroll);
        this._barScroll = barScroll;
        this.showCategory(0);
    }

    _tone() {
        return this._withSkinTone ? this._settings.get_int('skin-tone') : 0;
    }

    _entryFor(item) {
        if (typeof item === 'string')
            return {text: item, name: item, keywords: ''};
        const tone = this._tone();
        const text = tone > 0 && item.t ? item.t[tone - 1] : item.e;
        return {text, name: item.n, keywords: item.k ?? ''};
    }

    _updateToneButton() {
        this._toneButton.label = SKIN_TONE_SAMPLES[this._settings.get_int('skin-tone')];
    }

    _onToneChanged() {
        this._updateToneButton();
        for (const grid of this._grids.values())
            grid.destroy();
        this._grids.clear();
        this._render();
    }

    showCategory(index) {
        this._current = index;
        this._barButtons.forEach((b, i) => {
            if (i === index)
                b.add_style_class_name('checked');
            else
                b.remove_style_class_name('checked');
        });
        this._render();
        this._scroll.vadjustment.value = 0;
    }

    _render() {
        for (const grid of this._grids.values())
            grid.hide();
        this._noResults.hide();
        this._scroll.show();

        if (this._query) {
            this._title.text = 'Search results';
            this._grids.get('search')?.destroy();
            const results = [];
            for (const category of this._categories) {
                for (const item of category.items) {
                    const entry = this._entryFor(item);
                    if (matches(this._query, entry.name, entry.keywords, entry.text))
                        results.push(entry);
                    if (results.length >= SEARCH_LIMIT)
                        break;
                }
                if (results.length >= SEARCH_LIMIT)
                    break;
            }
            if (results.length === 0) {
                this._grids.delete('search');
                this._scroll.hide();
                this._noResults.show();
                return;
            }
            const grid = buildGrid(this._scroll, results, this._columns, this._buttonStyle, this._onActivate);
            this._grids.set('search', grid);
            this._content.add_child(grid);
            return;
        }

        this._grids.get('search')?.destroy();
        this._grids.delete('search');
        const category = this._categories[this._current];
        this._title.text = category.name;
        let grid = this._grids.get(category.id);
        if (!grid) {
            const entries = category.items.map(item => this._entryFor(item));
            grid = buildGrid(this._scroll, entries, this._columns, this._buttonStyle, this._onActivate);
            this._grids.set(category.id, grid);
            this._content.add_child(grid);
        }
        grid.show();
    }

    setSearch(query) {
        query = query.trim().toLowerCase();
        if (query === this._query)
            return;
        this._query = query;
        this._render();
        this._scroll.vadjustment.value = 0;
    }

    onShow() {
        this._tonePicker?.hide();
    }

    focusFirst() {
        const key = this._query ? 'search' : this._categories[this._current].id;
        const button = this._grids.get(key)?.get_first_child()?.get_first_child();
        if (!button)
            return false;
        button.grab_key_focus();
        return true;
    }

    destroy() {
        if (this._toneChangedId)
            this._settings.disconnect(this._toneChangedId);
        this._grids.clear();
        this.actor.destroy();
        this.actor = null;
    }
}

/* ------------------------------------------------------------------------ */
/* Most recently used                                                        */
/* ------------------------------------------------------------------------ */

export class RecentPage {
    constructor({settings, onActivate}) {
        this._settings = settings;
        this._onActivate = onActivate;
        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ce-page',
            x_expand: true,
            y_expand: true,
        });
        const header = new St.BoxLayout({style_class: 'ce-page-header'});
        header.add_child(new St.Label({
            style_class: 'ce-page-title',
            text: 'Most recently used',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        this.actor.add_child(header);
        this._scroll = makeScroll();
        this._content = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this._scroll.child = this._content;
        this.actor.add_child(this._scroll);
        this._empty = new St.Label({
            style_class: 'ce-message-body',
            text: 'Emoji, kaomoji and symbols you use will show up here.',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: true,
        });
        this.actor.add_child(this._empty);
    }

    onShow() {
        this._content.destroy_all_children();
        const sections = [
            ['Emoji', 'recent-emoji', 8, 'ce-emoji'],
            ['Kaomoji', 'recent-kaomoji', 3, 'ce-kaomoji'],
            ['Symbols', 'recent-symbols', 8, 'ce-symbol'],
        ];
        let any = false;
        for (const [title, key, columns, style] of sections) {
            const values = this._settings.get_strv(key);
            if (values.length === 0)
                continue;
            any = true;
            this._content.add_child(new St.Label({style_class: 'ce-section-title', text: title}));
            const entries = values.map(text => ({text, name: text}));
            this._content.add_child(buildGrid(this._scroll, entries, columns, style,
                text => this._onActivate(text, key)));
        }
        this._empty.visible = !any;
        this._scroll.visible = any;
    }

    focusFirst() {
        const grid = this._content.get_children().find(c => c instanceof St.BoxLayout);
        const button = grid?.get_first_child()?.get_first_child();
        if (!button)
            return false;
        button.grab_key_focus();
        return true;
    }

    setSearch() {
    }

    destroy() {
        this.actor.destroy();
        this.actor = null;
    }
}
