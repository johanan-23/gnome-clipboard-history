// Test driver for the GIF tab: only ever installed into the throwaway headless shell
// by tests/run-headless.sh, talking to tests/gif-mock/server.py (never the real services).
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const UUID = 'clipboard-emoji@johanan.in';
const OUT = GLib.getenv('TEST_OUT');
const MOCK = GLib.getenv('GIF_MOCK');
const MOCK_LOG = GLib.getenv('GIF_MOCK_LOG');
const MEDIA = GLib.getenv('GIF_MOCK_MEDIA');
const log = m => console.log(`TESTER: ${m}`);
const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { r(); return GLib.SOURCE_REMOVE; }));
let failures = 0;
let started = false;
const check = (cond, what) => { log(`${cond ? 'PASS' : 'FAIL'} ${what}`); if (!cond) failures++; };

async function waitFor(cond, ms = 4000) {
    for (let t = 0; t < ms; t += 50) {
        if (cond())
            return true;
        await sleep(50);
    }
    return cond();
}

function screenshot(name) {
    return new Promise(resolve => {
        const stream = Gio.File.new_for_path(`${OUT}/${name}.png`).replace(null, false, Gio.FileCreateFlags.NONE, null);
        new Shell.Screenshot().screenshot(false, stream, (ss, res) => {
            try { ss.screenshot_finish(res); } catch (e) { log(`screenshot error ${e}`); }
            stream.close(null);
            resolve();
        });
    });
}

function requests() {
    try {
        const [, bytes] = GLib.file_get_contents(MOCK_LOG);
        return new TextDecoder().decode(bytes).split('\n').filter(Boolean).map(l => JSON.parse(l));
    } catch {
        return [];
    }
}
const apiRequests = () => requests().filter(r => !r.path.startsWith('/media/'));
const clearLog = () => GLib.file_set_contents(MOCK_LOG, '');

const clip = St.Clipboard.get_default();
const getText = () => new Promise(r => clip.get_text(St.ClipboardType.CLIPBOARD, (c, t) => r(t)));
const getContent = mime => new Promise(r => clip.get_content(St.ClipboardType.CLIPBOARD, mime, (c, b) => r(b ? new GLib.Bytes(b.get_data()) : null)));

function countFiles(path) {
    const dir = Gio.File.new_for_path(path);
    if (!dir.query_exists(null))
        return 0;
    const e = dir.enumerate_children('standard::name', 0, null);
    let n = 0;
    while (e.next_file(null))
        n++;
    e.close(null);
    return n;
}

