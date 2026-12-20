// Test driver: only ever installed into the throwaway headless shell by tests/run-headless.sh.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const UUID = 'clipboard-emoji@johanan.in';
const OUT = GLib.getenv('TEST_OUT');
const log = m => console.log(`TESTER: ${m}`);
const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { r(); return GLib.SOURCE_REMOVE; }));
let failures = 0;
let started = false;
const check = (cond, what) => { log(`${cond ? 'PASS' : 'FAIL'} ${what}`); if (!cond) failures++; };

function screenshot(name) {
    return new Promise(resolve => {
        const file = Gio.File.new_for_path(`${OUT}/${name}.png`);
        const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
        new Shell.Screenshot().screenshot(false, stream, (ss, res) => {
            try { ss.screenshot_finish(res); } catch (e) { log(`screenshot error ${e}`); }
            stream.close(null);
            resolve();
        });
    });
}
const clip = St.Clipboard.get_default();
const getText = () => new Promise(r => clip.get_text(St.ClipboardType.CLIPBOARD, (c, t) => r(t)));
const getContent = mime => new Promise(r => {
    log('get_content ' + mime);
    clip.get_content(St.ClipboardType.CLIPBOARD, mime, (c, b) => { r(b ? new GLib.Bytes(b.get_data()) : null); });
    GLib.timeout_add(0, 2000, () => { log('get_content timeout'); r(null); return false; });
});
const bytesOf = s => new GLib.Bytes(new TextEncoder().encode(s));

