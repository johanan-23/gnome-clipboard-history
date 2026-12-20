import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import * as Signals from 'resource:///org/gnome/shell/misc/signals.js';

const SAVE_DELAY_MS = 400;
const FORMAT_VERSION = 1;

function readText(file, cancellable) {
    return new Promise((resolve, reject) => {
        file.load_contents_async(cancellable, (f, res) => {
            try {
                const [, bytes] = f.load_contents_finish(res);
                resolve(new TextDecoder().decode(bytes));
            } catch (e) {
                reject(e);
            }
        });
    });
}

async function readBootId(cancellable) {
    try {
        const text = await readText(Gio.File.new_for_path('/proc/sys/kernel/random/boot_id'), cancellable);
        return text.trim();
    } catch {
        // Not Linux, or /proc is hidden: behave as if every login is a new boot.
        return '';
    }
}

function isValid(item) {
    return item && (item.kind === 'text' || item.kind === 'image' || (item.kind === 'files' && Array.isArray(item.uris)));
}

/**
 * The clipboard history. Items are ordered newest first.
 *
 * item = {
 *   id: string,
 *   kind: 'text' | 'image' | 'files',
 *   text?: string,
 *   uris?: string[],      // copied files
 *   mime?: string,        // image mimetype
 *   file?: string,        // image file name inside imagesDir
 *   hash?: string,        // image checksum, used to find duplicates
 *   pinned: boolean,
 *   time: number,         // ms since epoch
 * }
 *
 * Signals: 'changed'
 */
export class ClipboardStore extends Signals.EventEmitter {
    constructor(uuid, settings) {
        super();
        this._settings = settings;
        this._dir = GLib.build_filenamev([GLib.get_user_data_dir(), uuid]);
        this._imagesDir = GLib.build_filenamev([this._dir, 'images']);
        this._file = Gio.File.new_for_path(GLib.build_filenamev([this._dir, 'history.json']));
        this._items = [];
        this._saveId = 0;
        this._nextId = 1;
        this._loaded = false;
        this._bootId = '';
        this._writing = new Set();
        this._cancellable = new Gio.Cancellable();
        GLib.mkdir_with_parents(this._imagesDir, 0o700);
        this._load();
    }

    get items() {
        return this._items;
    }

    get imagesDir() {
        return this._imagesDir;
    }

    imagePath(item) {
        return GLib.build_filenamev([this._imagesDir, item.file]);
    }

    /**
     * Read the saved history in the background. Anything copied before it
     * finishes stays on top. Nothing is saved until then, so a slow read
     * cannot be overwritten by an empty list.
     */
    async _load() {
        let data = null;
        try {
            data = JSON.parse(await readText(this._file, this._cancellable));
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return;
        }
        const bootId = await readBootId(this._cancellable);
        if (this._cancellable.is_cancelled())
            return;
        let saved = Array.isArray(data?.items) ? data.items.filter(isValid) : [];
        // Windows keeps only pinned items across a restart.
        if (data && data.bootId !== bootId && !this._settings.get_boolean('keep-after-restart'))
            saved = saved.filter(i => i.pinned);
        const key = i => `${i.kind}\n${i.text ?? i.hash ?? i.uris?.join('\n')}`;
        const fresh = new Set(this._items.map(key));
        for (const item of saved) {
            if (fresh.has(key(item)))
                continue;
            item.id = String(this._nextId++);
            this._items.push(item);
        }
        this._bootId = bootId;
        this._loaded = true;
        this._trim();
        this._pruneImages();
        this._changed();
    }

