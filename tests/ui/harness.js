// Shared hooks for the UI tests. Each test file calls useShell() once.
//
// Every test starts from reset(): default settings, the extension's folders
// emptied, no menus or windows. After each test the Shell log must be free
// of errors and warnings from the extension, and a failed test leaves
// tests/ui/output/FAILED-<name>.png to look at.
import assert from 'node:assert/strict';
import {after, afterEach, before, beforeEach} from 'node:test';

import {Shell} from './shell.js';

export function useShell({reset = true} = {}) {
    const ctx = {sh: null};
    before(() => {
        ctx.sh = new Shell();
    });
    if (reset) {
        beforeEach(async () => {
            await ctx.sh.reset();
        });
    }
    afterEach(async t => {
        const sh = ctx.sh;
        if (!sh)
            return;
        if (!t.passed) {
            const name = `FAILED-${t.fullName ?? t.name}`.replace(/[^\w.-]+/g, '_').slice(0, 120);
            await sh.shot(name).catch(() => {});
        }
        const problems = sh.logProblems();
        sh.markLog();
        assert.deepEqual(problems, [], 'the Shell logged problems during this test');
    });
    after(async () => {
        await ctx.sh?.run('await T.quiet();').catch(() => {});
    });
    return ctx;
}
