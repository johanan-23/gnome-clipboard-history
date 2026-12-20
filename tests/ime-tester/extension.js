// Test driver: measures how long an emoji insert takes to reach a real Wayland app.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const OUT = GLib.getenv('TEST_OUT');
const LOG = `${OUT}/client.log`;
const log = m => console.log(`TESTER: ${m}`);
const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { r(); return GLib.SOURCE_REMOVE; }));
const now = () => GLib.get_monotonic_time();

function lastLine() {
    try {
        const [, bytes] = GLib.file_get_contents(LOG);
        const lines = new TextDecoder().decode(bytes).trim().split('\n').filter(Boolean);
        const last = lines.at(-1);
        if (!last) return null;
        const i = last.indexOf(' ');
        return {t: Number(last.slice(0, i)), text: last.slice(i + 1)};
    } catch { return null; }
}

async function trial(obj, keepOpen, label) {
    obj._settings.set_boolean('keep-open-after-emoji', keepOpen);
    const before = lastLine()?.text ?? '';
    await obj._toggle('emoji');
    await sleep(400);
    log(`${label}: panel open=${obj._panel.isOpen} imFocus=${!!Main.inputMethod.currentFocus}`);
    const t0 = now();
    const p = obj._insertText('😀', 'emoji');
    let got = null;
    for (let i = 0; i < 120 && !got; i++) {
        await sleep(25);
        const l = lastLine();
        if (l && l.text !== before && l.text.endsWith('😀')) got = l;
    }
    await p;
    log(`${label}: ${got ? `arrived after ${((got.t - t0) / 1000).toFixed(0)} ms` : 'NOT delivered within 3 s'} (panel open after=${obj._panel.isOpen})`);
    if (obj._panel.isOpen) {
        obj._panel.close();
        await sleep(300);
        const l = lastLine();
        if (!got && l && l.text !== before)
            log(`${label}: arrived only after closing the panel, ${((l.t - t0) / 1000).toFixed(0)} ms`);
    }
    await sleep(300);
}

async function run() {
    await sleep(2000);
    Main.overview.hide();
    await sleep(800);
    const obj = Main.extensionManager.lookup('clipboard-emoji@johanan.in').stateObj;
    log(`WAYLAND_DISPLAY=${GLib.getenv('WAYLAND_DISPLAY')}`);
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDERR_MERGE | Gio.SubprocessFlags.STDOUT_PIPE});
    launcher.setenv('GTK_A11Y', 'none', true);
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    const proc = launcher.spawnv(['python3', GLib.getenv('CLIENT'), LOG]);
    proc.communicate_utf8_async(null, null, (p, res) => log(`client exited: ${p.communicate_utf8_finish(res)[1]}`));
    for (let i = 0; i < 150 && !global.display.focus_window; i++) await sleep(100);
    for (let i = 0; i < 40 && !Main.inputMethod.currentFocus; i++) await sleep(100);
    log(`windows: ${global.get_window_actors().map(a => a.meta_window.get_title())}`);
    global.get_window_actors().at(-1)?.meta_window.activate(global.get_current_time());
    await sleep(500);
    for (let i = 0; i < 40 && !Main.inputMethod.currentFocus; i++) await sleep(100);
    log(`focus window: ${global.display.focus_window?.get_title()}`);
    log(`client focused=${!!global.display.focus_window} imFocus=${!!Main.inputMethod.currentFocus}`);
    for (let n = 1; n <= 3; n++) await trial(obj, true, `keep-open #${n}`);
    for (let n = 1; n <= 2; n++) await trial(obj, false, `close #${n}`);
    log('DONE');
}

export default class Tester extends Extension {
    enable() { run().catch(e => log(`ERROR ${e}\n${e.stack}`)); }
    disable() {}
}
