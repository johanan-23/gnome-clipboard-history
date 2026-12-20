// The real preferences window, opened from the installed zip on the test
// display, against the running extension. Generic: list your rows in
// tests/ui/config.js (prefsRows), then add tests that click them.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {afterEach, describe, it} from 'node:test';

import config from './config.js';
import {ROOT} from './shell.js';
import {useShell} from './harness.js';

const ctx = useShell();
const hasPrefs = existsSync(join(ROOT, 'extension/prefs.js'));
let prefs = null;

afterEach(async () => {
    await prefs?.close();
    prefs = null;
});

describe('preferences', {skip: !hasPrefs && 'the extension has no prefs.js'}, () => {
    it('opens without an error', async () => {
        prefs = await ctx.sh.openPrefs();
        const {rows} = await prefs.state();
        await ctx.sh.shot('prefs');
        assert.deepEqual(prefs.problems(), []);
        assert.ok(rows.length > 0, 'the window has rows');
    });

    it('has a control for every setting', async () => {
        const keys = await ctx.sh.run('return T.settings?.settings_schema.list_keys().sort() ?? [];');
        const unlisted = keys.filter(key => !(key in (config.prefsRows ?? {})));
        assert.deepEqual(unlisted, [], 'add these keys to prefsRows in tests/ui/config.js');
        prefs = await ctx.sh.openPrefs();
        const {rows} = await prefs.state();
        const titles = new Set(rows.map(r => r.title));
        const missing = Object.entries(config.prefsRows ?? {})
            .filter(([, title]) => title !== null && !titles.has(title))
            .map(([key, title]) => `${key}: "${title}"`);
        assert.deepEqual(missing, [], `rows not found; the window has: ${[...titles].join(', ')}`);
    });
});
