import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

const SECRET_HINTS = [
    'x-kde-passwordManagerHint',
    'application/x-nspasteboard-concealed-type',
];
const GNOME_FILES = 'x-special/gnome-copied-files';
const URI_LIST = 'text/uri-list';
const TEXT_TARGETS = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain', 'STRING', 'TEXT'];
const IMAGE_PREFERENCE = ['image/png', 'image/jpeg', 'image/bmp', 'image/gif', 'image/webp'];
const SETTLE_MS = 60;

/** Parse text/uri-list or x-special/gnome-copied-files ("copy\nuri\nuri"). */
function parseUris(data) {
    return data.split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !line.startsWith('#') && line !== 'copy' && line !== 'cut' && line.includes(':'));
}

/**
 * Watches the CLIPBOARD selection and adds text and images to the store,
 * the kinds Windows keeps (text, HTML as text, bitmaps) plus copied files.
 */
export class ClipboardMonitor {
    constructor(store, settings) {
        this._store = store;
        this._settings = settings;
        this._clipboard = St.Clipboard.get_default();
        this._selection = global.display.get_selection();
        this._ignoreUntil = 0;
        this._settleId = 0;
        this._ownerChangedId = this._selection.connect('owner-changed', (_sel, type) => {
            if (type === Meta.SelectionType.SELECTION_CLIPBOARD)
                this._queueRead();
        });
    }

    /** Clipboard changes in the next half second were made by us: do not record them. */
    ignoreNextChange() {
        this._ignoreUntil = GLib.get_monotonic_time() + 500 * 1000;
    }

    _queueRead() {
        if (GLib.get_monotonic_time() < this._ignoreUntil)
            return;
        // Apps often set the selection several times in a row; read the last one.
        if (this._settleId)
            GLib.Source.remove(this._settleId);
        this._settleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
            this._settleId = 0;
            this._read();
            return GLib.SOURCE_REMOVE;
        });
    }

    _read() {
        if (!this._settings.get_boolean('history-enabled'))
            return;
        const mimetypes = this._selection.get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD);
        if (mimetypes.length === 0)
            return;
        if (this._settings.get_boolean('ignore-secrets') && mimetypes.some(m => SECRET_HINTS.includes(m)))
            return;
        const maxBytes = this._settings.get_int('max-item-size') * 1024 * 1024;
        const hasText = mimetypes.some(m => TEXT_TARGETS.includes(m) || m.startsWith('text/plain'));
        const image = IMAGE_PREFERENCE.find(m => mimetypes.includes(m)) ??
            mimetypes.find(m => m.startsWith('image/'));

        const fileTarget = [GNOME_FILES, URI_LIST].find(m => mimetypes.includes(m));
        if (fileTarget) {
            this._clipboard.get_content(St.ClipboardType.CLIPBOARD, fileTarget, (_clip, bytes) => {
                const uris = bytes ? parseUris(new TextDecoder().decode(bytes.get_data() ?? new Uint8Array())) : [];
                // A uri-list of web links is a copied link, not files: keep it as text.
                if (uris.length > 0 && uris.every(u => u.startsWith('file://')))
                    this._store.addFiles(uris);
                else if (hasText)
                    this._readText(maxBytes);
            });
        } else if (hasText) {
            this._readText(maxBytes);
        } else if (image) {
            this._clipboard.get_content(St.ClipboardType.CLIPBOARD, image, (_clip, bytes) => {
                if (!bytes || bytes.get_size() === 0 || bytes.get_size() > maxBytes)
                    return;
                // The GBytes handed to this callback is only valid during it: copy.
                this._store.addImage(new GLib.Bytes(bytes.get_data()), image);
            });
        }
    }

    _readText(maxBytes) {
        this._clipboard.get_text(St.ClipboardType.CLIPBOARD, (_clip, text) => {
            if (!text || text.trim() === '')
                return;
            if (text.length * 2 > maxBytes && new TextEncoder().encode(text).length > maxBytes)
                return;
            this._store.addText(text);
        });
    }

    destroy() {
        if (this._settleId) {
            GLib.Source.remove(this._settleId);
            this._settleId = 0;
        }
        this._selection.disconnect(this._ownerChangedId);
        this._ownerChangedId = 0;
        this._selection = null;
        this._clipboard = null;
    }
}
