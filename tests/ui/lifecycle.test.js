// Enable, disable and the lock screen: the rules extensions.gnome.org
// review enforces, checked on the running extension. Generic: works for
// any extension without changes. Add extension-specific checks in other
// files.
import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {METADATA} from './shell.js';
import {useShell} from './harness.js';

const ctx = useShell();
const keepsRunningLocked = (METADATA['session-modes'] ?? []).includes('unlock-dialog');

// What is left in the Shell with the extension disabled.
async function disabledSnapshot(sh) {
    await sh.disable();
    await sh.run('await T.quiet();');
    return sh.run('return T.snapshot();');
}

describe('lifecycle', () => {
    it('enables without an error', async () => {
        const {sh} = ctx;
        const state = await sh.run('return {active: T.active, error: T.extension.error ?? ""};');
        assert.deepEqual(state, {active: true, error: ''});
        await sh.shot('enabled');
    });

    it('removes everything it added when disabled', async () => {
        const {sh} = ctx;
        const before = await disabledSnapshot(sh);
        await sh.enable();
        await sh.run('await T.quiet();');
        const on = await sh.run('return T.snapshot();');
        const after = await disabledSnapshot(sh);
        assert.deepEqual(after, before,
            `disable() left something behind (enabled it was ${JSON.stringify(on)})`);
        await sh.enable();
    });

    // A signal handler left connected in disable() runs on destroyed actors
    // the next time the setting changes, and the Shell logs it.
    it('stops reacting to its settings once disabled', async () => {
        const {sh} = ctx;
        await sh.disable();
        const changed = await sh.run(`
            const s = T.settings;
            if (!s)
                return [];
            const changed = [];
            for (const key of s.settings_schema.list_keys()) {
                const now = s.get_value(key);
                const type = now.get_type_string();
                const value = now.recursiveUnpack();
                const next = type === 'b' ? !value
                    : ['i', 'u', 'x', 't', 'd', 'n', 'q', 'y'].includes(type) ? value + 1
                    : type === 's' ? value + 'x'
                    : type === 'as' ? [...value, 'x'] : undefined;
                if (next === undefined)
                    continue;
                const schemaKey = s.settings_schema.get_key(key);
                let variant = new T.GLib.Variant(type, next);
                if (!schemaKey.range_check(variant)) {
                    // A string with fixed choices: take another allowed one.
                    const [kind, allowed] = schemaKey.get_range().recursiveUnpack();
                    const other = kind === 'enum' ? allowed.find(choice => choice !== value) : undefined;
                    variant = type === 's' ? other !== undefined && new T.GLib.Variant('s', other)
                        : new T.GLib.Variant(type, type === 'b' ? value : value - 1);
                }
                if (!variant || !schemaKey.range_check(variant))
                    continue;
                s.set_value(key, variant);
                changed.push(key);
            }
            T.Gio.Settings.sync();
            await T.wait(300);
            for (const key of changed)
                s.reset(key);
            T.Gio.Settings.sync();
            await T.wait(100);
            return changed;
        `);
        assert.deepEqual(sh.logProblems(), [], `changing ${changed.join(', ')} while disabled ran extension code`);
        await sh.enable();
    });

    it('survives ten quick disable and enable cycles', async () => {
        const {sh} = ctx;
        const before = await disabledSnapshot(sh);
        await sh.run(`
            for (let i = 0; i < 10; i++) {
                T.Main.extensionManager.enableExtension(T.uuid);
                await T.wait(20);
                T.Main.extensionManager.disableExtension(T.uuid);
                await T.wait(20);
            }
        `);
        await sh.run('await T.waitFor(() => !T.active, {what: "the last disable"}); await T.quiet();');
        const after = await sh.run('return T.snapshot();');
        assert.deepEqual(after, before, 'quick cycles left something behind');
        await sh.enable();
        assert.equal(await sh.run('return T.extension.error ?? "";'), '');
    });

    it(keepsRunningLocked ? 'keeps running on the lock screen' : 'is disabled on the lock screen and comes back',
        async t => {
            const {sh} = ctx;
            // Shell builds its lock screen only when LoginManager.canLock():
            // GDM on the system bus and systemd seats. CI containers have
            // neither, so there is nothing to lock; say so instead of failing.
            if (!await sh.run('return Boolean(T.Main.screenShield);')) {
                t.skip('this GNOME Shell cannot lock (no GDM or systemd, as in CI containers)');
                return;
            }
            await sh.run('await T.lock();');
            const locked = await sh.run('return {locked: T.locked, active: T.active};');
            await sh.shot('locked');
            assert.deepEqual(locked, {locked: true, active: keepsRunningLocked});
            await sh.run('await T.unlock();');
            await sh.run('await T.waitFor(() => T.ready(), {timeout: 10000, what: "the extension after unlock"});');
            assert.equal(await sh.run('return T.extension.error ?? "";'), '');
        });
});
