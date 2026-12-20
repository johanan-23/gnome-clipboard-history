import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';

const PAGE_SIZE = 24;
const USER_AGENT = 'GNOME-Shell-Clipboard-Emoji';
const MAX_DOWNLOAD = 16 * 1024 * 1024;

/*
 * GIF search providers. Tenor, which Windows uses, closed its public API on
 * 2026-06-30. KLIPY keeps a Tenor compatible API (v2/search, v2/featured);
 * GIPHY has its own. Both need a key that the user creates for free.
 *
 * A result is normalised to:
 *   {id, title, preview: {url, width, height}, anim: {url, ...}, full: {url, ...}, page}
 * `preview` is a still frame, `anim` a small animated GIF, `full` what gets pasted.
 */

const KLIPY_FILTERS = {off: 'off', low: 'low', medium: 'medium', high: 'high'};
const GIPHY_RATINGS = {off: 'r', low: 'pg-13', medium: 'pg', high: 'g'};

function tenorMedia(formats, ...names) {
    for (const name of names) {
        const m = formats?.[name];
        if (m?.url)
            return {url: m.url, width: m.dims?.[0] ?? 0, height: m.dims?.[1] ?? 0};
    }
    return null;
}

function giphyMedia(images, ...names) {
    for (const name of names) {
        const m = images?.[name];
        if (m?.url)
            return {url: m.url, width: Number(m.width) || 0, height: Number(m.height) || 0};
    }
    return null;
}

export const PROVIDERS = {
    klipy: {
        name: 'KLIPY',
        base: 'https://api.klipy.com/v2',
        keyUrl: 'https://partner.klipy.com/',
        request(base, key, query, cursor, filter, locale) {
            const params = {
                key, limit: String(PAGE_SIZE), contentfilter: KLIPY_FILTERS[filter] ?? 'medium',
                media_filter: 'preview,tinygif,gif,mediumgif', locale,
            };
            if (query)
                params.q = query;
            if (cursor)
                params.pos = cursor;
            return [`${base}/${query ? 'search' : 'featured'}`, params];
        },
        parse(json) {
            const results = (json?.results ?? []).map(r => {
                const preview = tenorMedia(r.media_formats, 'preview', 'tinygif', 'nanogif');
                const anim = tenorMedia(r.media_formats, 'tinygif', 'nanogif', 'gif');
                const full = tenorMedia(r.media_formats, 'gif', 'mediumgif', 'tinygif');
                return preview && full ? {
                    id: String(r.id), title: r.content_description || r.title || 'GIF',
                    preview, anim: anim ?? preview, full, page: r.itemurl || r.url || full.url,
                } : null;
            }).filter(Boolean);
            const next = json?.next && json.next !== '0' && results.length > 0 ? String(json.next) : null;
            return {results, next};
        },
    },
    giphy: {
        name: 'GIPHY',
        base: 'https://api.giphy.com/v1/gifs',
        keyUrl: 'https://developers.giphy.com/dashboard/',
        request(base, key, query, cursor, filter, locale) {
            const params = {
                api_key: key, limit: String(PAGE_SIZE), offset: cursor ?? '0',
                rating: GIPHY_RATINGS[filter] ?? 'pg', bundle: 'messaging_non_clips',
            };
            if (query) {
                params.q = query.slice(0, 50);
                params.lang = locale.split('_')[0];
            }
            return [`${base}/${query ? 'search' : 'trending'}`, params];
        },
        parse(json) {
            const results = (json?.data ?? []).map(g => {
                const preview = giphyMedia(g.images, 'fixed_width_small_still', 'fixed_width_still', 'downsized_still');
                const anim = giphyMedia(g.images, 'fixed_width_small', 'fixed_width', 'downsized');
                const full = giphyMedia(g.images, 'downsized', 'fixed_width', 'original');
                return preview && full ? {
                    id: String(g.id), title: g.alt_text || g.title || 'GIF',
                    preview, anim: anim ?? preview, full, page: g.url || full.url,
                } : null;
            }).filter(Boolean);
            const p = json?.pagination;
            let next = null;
            if (p && results.length > 0) {
                const offset = (p.offset ?? 0) + (p.count ?? results.length);
                if ((p.total_count === undefined || offset < p.total_count) && offset < 4999)
                    next = String(offset);
            }
            return {results, next};
        },
    },
};

function locale() {
    const lang = GLib.get_language_names()[0] ?? 'en_US';
    const match = lang.match(/^([a-z]{2})(?:_([A-Z]{2}))?/);
    return match ? `${match[1]}_${match[2] ?? match[1].toUpperCase()}` : 'en_US';
}

/**
 * Talks to the GIF service and keeps downloaded images in a cache folder.
 * Nothing is requested until the GIF tab is opened with GIFs turned on.
 */