async function run() {
    await sleep(2500);
    Main.overview.hide();
    check(Boolean(MOCK), `mock server at ${MOCK}`);
    let obj = Main.extensionManager.lookup(UUID).stateObj;
    const s = obj._settings;
    const cacheDir = GLib.build_filenamev([GLib.get_user_cache_dir(), UUID, 'gifs']);
    const mock = () => {
        const client = obj._getGifClient(true);
        client.setBase('klipy', `${MOCK}/klipy/v2`);
        client.setBase('giphy', `${MOCK}/giphy/v1/gifs`);
        return client;
    };
    const page = () => obj._panel._pages.get('gif');
    const openGif = async () => {
        if (!obj._panel?.isOpen)
            await obj._toggle('emoji');
        obj._panel.showTab('gif');
        await sleep(300);
    };
    const tiles = () => page().tiles;
    const msg = () => page()._message.visible ? `${page()._messageTitle.text} | ${page()._messageBody.text}` : '';

    // 1. Off by default: no client, no requests.
    check(s.get_boolean('gif-enabled') === false, 'GIF search is off by default');
    check(obj._panel === null, 'panel not built before first use');
    await obj._toggle('emoji');
    await sleep(300);
    check(obj._panel._tabButtons.has('gif'), 'GIF tab exists');
    const order = [...obj._panel._tabButtons.keys()].join(',');
    check(order === 'recent,emoji,gif,kaomoji,symbols,clipboard', `tab order ${order}`);
    await openGif();
    check(msg().startsWith('GIFs are off'), `off message: ${msg()}`);
    check(obj._gifClient === null, 'no GIF client while off');
    check(apiRequests().length === 0, 'no network requests while off');
    check(obj._panel._search.hint_text === 'Search GIFs', `hint while off: ${obj._panel._search.hint_text}`);
    await screenshot('gif-1-off');

    // 2. On, no key.
    s.set_boolean('gif-enabled', true);
    await sleep(300);
    mock();
    check(msg().startsWith('Add a KLIPY API key'), `no key message: ${msg()}`);
    check(apiRequests().length === 0, 'no requests without a key');
    check(page()._messageButton.visible && page()._messageButton.label === 'Open preferences', 'Open preferences button');
    check(obj._panel._search.hint_text === 'Search KLIPY', `hint follows the setting: ${obj._panel._search.hint_text}`);
    await screenshot('gif-2-nokey');

    // 3. Key set: trending.
    s.set_string('gif-api-key-klipy', 'testkey');
    check(await waitFor(() => tiles().length === 24), `24 trending tiles (got ${tiles().length})`);
    obj._panel.showTab('gif');
    check(obj._panel._search.hint_text === 'Search KLIPY', `KLIPY hint: ${obj._panel._search.hint_text}`);
    check(page()._attribution.text === 'Powered by KLIPY', 'KLIPY attribution');
    check(page()._title.text === 'Trending', 'Trending title');
    let req = apiRequests()[0];
    check(req?.path === '/klipy/v2/featured', `featured endpoint: ${req?.path}`);
    check(req?.q.key === 'testkey' && req?.q.limit === '24' && req?.q.contentfilter === 'medium', `featured params ${JSON.stringify(req?.q)}`);
    check(/^[a-z]{2}_[A-Z]{2}$/.test(req?.q.locale ?? ''), `locale ${req?.q.locale}`);
    check(req?.ua === 'GNOME-Shell-Clipboard-Emoji', `user agent ${req?.ua}`);
    check(await waitFor(() => tiles().every(t => t.actor.has_style_class_name('loaded')), 6000), 'all previews loaded');
    const heights = page()._columns.map(c => c.height);
    check(Math.abs(heights[0] - heights[1]) <= 200, `masonry columns balanced ${heights}`);
    check(tiles()[0].actor.accessible_name === 'trending gif 0', `accessible name ${tiles()[0].actor.accessible_name}`);
    await screenshot('gif-3-trending');

    // 4. Focus plays the animation; leaving stops it.
    page().focusFirst();
    check(await waitFor(() => tiles()[0].playing), 'focused tile animates');
    await sleep(250);
    await screenshot('gif-4-playing');
    tiles()[1].actor.grab_key_focus();
    check(await waitFor(() => !tiles()[0].playing && tiles()[1].playing), 'focus moves the animation');
    obj._panel._search.grab_key_focus();
    check(await waitFor(() => !tiles().some(t => t.playing)), 'nothing animates without focus or hover');

    // 5. Infinite scroll, then the end.
    clearLog();
    const adj = page()._scroll.vadjustment;
    adj.value = adj.upper;
    check(await waitFor(() => tiles().length === 48), `page 2 loaded (${tiles().length})`);
    await sleep(300);
    adj.value = adj.upper;
    check(await waitFor(() => tiles().length === 60), `page 3 loaded (${tiles().length})`);
    const before = apiRequests().length;
    await sleep(300);
    adj.value = adj.upper;
    await sleep(500);
    check(apiRequests().length === before && page()._next === null, 'stops at the end');
    check(apiRequests().some(r => r.q.pos === '48'), 'pos cursor sent');

    // 6. Search, debounced.
    clearLog();
    for (const t of ['d', 'do', 'dog']) {
        obj._panel._search.text = t;
        await sleep(60);
    }
    check(await waitFor(() => tiles().length === 24 && tiles()[0]._gif.title.startsWith('dog')), 'dog results');
    const searches = apiRequests().filter(r => r.path === '/klipy/v2/search');
    check(searches.length === 1 && searches[0].q.q === 'dog', `one debounced search: ${JSON.stringify(searches.map(r => r.q.q))}`);
    check(obj._panel.activeTab === 'gif', 'typing stays on the GIF tab');
    check(page()._title.text === 'Search results', 'search title');
    await waitFor(() => tiles().every(t => t.actor.has_style_class_name('loaded')), 4000);
    await screenshot('gif-5-search');

    obj._panel._search.text = 'nothing';
    check(await waitFor(() => msg().startsWith('No results')), `no results: ${msg()}`);
    obj._panel._search.text = 'boom';
    check(await waitFor(() => msg().startsWith('Couldn\'t load GIFs')), `server error: ${msg()}`);
    check(page()._messageButton.label === 'Try again', 'Try again button');
    check(page()._messageIcon.icon_name === 'dialog-warning-symbolic', `error icon ${page()._messageIcon.icon_name} gicon=${page()._messageIcon.gicon?.to_string()}`);
    await screenshot('gif-6-error');
    obj._panel._search.text = '';
    check(await waitFor(() => tiles().length === 24 && page()._title.text === 'Trending'), 'back to trending');

    // 7. Paste as link (default) and as image.
    const historyBefore = obj._store.items.length;
    const gif = tiles()[0]._gif;
    await obj._insertGif(gif);
    await sleep(200);
    check(!obj._panel.isOpen, 'panel closes after choosing a GIF');
    check((await getText()) === gif.full.url, `link pasted: ${await getText()}`);
    s.set_string('gif-paste-mode', 'image');
    await obj._insertGif(gif);
    await sleep(300);
    const mimes = global.display.get_selection().get_mimetypes(1);
    const gifBytes = await getContent('image/gif');
    const expected = GLib.file_get_contents(`${MEDIA}/full0.gif`)[1];
    check(mimes.includes('image/gif') && gifBytes?.get_size() === expected.length, `image pasted (${mimes}, ${gifBytes?.get_size()} vs ${expected.length})`);
    await sleep(600);
    check(obj._store.items.length === historyBefore, `our GIF pastes stay out of history (${obj._store.items.length})`);
    s.set_string('gif-paste-mode', 'link');

    // 8. Bad key.
    s.set_string('gif-api-key-klipy', 'badkey');
    await openGif();
    check(await waitFor(() => msg().includes('API key was not accepted')), `bad key: ${msg()}`);
    s.set_string('gif-api-key-klipy', 'testkey');

    // 9. GIPHY.
    clearLog();
    s.set_string('gif-provider', 'giphy');
    await sleep(200);
    check(msg().startsWith('Add a GIPHY API key'), `GIPHY key needed: ${msg()}`);
    s.set_string('gif-api-key-giphy', 'testkey');
    check(await waitFor(() => tiles().length === 24 && tiles()[0]._gif.id === 'g0'), 'GIPHY trending');
    obj._panel.showTab('gif');
    check(obj._panel._search.hint_text === 'Search GIPHY', 'GIPHY hint');
    check(page()._attribution.text === 'Powered by GIPHY', 'GIPHY attribution');
    req = apiRequests().find(r => r.path.startsWith('/giphy'));
    check(req?.path === '/giphy/v1/gifs/trending' && req.q.api_key === 'testkey' && req.q.rating === 'pg' && req.q.offset === '0',
        `GIPHY trending params ${JSON.stringify(req)}`);
    page()._scroll.vadjustment.value = page()._scroll.vadjustment.upper;
    check(await waitFor(() => tiles().length === 48), `GIPHY page 2 (${tiles().length})`);
    check(apiRequests().some(r => r.q.offset === '24'), 'GIPHY offset sent');
    obj._panel._search.text = 'cat';
    check(await waitFor(() => tiles().length === 24 && tiles()[0]._gif.title.startsWith('cat')), 'GIPHY search');
    req = apiRequests().find(r => r.path === '/giphy/v1/gifs/search');
    check(req?.q.q === 'cat' && /^[a-z]{2}$/.test(req.q.lang), `GIPHY search params ${JSON.stringify(req?.q)}`);
    await waitFor(() => tiles().every(t => t.actor.has_style_class_name('loaded')), 4000);
    await screenshot('gif-7-giphy');
    obj._panel._search.text = '';
    clearLog();
    s.set_string('gif-content-filter', 'high');
    check(await waitFor(() => apiRequests().some(r => r.q.rating === 'g')), 'strict filter sends rating=g');
    await waitFor(() => tiles().length === 24);

    // 10. Light style.
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    iface.set_string('color-scheme', 'prefer-light');
    await sleep(800);
    await openGif();
    await waitFor(() => tiles().every(t => t.actor.has_style_class_name('loaded')), 4000);
    await screenshot('gif-8-light');
    iface.reset('color-scheme');
    await sleep(500);

    // 11. Service unreachable.
    obj._gifClient.setBase('giphy', 'http://127.0.0.1:9');
    s.set_string('gif-content-filter', 'medium');
    check(await waitFor(() => msg().startsWith('Couldn\'t load GIFs'), 8000), `offline: ${msg()}`);
    obj._gifClient.setBase('giphy', `${MOCK}/giphy/v1/gifs`);
    page()._messageButton.emit('clicked', 0);
    check(await waitFor(() => tiles().length === 24), 'Try again recovers');

    // 12. Turning GIFs off again.
    s.set_boolean('gif-enabled', false);
    await sleep(200);
    check(msg().startsWith('GIFs are off') && tiles().length === 0, 'turning off clears results');
    s.set_boolean('gif-enabled', true);
    check(await waitFor(() => tiles().length === 24), 'turning on reloads');

    // 13. Disable cleans up the cache and survives mid-load.
    check(countFiles(cacheDir) > 0, `cache has files (${countFiles(cacheDir)})`);
    Main.extensionManager.disableExtension(UUID);
    await sleep(300);
    check(countFiles(cacheDir) === 0, `disable clears the GIF cache (${countFiles(cacheDir)})`);
    for (let i = 0; i < 3; i++) {
        Main.extensionManager.enableExtension(UUID);
        await sleep(200);
        obj = Main.extensionManager.lookup(UUID).stateObj;
        await obj._toggle('emoji');
        mock();
        obj._panel.showTab('gif');
        await sleep(60 * i);
        Main.extensionManager.disableExtension(UUID);
        await sleep(200);
    }
    Main.extensionManager.enableExtension(UUID);
    await sleep(300);
    check(Main.extensionManager.lookup(UUID).state === 1, 'enabled after disable-while-loading cycles');
    obj = Main.extensionManager.lookup(UUID).stateObj;
    await obj._toggle('emoji');
    mock();
    await openGif();
    check(await waitFor(() => tiles().length === 24), `works after re-enable (${tiles().length} ${msg()} ${obj._panel.activeTab} ${page().actor.mapped})`);
    obj._panel.close();
    const real = requests().filter(r => !r.path.startsWith('/klipy') && !r.path.startsWith('/giphy') && !r.path.startsWith('/media'));
    check(real.length === 0, 'only mock routes requested');

    log(`DONE failures=${failures}`);
}

export default class Tester extends Extension {
    enable() { if (started) return; started = true; run().catch(e => { failures++; log(`ERROR ${e}\n${e.stack}`); log(`DONE failures=${failures}`); }); }
    disable() {}
}
