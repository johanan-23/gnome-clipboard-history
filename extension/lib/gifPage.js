import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {PROVIDERS} from './gif.js';

const COLUMN_WIDTH = 165;
const MIN_TILE_HEIGHT = 64;
const MAX_TILE_HEIGHT = 200;
const SEARCH_DELAY_MS = 400;
const LOAD_MORE_MARGIN = 240;
const MAX_RESULTS = 120;
const MIN_FRAME_MS = 20;
const DEFAULT_FRAME_MS = 100;

function coglContext() {
    return global.stage.context.get_backend().get_cogl_context();
}

function openStream(path, cancellable) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).read_async(GLib.PRIORITY_DEFAULT, cancellable, (file, res) => {
            try {
                resolve(file.read_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function showPixbuf(content, pixbuf) {
    content.set_bytes(coglContext(), pixbuf.read_pixel_bytes(),
        pixbuf.get_has_alpha() ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888,
        pixbuf.get_width(), pixbuf.get_height(), pixbuf.get_rowstride());
}

/**
 * One GIF in the grid: shows the still preview, and plays the small
 * animated version while hovered or focused (as in the Windows panel).
 */
class GifTile {
    constructor(client, gif, width, onActivate, scroll) {
        this._client = client;
        this._gif = gif;
        this._cancellable = new Gio.Cancellable();
        this._frameId = 0;
        this._iter = null;
        this._still = null;
        this._playing = false;

        const ratio = gif.preview.width > 0 ? gif.preview.height / gif.preview.width : 0.75;
        this.height = Math.round(Math.min(MAX_TILE_HEIGHT, Math.max(MIN_TILE_HEIGHT, width * ratio)));
        this._content = St.ImageContent.new_with_preferred_size(width, this.height);
        this._image = new St.Widget({
            style_class: 'ce-gif-image',
            width,
            height: this.height,
            content: this._content,
            content_gravity: Clutter.ContentGravity.RESIZE_ASPECT,
        });
        this.actor = new St.Button({
            style_class: 'ce-gif',
            child: this._image,
            can_focus: true,
            track_hover: true,
            accessible_name: gif.title,
        });
        this._signalIds = [
            this.actor.connect('clicked', () => onActivate(gif)),
            this.actor.connect('notify::hover', () => this._sync()),
            this.actor.connect('key-focus-in', () => {
                ensureActorVisibleInScrollView(scroll, this.actor);
                this._sync();
            }),
            this.actor.connect('key-focus-out', () => this._sync()),
        ];

        this._loadStill(width);
    }

    async _loadStill(width) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        try {
            const path = await this._client.download(this._gif.preview.url);
            if (this._cancellable.is_cancelled())
                return;
            const stream = await openStream(path, this._cancellable);
            const pixbuf = await new Promise((resolve, reject) => {
                GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, width * scale, this.height * scale, true,
                    this._cancellable, (_o, res) => {
                        try {
                            resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(res));
                        } catch (e) {
                            reject(e);
                        }
                    });
            });
            stream.close_async(GLib.PRIORITY_DEFAULT, null, null);
            if (this._cancellable.is_cancelled())
                return;
            this._still = pixbuf;
            if (!this._playing)
                showPixbuf(this._content, pixbuf);
            this.actor.add_style_class_name('loaded');
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                this.actor?.add_style_class_name('failed');
        }
    }

    _sync() {
        const active = this.actor.hover || this.actor.has_key_focus();
        if (active && !this._playing)
            this._play();
        else if (!active && this._playing)
            this._stop();
    }

    async _play() {
        this._playing = true;
        let animation;
        try {
            const path = await this._client.download(this._gif.anim.url);
            if (!this._playing || this._cancellable.is_cancelled())
                return;
            const stream = await openStream(path, this._cancellable);
            animation = await new Promise((resolve, reject) => {
                GdkPixbuf.PixbufAnimation.new_from_stream_async(stream, this._cancellable, (_o, res) => {
                    try {
                        resolve(GdkPixbuf.PixbufAnimation.new_from_stream_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                });
            });
            stream.close_async(GLib.PRIORITY_DEFAULT, null, null);
        } catch {
            return;
        }
        if (!this._playing || this._cancellable.is_cancelled() || animation.is_static_image())
            return;
        this._iter = animation.get_iter(null);
        this._showFrame();
    }

    _showFrame() {
        showPixbuf(this._content, this._iter.get_pixbuf());
        const delay = this._iter.get_delay_time();
        if (delay < 0)
            return;
        this._frameId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay < MIN_FRAME_MS ? DEFAULT_FRAME_MS : delay, () => {
            this._frameId = 0;
            this._iter.advance(null);
            this._showFrame();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stop() {
        this._playing = false;
        if (this._frameId) {
            GLib.Source.remove(this._frameId);
            this._frameId = 0;
        }
        this._iter = null;
        if (this._still)
            showPixbuf(this._content, this._still);
    }

    get playing() {
        return this._frameId !== 0;
    }

    destroy() {
        this._cancellable.cancel();
        this._stop();
        this._signalIds.forEach(id => this.actor.disconnect(id));
        this._signalIds = null;
        this._image.destroy();
        this._image = null;
        this.actor.destroy();
        this.actor = null;
        this._content = null;
        this._still = null;
    }
}

/**
 * The GIF tab: trending GIFs, or results for the search box, in two
 * columns. Off until the user turns it on and adds a key, because it is
 * the only part of the extension that uses the network.
 */
export class GifPage {
    constructor({settings, getClient, onActivate, openPreferences, onSearchHintChanged}) {
        this._settings = settings;
        this._getClient = getClient;
        this._onActivate = onActivate;
        this._openPreferences = openPreferences;
        this._onSearchHintChanged = onSearchHintChanged;
        this._query = '';
        this._shownQuery = null;
        this._next = null;
        this._loading = false;
        this._count = 0;
        this._searchId = 0;
        this._cancellable = null;
        this._tiles = [];

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ce-page',
            x_expand: true,
            y_expand: true,
        });
        const header = new St.BoxLayout({style_class: 'ce-page-header'});
        this._title = new St.Label({style_class: 'ce-page-title', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        header.add_child(this._title);
        this._attribution = new St.Label({style_class: 'ce-gif-attribution', y_align: Clutter.ActorAlign.CENTER});
        header.add_child(this._attribution);
        this.actor.add_child(header);

        this._scroll = new St.ScrollView({
            style_class: 'ce-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            y_expand: true,
        });
        const body = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this._columnsBox = new St.BoxLayout({style_class: 'ce-gif-grid', x_expand: true});
        this._columns = [0, 1].map(() => {
            const column = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style_class: 'ce-gif-column'});
            this._columnsBox.add_child(column);
            return {box: column, height: 0};
        });
        body.add_child(this._columnsBox);
        this._footer = new St.Label({style_class: 'ce-gif-footer', x_align: Clutter.ActorAlign.CENTER, visible: false});
        body.add_child(this._footer);
        this._scroll.child = body;
        this.actor.add_child(this._scroll);
        // Check after scrolling, and after new tiles are laid out (a short first page).
        this._scrollIds = ['notify::value', 'notify::upper', 'notify::page-size']
            .map(signal => this._scroll.vadjustment.connect(signal, () => this._maybeLoadMore()));

        this._message = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'ce-message',
            x_expand: true,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._messageIcon = new St.Icon({style_class: 'ce-message-icon', icon_name: 'image-x-generic-symbolic'});
        this._messageTitle = new St.Label({style_class: 'ce-message-title', x_align: Clutter.ActorAlign.CENTER});
        this._messageBody = new St.Label({style_class: 'ce-message-body', x_expand: true});
        this._messageBody.clutter_text.line_wrap = true;
        this._messageBody.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._messageBody.clutter_text.line_alignment = Pango.Alignment.CENTER;
        this._messageButton = new St.Button({
            style_class: 'ce-accent-button',
            can_focus: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._messageAction = null;
        this._messageButton.connect('clicked', () => this._messageAction?.());
        this._message.add_child(this._messageIcon);
        this._message.add_child(this._messageTitle);
        this._message.add_child(this._messageBody);
        this._message.add_child(this._messageButton);
        this.actor.add_child(this._message);

        this._settingsIds = ['gif-enabled', 'gif-provider', 'gif-api-key-klipy', 'gif-api-key-giphy', 'gif-content-filter']
            .map(key => this._settings.connect(`changed::${key}`, () => this._reset()));
    }

    /** Shown in the search box; KLIPY asks for "Search KLIPY". */
    get searchHint() {
        const provider = PROVIDERS[this._settings.get_string('gif-provider')];
        return this._settings.get_boolean('gif-enabled') && provider ? `Search ${provider.name}` : 'Search GIFs';
    }

    get tiles() {
        return this._tiles;
    }

    _client() {
        return this._getClient(false);
    }

    _showMessage(icon, title, body, buttonLabel, action) {
        this._scroll.hide();
        this._message.show();
        this._messageIcon.icon_name = icon;
        this._messageTitle.text = title;
        this._messageBody.text = body;
        this._messageBody.visible = body !== '';
        this._messageButton.label = buttonLabel ?? '';
        this._messageButton.visible = Boolean(buttonLabel);
        this._messageAction = action;
    }

    _clearResults() {
        this._cancellable?.cancel();
        this._cancellable = null;
        this._loading = false;
        this._next = null;
        this._count = 0;
        this._tiles.forEach(tile => tile.destroy());
        this._tiles = [];
        for (const column of this._columns) {
            column.box.destroy_all_children();
            column.height = 0;
        }
        this._footer.hide();
        this._scroll.vadjustment.value = 0;
    }

    _reset() {
        this._shownQuery = null;
        this._clearResults();
        if (this.actor.mapped)
            this._update();
    }

    _update() {
        this._attribution.text = '';
        this._onSearchHintChanged();
        if (!this._settings.get_boolean('gif-enabled')) {
            this._title.text = 'GIF';
            this._showMessage('image-x-generic-symbolic', 'GIFs are off',
                'Searching GIFs sends what you type to an online GIF service. Turn it on in preferences and add a free API key.',
                'Open preferences', () => this._openPreferences());
            return;
        }
        const client = this._getClient(true);
        this._attribution.text = `Powered by ${client.providerName}`;
        if (!client.hasKey) {
            this._title.text = 'GIF';
            this._showMessage('dialog-password-symbolic', `Add a ${client.providerName} API key`,
                `${client.providerName} needs a free API key to search GIFs. Create one and paste it in preferences.`,
                'Open preferences', () => this._openPreferences());
            return;
        }
        this._title.text = this._query ? 'Search results' : 'Trending';
        if (this._shownQuery === this._query && this._count > 0) {
            this._message.hide();
            this._scroll.show();
            return;
        }
        this._clearResults();
        this._shownQuery = this._query;
        this._load();
    }

    async _load() {
        const client = this._client();
        if (!client || this._loading)
            return;
        this._loading = true;
        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        const first = this._count === 0;
        if (first)
            this._showMessage('content-loading-symbolic', 'Loading…', '', null, null);
        else
            this._setFooter('Loading…');

        let page;
        try {
            page = await client.fetch(this._query, this._next, cancellable);
        } catch (e) {
            if (cancellable.is_cancelled())
                return;
            this._loading = false;
            if (first) {
                this._shownQuery = null;
                this._showMessage('dialog-warning-symbolic', 'Couldn\'t load GIFs', e.message, 'Try again', () => this._update());
            } else {
                this._setFooter('Couldn\'t load more GIFs');
            }
            return;
        }
        if (cancellable.is_cancelled())
            return;
        this._loading = false;
        this._cancellable = null;
        this._next = page.next;

        if (first && page.results.length === 0) {
            this._showMessage('edit-find-symbolic', 'No results', 'Try different words.', null, null);
            return;
        }
        this._message.hide();
        this._scroll.show();
        for (const gif of page.results) {
            if (this._count >= MAX_RESULTS) {
                this._next = null;
                break;
            }
            this._addTile(client, gif);
        }
        this._setFooter(this._next ? '' : null);
    }

    _setFooter(text) {
        this._footer.visible = text !== null;
        this._footer.text = text ?? '';
    }

    _addTile(client, gif) {
        const column = this._columns[0].height <= this._columns[1].height ? this._columns[0] : this._columns[1];
        const tile = new GifTile(client, gif, COLUMN_WIDTH, g => this._onActivate(g), this._scroll);
        column.box.add_child(tile.actor);
        column.height += tile.height;
        this._tiles.push(tile);
        this._count++;
    }

    _maybeLoadMore() {
        if (!this._next || this._loading || !this.actor.mapped)
            return;
        const adj = this._scroll.vadjustment;
        if (adj.value + adj.page_size >= adj.upper - LOAD_MORE_MARGIN)
            this._load();
    }

    setSearch(query) {
        query = query.trim();
        if (query === this._query)
            return;
        this._query = query;
        if (this._searchId)
            GLib.Source.remove(this._searchId);
        this._searchId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEARCH_DELAY_MS, () => {
            this._searchId = 0;
            if (this.actor.mapped)
                this._update();
            return GLib.SOURCE_REMOVE;
        });
    }

    onShow() {
        this._update();
    }

    focusFirst() {
        const first = this._columns[0].box.get_first_child();
        if (this._scroll.visible && first) {
            first.grab_key_focus();
            return true;
        }
        if (this._message.visible && this._messageButton.visible) {
            this._messageButton.grab_key_focus();
            return true;
        }
        return false;
    }

    destroy() {
        if (this._searchId) {
            GLib.Source.remove(this._searchId);
            this._searchId = 0;
        }
        this._cancellable?.cancel();
        this._cancellable = null;
        this._settingsIds.forEach(id => this._settings.disconnect(id));
        this._settingsIds = null;
        this._scrollIds.forEach(id => this._scroll.vadjustment.disconnect(id));
        this._scrollIds = null;
        this._tiles.forEach(tile => tile.destroy());
        this._tiles = [];
        this.actor.destroy();
        this.actor = null;
    }
}