export class GifClient {
    constructor(uuid, settings) {
        this._settings = settings;
        this._session = new Soup.Session({user_agent: USER_AGENT, timeout: 20, max_conns_per_host: 6});
        this._cancellable = new Gio.Cancellable();
        this._cacheDir = GLib.build_filenamev([GLib.get_user_cache_dir(), uuid, 'gifs']);
        this._files = new Map();
        this._pending = new Map();
        this._bases = {};
        GLib.mkdir_with_parents(this._cacheDir, 0o700);
        this._clearCache();
    }

    get provider() {
        const id = this._settings.get_string('gif-provider');
        return PROVIDERS[id] ? id : 'klipy';
    }

    get providerName() {
        return PROVIDERS[this.provider].name;
    }

    get hasKey() {
        return this._key() !== '';
    }

    _key() {
        return this._settings.get_string(`gif-api-key-${this.provider}`).trim();
    }

    /** Test hook: point a provider at another server. */
    setBase(provider, base) {
        this._bases[provider] = base;
    }

    _send(url, cancellable) {
        const message = Soup.Message.new('GET', url);
        if (!message)
            return Promise.reject(new Error('Bad address'));
        return new Promise((resolve, reject) => {
            this._session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, cancellable, (session, res) => {
                let bytes;
                try {
                    bytes = session.send_and_read_finish(res);
                } catch (e) {
                    reject(e);
                    return;
                }
                const status = message.get_status();
                if (status !== Soup.Status.OK) {
                    const error = new Error(status === 401 || status === 403 || status === 404
                        ? 'The API key was not accepted' : `The service answered ${status}`);
                    error.status = status;
                    reject(error);
                    return;
                }
                resolve(bytes);
            });
        });
    }

    /**
     * One page of trending (empty query) or search results.
     * @returns {Promise<{results: object[], next: ?string}>}
     */
    async fetch(query, cursor, cancellable) {
        const id = this.provider;
        const provider = PROVIDERS[id];
        const [endpoint, params] = provider.request(this._bases[id] ?? provider.base, this._key(), query, cursor,
            this._settings.get_string('gif-content-filter'), locale());
        const url = `${endpoint}?${Soup.form_encode_hash(params)}`;
        const bytes = await this._send(url, cancellable ?? this._cancellable);
        const json = JSON.parse(new TextDecoder().decode(bytes.get_data() ?? new Uint8Array()));
        return provider.parse(json);
    }

    /**
     * Download a GIF or still frame into the cache once; resolves to its local path.
     * Several tiles can wait for the same file, so one tile going away does not cancel it.
     */
    download(url) {
        const cached = this._files.get(url);
        if (cached)
            return Promise.resolve(cached);
        let pending = this._pending.get(url);
        if (pending)
            return pending;
        pending = this._send(url, this._cancellable).then(bytes => {
            if (bytes.get_size() === 0 || bytes.get_size() > MAX_DOWNLOAD)
                throw new Error('Unexpected image size');
            const name = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, url, -1).slice(0, 32);
            const path = GLib.build_filenamev([this._cacheDir, `${name}.gif`]);
            return new Promise((resolve, reject) => {
                Gio.File.new_for_path(path).replace_contents_bytes_async(bytes, null, false,
                    Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, this._cancellable,
                    (file, res) => {
                        try {
                            file.replace_contents_finish(res);
                        } catch (e) {
                            reject(e);
                            return;
                        }
                        this._files.set(url, path);
                        resolve(path);
                    });
            });
        }).finally(() => this._pending.delete(url));
        this._pending.set(url, pending);
        return pending;
    }

    /** Read a downloaded GIF, for putting it on the clipboard. */
    async loadBytes(url) {
        const path = await this.download(url);
        return new Promise((resolve, reject) => {
            Gio.File.new_for_path(path).load_contents_async(this._cancellable, (file, res) => {
                try {
                    const [, contents] = file.load_contents_finish(res);
                    resolve(new GLib.Bytes(contents));
                } catch (e) {
                    reject(e);
                }
            });
        });
    }

    /** Delete cached files this client is not using, in the background. */
    _clearCache() {
        const dir = Gio.File.new_for_path(this._cacheDir);
        dir.enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_LOW, null,
            (_dir, res) => {
                let enumerator;
                try {
                    enumerator = dir.enumerate_children_finish(res);
                } catch {
                    return;
                }
                const next = () => enumerator.next_files_async(50, GLib.PRIORITY_LOW, null, (_e, r) => {
                    const infos = enumerator.next_files_finish(r);
                    if (infos.length === 0) {
                        enumerator.close_async(GLib.PRIORITY_LOW, null, null);
                        return;
                    }
                    const inUse = new Set(this._files.values());
                    for (const info of infos) {
                        const file = dir.get_child(info.get_name());
                        if (!inUse.has(file.get_path()))
                            file.delete_async(GLib.PRIORITY_LOW, null, null);
                    }
                    next();
                });
                next();
            });
    }

    destroy() {
        this._cancellable.cancel();
        this._session.abort();
        this._files.clear();
        this._clearCache();
        this._pending.clear();
        this._session = null;
        this._cancellable = null;
        this._settings = null;
    }
}
