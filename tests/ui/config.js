// Node-side settings of the UI kit for this extension. tests/ui/shell.js
// reads this file; nothing else in the kit needs editing.

export default {
    // History lives in data/, downloaded GIF previews in cache/.
    dataDirs: {
        data: ['clipboard-emoji@johanan.in'],
        config: [],
        cache: ['clipboard-emoji@johanan.in'],
    },

    // The preferences row title for each GSettings key. null means no row
    // of its own, on purpose.
    prefsRows: {
        'history-enabled': 'Clipboard history',
        'history-size': 'Items to keep',
        'max-item-size': 'Largest item (MB)',
        'keep-after-restart': 'Keep history after restart',
        'auto-paste': 'Paste automatically',
        'ignore-secrets': 'Ignore passwords',
        // The Clear button bumps this counter.
        'clear-request': 'Clear everything except pinned items',
        'skin-tone': 'Skin tone',
        'keep-open-after-emoji': 'Keep the panel open',
        // Filled by using the panel; the Clear button on this row resets them.
        'recent-emoji': 'Most recently used',
        'recent-kaomoji': 'Most recently used',
        'recent-symbols': 'Most recently used',
        'gif-enabled': 'Search GIFs online',
        'gif-provider': 'Service',
        // One key row, titled after the chosen service (KLIPY by default).
        'gif-api-key-klipy': 'KLIPY API key',
        'gif-api-key-giphy': null,
        'gif-content-filter': 'Content filter',
        'gif-paste-mode': 'Paste as',
        'clipboard-shortcut': 'Open clipboard history',
        'emoji-shortcut': 'Open emoji panel',
        'free-conflicting-shortcuts': 'Take over Super+V',
        // Internal: what was borrowed from toggle-message-tray, restored on disable.
        'freed-shortcuts': null,
        'show-indicator': 'Show icon in the top bar',
        'position': 'Open the panel',
    },

    ignoredLog: [],
};
