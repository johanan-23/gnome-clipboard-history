// Opens the extension's preferences on one page, the way the Extensions app does,
// so a headless shell can screenshot it. Started by tests/prefs-tester.
// Usage: gjs -m prefs-harness.js <extension-dir> <page title> [check]
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio.Resource.load('/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource')._register();

const [dir, pageTitle, mode] = ARGV;
const metadata = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(`${dir}/metadata.json`)[1]));
metadata.path = dir;
metadata.dir = Gio.File.new_for_path(dir);
const {ExtensionPreferences} = await import('resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js');
const {default: Prefs} = await import(`file://${dir}/prefs.js`);

Adw.init();
const loop = GLib.MainLoop.new(null, false);
const prefs = new Prefs(metadata);
console.log(`harness: base class ok ${prefs instanceof ExtensionPreferences}`);
const window = new Adw.PreferencesWindow({title: metadata.name});
await prefs.fillPreferencesWindow(window);
const pages = [];
for (let child = window.visible_page?.get_parent()?.get_first_child(); child; child = child.get_next_sibling())
    pages.push(child);
window.connect('close-request', () => loop.quit());
window.present();

function find(widget, test) {
    if (test(widget))
        return widget;
    for (let c = widget.get_first_child(); c; c = c.get_next_sibling()) {
        const found = find(c, test);
        if (found)
            return found;
    }
    return null;
}

GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
    const page = find(window, w => w instanceof Adw.PreferencesPage && w.title === pageTitle);
    console.log(`harness: page ${pageTitle} found ${Boolean(page)}`);
    if (page)
        window.visible_page = page;
    if (mode === 'check' && page) {
        const settings = prefs.getSettings();
        const keyRow = find(page, w => w instanceof Adw.PasswordEntryRow);
        console.log(`harness: key row title ${keyRow?.title} sensitive ${keyRow?.sensitive}`);
        settings.set_boolean('gif-enabled', true);
        settings.set_string('gif-provider', 'giphy');
        console.log(`harness: after provider change ${keyRow?.title} sensitive ${keyRow?.sensitive}`);
        keyRow.text = '  abc123  ';
        keyRow.emit('apply');
        console.log(`harness: giphy key saved '${settings.get_string('gif-api-key-giphy')}'`);
        const combos = [];
        find(page, w => {
            if (w instanceof Adw.ComboRow)
                combos.push(`${w.title}=${w.selected}`);
            return false;
        });
        console.log(`harness: combos ${combos.join(', ')}`);
        settings.set_string('gif-provider', 'klipy');
        console.log(`harness: back to ${keyRow?.title} text '${keyRow?.text}'`);
    }
    return GLib.SOURCE_REMOVE;
});
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
    window.close();
    return GLib.SOURCE_REMOVE;
});
loop.run();
