import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

function readJson(path, cancellable) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).load_contents_async(cancellable, (file, res) => {
            try {
                const [, bytes] = file.load_contents_finish(res);
                resolve(JSON.parse(new TextDecoder().decode(bytes)));
            } catch (e) {
                reject(e);
            }
        });
    });
}

/** Read the bundled emoji, kaomoji and symbol tables (about 250 KiB of JSON). */
export async function loadData(extensionPath, cancellable) {
    const path = name => GLib.build_filenamev([extensionPath, 'data', name]);
    const [emoji, kaomoji, symbols] = await Promise.all(
        ['emoji.json', 'kaomoji.json', 'symbols.json'].map(name => readJson(path(name), cancellable)));
    return {emoji, kaomoji, symbols};
}
