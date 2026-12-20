// The popup, driven with the real shortcuts and real clicks.
import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {useShell} from './harness.js';

const ctx = useShell();

const copy = text => `
    T.St.Clipboard.get_default().set_text(T.St.ClipboardType.CLIPBOARD, ${JSON.stringify(text)});
    await T.waitFor(() => T.ext._store.items[0]?.text === ${JSON.stringify(text)}, {what: 'the copy in the history'});
`;

describe('panel', () => {
    it('Super+V shows copied text, Escape closes it', async () => {
        const {sh} = ctx;
        const state = await sh.run(`
            ${copy('first copy')}
            ${copy('second copy')}
            await T.key('v', ['Super_L']);
            await T.waitFor(() => T.panel?.isOpen, {what: 'the panel to open'});
            await T.settle(T.panel);
            return {
                tab: T.panel.activeTab,
                showing: T.showing(T.panel),
                first: T.showing(T.byLabel(T.panel, 'second copy')),
                second: T.showing(T.byLabel(T.panel, 'first copy')),
            };
        `);
        assert.deepEqual(state, {tab: 'clipboard', showing: true, first: true, second: true});
        await sh.shot('panel-clipboard');
        const open = await sh.run(`
            await T.key('Escape');
            await T.waitFor(() => !T.panel.isOpen, {what: 'Escape to close the panel'});
            return T.panel.isOpen;
        `);
        assert.equal(open, false);
    });

    it('Super+. opens the emoji tab', async () => {
        const {sh} = ctx;
        const tab = await sh.run(`
            await T.key('period', ['Super_L']);
            await T.waitFor(() => T.panel?.isOpen, {what: 'the panel to open'});
            await T.settle(T.panel);
            return T.panel.activeTab;
        `);
        assert.notEqual(tab, 'clipboard');
        await sh.shot('panel-emoji');
    });

    it('takes Super+V from the notification list and gives it back', async () => {
        const {sh} = ctx;
        const tray = () => sh.run(`
            return new T.Gio.Settings({schema_id: 'org.gnome.shell.keybindings'})
                .get_strv('toggle-message-tray').map(a => a.toLowerCase());
        `);
        assert.ok(!(await tray()).includes('<super>v'), 'Super+V is still bound to the notification list');
        await sh.disable();
        assert.ok((await tray()).includes('<super>v'), 'Super+V was not given back on disable');
        await sh.enable();
    });

    // The lifecycle snapshot compares two disabled states, so a binding that
    // every disable leaves behind looks the same in both. Check the names.
    // Shell 51 keeps a removed name with action mode NONE (0).
    it('removes both shortcuts on disable', async () => {
        const {sh} = ctx;
        const bound = () => sh.run(`
            return ['clipboard-shortcut', 'emoji-shortcut']
                .filter(name => Boolean(T.Main.wm._allowedKeybindings?.[name]));
        `);
        assert.deepEqual(await bound(), ['clipboard-shortcut', 'emoji-shortcut']);
        await sh.disable();
        assert.deepEqual(await bound(), [], 'shortcuts still bound after disable');
        await sh.enable();
    });

    it('top-bar icon follows its setting and opens the history', async () => {
        const {sh} = ctx;
        assert.equal(await sh.run('return Boolean(T.indicator());'), false);
        await sh.setting('show-indicator', true);
        const open = await sh.run(`
            await T.waitFor(() => T.indicator(), {what: 'the top-bar icon'});
            await T.clickActor(T.indicator());
            await T.waitFor(() => T.panel?.isOpen, {what: 'the panel to open from the icon'});
            return T.panel.activeTab;
        `);
        assert.equal(open, 'clipboard');
        await sh.shot('panel-from-indicator');
        await sh.run('await T.quiet();');
        await sh.setting('show-indicator', false);
        assert.equal(await sh.run('return Boolean(T.indicator());'), false);
    });

    it('turning history off clears unpinned items', async () => {
        const {sh} = ctx;
        const left = await sh.run(`
            ${copy('to be cleared')}
            T.settings.set_boolean('history-enabled', false);
            await T.waitFor(() => T.ext._store.items.length === 0, {what: 'the history to clear'});
            return T.ext._store.items.length;
        `);
        assert.equal(left, 0);
    });
});
