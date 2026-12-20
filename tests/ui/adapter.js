// The one file of the test kit that knows about this extension. It runs
// inside the test GNOME Shell, next to tools/headless-helper/extension.js.

// Main.panel.addToStatusArea(this.uuid, ...) when show-indicator is on.
export const indicatorRole = 'clipboard-emoji@johanan.in';

// T.panel: the popup (built on first use, so null until then).
export function extend(T) {
    Object.defineProperty(T, 'panel', {get: () => T.ext?._panel ?? null, configurable: true});
}

export function ready(T) {
    return Boolean(T.ext?._store);
}

export async function quiet(T) {
    if (T.panel?.isOpen) {
        T.panel.close();
        await T.waitFor(() => !T.panel?.isOpen, {what: 'the panel to close'});
    }
}