    /** Delete image files that no item refers to, in the background. */
    _pruneImages() {
        const dir = Gio.File.new_for_path(this._imagesDir);
        dir.enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, this._cancellable,
            (_dir, res) => {
                let enumerator;
                try {
                    enumerator = dir.enumerate_children_finish(res);
                } catch {
                    return;
                }
                const next = () => enumerator.next_files_async(50, GLib.PRIORITY_LOW, this._cancellable, (_e, r) => {
                    let infos;
                    try {
                        infos = enumerator.next_files_finish(r);
                    } catch {
                        infos = [];
                    }
                    if (infos.length === 0) {
                        enumerator.close_async(GLib.PRIORITY_LOW, null, null);
                        return;
                    }
                    const used = new Set(this._items.filter(i => i.kind === 'image').map(i => i.file));
                    for (const info of infos) {
                        const name = info.get_name();
                        if (!used.has(name) && !this._writing.has(name))
                            dir.get_child(name).delete_async(GLib.PRIORITY_LOW, null, null);
                    }
                    next();
                });
                next();
            });
    }

    _queueSave() {
        if (this._saveId || !this._loaded)
            return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_LOW, SAVE_DELAY_MS, () => {
            this._saveId = 0;
            this._save();
            return GLib.SOURCE_REMOVE;
        });
    }

    _save() {
        const items = this._items.map(({id: _id, ...rest}) => rest);
        const json = JSON.stringify({version: FORMAT_VERSION, bootId: this._bootId, items});
        const bytes = new GLib.Bytes(new TextEncoder().encode(json));
        this._file.replace_contents_bytes_async(bytes, null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null,
            (file, res) => {
                try {
                    file.replace_contents_finish(res);
                } catch (e) {
                    console.warn(`clipboard-emoji: could not save history: ${e.message}`);
                }
            });
    }

    _changed() {
        this._queueSave();
        this.emit('changed');
    }

    _trim() {
        const limit = this._settings.get_int('history-size');
        let unpinned = 0;
        const removed = [];
        this._items = this._items.filter(item => {
            if (item.pinned)
                return true;
            unpinned++;
            if (unpinned <= limit)
                return true;
            removed.push(item);
            return false;
        });
        removed.forEach(item => this._deleteImage(item));
    }

    _deleteImage(item) {
        if (item.kind !== 'image')
            return;
        if (this._items.some(other => other.kind === 'image' && other.file === item.file))
            return;
        Gio.File.new_for_path(this.imagePath(item)).delete_async(GLib.PRIORITY_LOW, null, null);
    }

    _moveToTop(item) {
        const index = this._items.indexOf(item);
        if (index > 0) {
            this._items.splice(index, 1);
            this._items.unshift(item);
        }
        item.time = Date.now();
    }

    addText(text) {
        const existing = this._items.find(i => i.kind === 'text' && i.text === text);
        if (existing) {
            this._moveToTop(existing);
        } else {
            this._items.unshift({
                id: String(this._nextId++), kind: 'text', text, pinned: false, time: Date.now(),
            });
            this._trim();
        }
        this._changed();
    }

    addFiles(uris) {
        const key = uris.join('\n');
        const existing = this._items.find(i => i.kind === 'files' && i.uris.join('\n') === key);
        if (existing) {
            this._moveToTop(existing);
        } else {
            this._items.unshift({
                id: String(this._nextId++), kind: 'files', uris, pinned: false, time: Date.now(),
            });
            this._trim();
        }
        this._changed();
    }

    addImage(bytes, mime) {
        const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
        const existing = this._items.find(i => i.kind === 'image' && i.hash === hash);
        if (existing) {
            this._moveToTop(existing);
            this._changed();
            return;
        }
        const ext = mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'img';
        const fileName = `${hash.slice(0, 32)}.${ext}`;
        const file = Gio.File.new_for_path(GLib.build_filenamev([this._imagesDir, fileName]));
        this._writing.add(fileName);
        file.replace_contents_bytes_async(bytes, null, false,
            Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null,
            (f, res) => {
                this._writing.delete(fileName);
                try {
                    f.replace_contents_finish(res);
                } catch (e) {
                    console.warn(`clipboard-emoji: could not save image: ${e.message}`);
                    return;
                }
                this._items.unshift({
                    id: String(this._nextId++), kind: 'image', mime, file: fileName, hash,
                    pinned: false, time: Date.now(),
                });
                this._trim();
                this._changed();
            });
    }

    applyLimit() {
        this._trim();
        this._changed();
    }

    /** Make an existing item the newest one (it was just pasted). */
    touch(item) {
        if (!this._items.includes(item))
            return;
        this._moveToTop(item);
        this._changed();
    }

    findById(id) {
        return this._items.find(i => i.id === id) ?? null;
    }

    setPinned(item, pinned) {
        item.pinned = pinned;
        this._trim();
        this._changed();
    }

    remove(item) {
        const index = this._items.indexOf(item);
        if (index < 0)
            return;
        this._items.splice(index, 1);
        this._deleteImage(item);
        this._changed();
    }

    /** "Clear all" on Windows keeps pinned items. */
    clearUnpinned() {
        const removed = this._items.filter(i => !i.pinned);
        this._items = this._items.filter(i => i.pinned);
        removed.forEach(item => this._deleteImage(item));
        this._changed();
    }

    loadImageBytes(item, callback) {
        Gio.File.new_for_path(this.imagePath(item)).load_contents_async(null, (file, res) => {
            let bytes = null;
            try {
                const [, contents] = file.load_contents_finish(res);
                bytes = new GLib.Bytes(contents);
            } catch (e) {
                console.warn(`clipboard-emoji: could not read image: ${e.message}`);
            }
            callback(bytes);
        });
    }

    destroy() {
        this._cancellable.cancel();
        if (this._saveId) {
            GLib.Source.remove(this._saveId);
            this._saveId = 0;
            this._save();
        }
        this._items = [];
    }
}
