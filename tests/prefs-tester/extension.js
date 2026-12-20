// Test driver: opens each preferences page inside the throwaway headless shell (through
// tests/prefs-harness.js) and screenshots it. Test-only code, never shipped.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const UUID = 'clipboard-emoji@johanan.in';
const OUT = GLib.getenv('TEST_OUT');
const log = m => console.log(`TESTER: ${m}`);
const sleep = ms => new Promise(r => GLib.timeout_add(0, ms, () => { r(); return false; }));
let failures = 0;
const check = (cond, what) => { log(`${cond ? 'PASS' : 'FAIL'} ${what}`); if (!cond) failures++; };
function shot(name) {
    return new Promise(resolve => {
        const stream = Gio.File.new_for_path(`${OUT}/${name}.png`).replace(null, false, 0, null);
        new Shell.Screenshot().screenshot(false, stream, (ss, res) => { ss.screenshot_finish(res); stream.close(null); resolve(); });
    });
}

let started = false;
async function run() {
    await sleep(2000);
    Main.overview.hide();
    const ext = Main.extensionManager.lookup(UUID);
    const harnessPath = GLib.getenv('PREFS_HARNESS');
    for (const [page, mode] of [['Clipboard'], ['Emoji'], ['GIF', 'check']]) {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE});
        // The Extensions app loads gnome-shell's private Shew library for the prefs base class.
        launcher.setenv('GI_TYPELIB_PATH', '/usr/lib64/gnome-shell/girepository-1.0', true);
        launcher.setenv('LD_LIBRARY_PATH', '/usr/lib64/gnome-shell', true);
        launcher.setenv('GTK_A11Y', 'none', true);
        const proc = launcher.spawnv(['gjs', '-m', harnessPath, ext.path, page, mode ?? '']);
        const output = new Promise(resolve => proc.communicate_utf8_async(null, null, (p, res) => resolve(p.communicate_utf8_finish(res)[1])));
        await sleep(2500);
        await shot(`prefs-${page.toLowerCase()}`);
        const text = await output;
        for (const line of text.split('\n').filter(l => l.includes('harness:') || l.includes('ERROR') || l.includes('Error') || l.includes('CRITICAL')))
            log(`  ${line}`);
        check(text.includes(`page ${page} found true`), `${page} page opens`);
        check(!/JS ERROR|Error:|CRITICAL/.test(text), `${page} page has no errors`);
        if (mode === 'check') {
            check(text.includes('key row title KLIPY API key sensitive false'), 'key row disabled while GIFs are off');
            check(text.includes('after provider change GIPHY API key sensitive true'), 'key row follows provider and switch');
            check(text.includes("giphy key saved 'abc123'"), 'apply saves the trimmed key');
            check(text.includes("back to KLIPY API key text ''"), 'each provider keeps its own key');
            check(text.includes('Service=1'), 'service combo follows the setting');
        }
    }
    log(`DONE failures=${failures}`);
}
export default class T extends Extension {
    enable() { if (started) return; started = true; run().catch(e => log(`ERROR ${e}\n${e.stack}`)); }
    disable() {}
}