async function run() {
    await sleep(2500);
    const ext = Main.extensionManager.lookup(UUID);
    check(ext?.state === 1, `extension enabled (state=${ext?.state}) error=${ext?.error}`);
    const obj = ext.stateObj;
    const kb = new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'});
    check(!kb.get_strv('toggle-message-tray').includes('<Super>v'), `Super+V freed: ${kb.get_strv('toggle-message-tray')}`);
    check(global.display.get_keybinding_action(0, 0) !== undefined, 'display ok');

    // Copy text, a multi-line text, a secret, an image, files.
    clip.set_text(St.ClipboardType.CLIPBOARD, 'Hello from the clipboard history 👋');
    await sleep(250);
    clip.set_text(St.ClipboardType.CLIPBOARD, 'function hello() {\n    console.log("multi-line");\n    return 42;\n}\n// line 5\n// line 6');
    await sleep(250);
    const sel = global.display.get_selection();
    const Meta = (await import('gi://Meta')).default;
    sel.set_owner(Meta.SelectionType.SELECTION_CLIPBOARD, Meta.SelectionSourceMemory.new('x-kde-passwordManagerHint', bytesOf('secret')));
    await sleep(250);
    const png = GLib.file_get_contents('/usr/share/pixmaps/fedora-logo.png')[1] ?? null;
    clip.set_content(St.ClipboardType.CLIPBOARD, 'image/png', new GLib.Bytes(png));
    await sleep(400);
    clip.set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list', bytesOf(`file:///etc/hosts\r\nfile:///usr/share/pixmaps/fedora-logo.png\r\nfile:///usr/share\r\nfile:///usr/share/backgrounds\r\n`));
    await sleep(250);
    clip.set_content(St.ClipboardType.CLIPBOARD, 'x-special/gnome-copied-files', bytesOf('copy\nfile:///usr/share/pixmaps/fedora-logo.png'));
    await sleep(250);
    clip.set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list', bytesOf('https://example.com/\r\n'));
    await sleep(250);
    clip.set_text(St.ClipboardType.CLIPBOARD, 'https://www.gnome.org');
    await sleep(400);

    const items = obj._store.items;
    log('items: ' + items.map(i => `${i.kind}:${i.kind === 'text' ? i.text.slice(0, 20) : i.kind === 'files' ? i.uris.length : i.mime}`).join(' | '));
    check(items.length === 6, `6 items recorded (got ${items.length})`);
    check(items[0].kind === 'text' && items[0].text === 'https://www.gnome.org', 'newest first');
    check(items.some(i => i.kind === 'image'), 'image recorded');
    check(items.filter(i => i.kind === 'files').length === 2, 'two file items recorded');
    check(!items.some(i => i.text === 'secret'), 'secret ignored');

    // Duplicate moves to top
    clip.set_text(St.ClipboardType.CLIPBOARD, 'Hello from the clipboard history 👋');
    await sleep(300);
    check(obj._store.items[0].text.startsWith('Hello') && obj._store.items.length === 6, 'duplicate moved to top');

    // Pin one
    obj._store.setPinned(obj._store.items.find(i => i.kind === 'image'), true);

    // Open the clipboard panel (Super+V handler)
    await obj._toggle('clipboard');
    await sleep(600);
    check(obj._panel.isOpen && obj._panel.activeTab === 'clipboard', 'panel open on clipboard tab');
    await screenshot('1-clipboard');

    // Expand "see more" on first card
    const page = obj._panel._pages.get('clipboard');
    const firstCard = page._list.get_first_child();
    const moreBtn = firstCard.child.get_first_child().get_last_child().get_first_child();
    moreBtn.emit('clicked', 0);
    await sleep(300);
    await screenshot('2-clipboard-more');

    // Scroll to the bottom to see files
    page._scroll.vadjustment.value = page._scroll.vadjustment.upper;
    await sleep(300);
    await screenshot('3-clipboard-bottom');

    for (const tab of ['emoji', 'kaomoji', 'symbols']) {
        obj._panel.showTab(tab);
        await sleep(500);
        await screenshot(`4-${tab}`);
    }
    obj._panel._search.text = 'cat';
    await sleep(400);
    await screenshot('5-search-cat');
    obj._panel._search.text = '';
    obj._panel.showTab('emoji');
    obj._panel._pages.get('emoji').showCategory(1);
    obj._settings.set_int('skin-tone', 3);
    await sleep(500);
    await screenshot('6-people-tone');
    obj._settings.set_int('skin-tone', 0);

    // Insert an emoji (no app focused: should just not crash), check recents
    await obj._insertText('😀', 'emoji');
    await obj._insertText('(◕‿◕)', 'kaomoji');
    await obj._insertText('Ω', 'symbols');
    check(obj._settings.get_strv('recent-emoji')[0] === '😀', 'recent emoji recorded');
    obj._panel.showTab('recent');
    await sleep(400);
    await screenshot('7-recent');

    // Paste a history item: sets clipboard
    obj._panel.close();
    const code = obj._store.items.find(i => i.text?.startsWith('function'));
    obj._pasteItem(code);
    await sleep(300);
    check((await getText()) === code.text, 'paste sets clipboard text');
    check(obj._store.items[0] === code, 'pasted item moved to top');
    const files = obj._store.items.find(i => i.kind === 'files' && i.uris.length === 4);
    log('files item: ' + JSON.stringify(files));
    log('mimes before: ' + global.display.get_selection().get_mimetypes(1).join(','));
    try { obj._pasteItem(files); } catch (e) { log('pasteItem threw ' + e + e.stack); }
    log('mimes right after: ' + global.display.get_selection().get_mimetypes(1).join(','));
    clip.set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list', bytesOf('file:///etc/hosts\r\n'));
    log('mimes after direct set: ' + global.display.get_selection().get_mimetypes(1).join(','));
    await sleep(300);
    log('mimes after files paste: ' + global.display.get_selection().get_mimetypes(1).join(','));
    const ul = await getContent('text/uri-list');
    check(ul && new TextDecoder().decode(ul.get_data()).includes('file:///etc/hosts'), 'paste sets uri-list for files');
    const img = obj._store.items.find(i => i.kind === 'image');
    obj._pasteItem(img);
    await sleep(400);
    const ib = await getContent('image/png');
    check(ib && ib.get_size() === png.length, 'paste restores image bytes');
    check(obj._store.items.length === 6, `no duplicates from our own pastes (${obj._store.items.length})`);

    // Clear all keeps pinned
    obj._store.clearUnpinned();
    check(obj._store.items.length === 1 && obj._store.items[0].pinned, 'clear all keeps pinned');
    await obj._toggle('clipboard');
    await sleep(400);
    obj._panel.close();

    // History off state
    obj._settings.set_boolean('history-enabled', false);
    await obj._toggle('clipboard');
    await sleep(400);
    await screenshot('8-history-off');
    obj._panel.close();
    obj._settings.set_boolean('history-enabled', true);
    obj._store.clearUnpinned();
    obj._store.remove(obj._store.items[0]);
    await obj._toggle('clipboard');
    await sleep(400);
    await screenshot('9-empty');
    obj._panel.close();

    // Disable restores Super+V; enable takes it again.
    Main.extensionManager.disableExtension(UUID);
    await sleep(300);
    check(kb.get_strv('toggle-message-tray').includes('<Super>v'), `disable restores Super+V: ${kb.get_strv('toggle-message-tray')}`);
    Main.extensionManager.enableExtension(UUID);
    await sleep(500);
    check(Main.extensionManager.lookup(UUID).state === 1, 're-enabled');
    check(!kb.get_strv('toggle-message-tray').includes('<Super>v'), 'Super+V taken again');
    // Persisted?
    clip.set_text(St.ClipboardType.CLIPBOARD, 'persist me');
    await sleep(900);
    Main.extensionManager.disableExtension(UUID);
    Main.extensionManager.enableExtension(UUID);
    await sleep(300);
    check(Main.extensionManager.lookup(UUID).stateObj._store.items.some(i => i.text === 'persist me'), 'history survives disable/enable (lock screen)');

    // Turning off while the first panel is still being built.
    let racer = Main.extensionManager.lookup(UUID).stateObj;
    const pending = racer._toggle('emoji');
    Main.extensionManager.disableExtension(UUID);
    check((await pending) === undefined && racer._panel === null, 'disable during first panel load leaves no panel');
    Main.extensionManager.enableExtension(UUID);
    // Copying right after enable is kept together with the saved history.
    for (let i = 0; i < 100 && !Main.extensionManager.lookup(UUID).stateObj?._store; i++)
        await sleep(5);
    log(`store loaded before copy: ${Main.extensionManager.lookup(UUID).stateObj._store._loaded}`);
    clip.set_text(St.ClipboardType.CLIPBOARD, 'copied while loading');
    await sleep(600);
    racer = Main.extensionManager.lookup(UUID).stateObj;
    const texts = racer._store.items.map(i => i.text);
    check(texts[0] === 'copied while loading' && texts.includes('persist me'), `early copy merged with saved history: ${texts.slice(0, 3)}`);
    Main.extensionManager.disableExtension(UUID);
    Main.extensionManager.enableExtension(UUID);
    await sleep(600);
    check(Main.extensionManager.lookup(UUID).stateObj._store.items.some(i => i.text === 'copied while loading'), 'merged history saved');
    await Main.extensionManager.lookup(UUID).stateObj._toggle('emoji');
    check(Main.extensionManager.lookup(UUID).stateObj._panel?.isOpen, 'panel opens after the race');
    Main.extensionManager.lookup(UUID).stateObj._panel.close();

    log(`DONE failures=${failures}`);
}

export default class Tester extends Extension {
    enable() { if (started) return; started = true; run().catch(e => log(`ERROR ${e}\n${e.stack}`)); }
    disable() {}
}
