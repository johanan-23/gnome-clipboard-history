#!/usr/bin/env python3
"""Write extension/stylesheet-dark.css and stylesheet-light.css from the template."""

import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

THEMES = {
    'dark': {
        'PANEL_BG': '#2c2c2c', 'FG': '#ffffff', 'DIM': 'rgba(255,255,255,0.62)',
        'BORDER': 'rgba(255,255,255,0.08)', 'CARD': 'rgba(255,255,255,0.055)',
        'HOVER': 'rgba(255,255,255,0.09)', 'SELECTED': 'rgba(255,255,255,0.12)',
        'FIELD_BG': 'rgba(255,255,255,0.06)', 'FIELD_LINE': 'rgba(255,255,255,0.5)',
        'SHADOW': '0.45',
    },
    'light': {
        'PANEL_BG': '#f3f3f3', 'FG': '#1b1b1b', 'DIM': 'rgba(0,0,0,0.6)',
        'BORDER': 'rgba(0,0,0,0.08)', 'CARD': '#fbfbfb',
        'HOVER': 'rgba(0,0,0,0.05)', 'SELECTED': 'rgba(0,0,0,0.07)',
        'FIELD_BG': '#ffffff', 'FIELD_LINE': 'rgba(0,0,0,0.45)',
        'SHADOW': '0.18',
    },
}


def main():
    with open(os.path.join(ROOT, 'tools', 'stylesheet.css.in'), encoding='utf-8') as fh:
        template = fh.read()
    for name, colors in THEMES.items():
        css = template
        for key, value in colors.items():
            css = css.replace(f'@{key}@', value)
        if '@' in css.replace('@import', ''):
            raise SystemExit(f'unreplaced token in {name}')
        path = os.path.join(ROOT, 'extension', f'stylesheet-{name}.css')
        with open(path, 'w', encoding='utf-8') as fh:
            fh.write(css)
        print(path)


if __name__ == '__main__':
    main()
