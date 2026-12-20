import js from '@eslint/js';
import globals from 'globals';

// Globals that GJS and GNOME Shell provide to extension code.
const gjs = {
    global: 'readonly',
    log: 'readonly',
    logError: 'readonly',
    print: 'readonly',
    printerr: 'readonly',
    imports: 'readonly',
    console: 'readonly',
    TextEncoder: 'readonly',
    TextDecoder: 'readonly',
    setTimeout: 'readonly',
    clearTimeout: 'readonly',
    setInterval: 'readonly',
    clearInterval: 'readonly',
    ARGV: 'readonly',
};

const gjsFiles = ['extension/**/*.js', 'tests/fake-logind.js', 'tests/prefs-harness.js', 'tools/headless-helper/**/*.js', 'tests/ui/adapter.js', 'tests/ui/prefs-host.js'];

export default [
    {ignores: ['dist/**', 'node_modules/**', 'tests/ui/output/**']},
    js.configs.recommended,
    {
        // Code that runs under GJS: the extension, the test-only Shell
        // helper and its adapter, and the host that runs prefs.js.
        files: gjsFiles,
        languageOptions: {
            ecmaVersion: 2024,
            sourceType: 'module',
            globals: gjs,
        },
        rules: {
            'no-unused-vars': ['error', {argsIgnorePattern: '^_', varsIgnorePattern: '^_'}],
            'prefer-const': 'error',
            'no-var': 'error',
            'eqeqeq': ['error', 'always'],
            // extensions.gnome.org review rejects lines over 200 characters.
            'max-len': ['error', {code: 200, ignoreUrls: true}],
        },
    },
    {
        files: ['tests/**/*.js', 'tools/**/*.js', '*.js'],
        ignores: gjsFiles,
        languageOptions: {
            ecmaVersion: 2024,
            sourceType: 'module',
            globals: globals.node,
        },
    },
];
