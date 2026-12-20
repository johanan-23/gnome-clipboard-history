#!/usr/bin/env python3
"""Generate the emoji and symbol data files shipped with the extension.

Inputs (Fedora packages):
  * emoji-test.txt   ibus-typing-booster  (/usr/share/ibus-typing-booster/data/emoji-test.txt.gz)
  * CLDR en.xml      cldr-emoji-annotation (/usr/share/unicode/cldr/common/annotations*/en.xml)
  * UnicodeData.txt  unicode-ucd           (/usr/share/unicode/ucd/UnicodeData.txt)

Outputs:
  extension/data/emoji.json
  extension/data/symbols.json

Emoji categories follow the Windows 11 emoji panel:
Smiley faces and animals, People, Celebrations and objects,
Food and plants, Transportation and places, Symbols.
"""

import gzip
import json
import os
import re
import sys
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'extension', 'data')

EMOJI_TEST = '/usr/share/ibus-typing-booster/data/emoji-test.txt.gz'
CLDR = [
    '/usr/share/unicode/cldr/common/annotations/en.xml',
    '/usr/share/unicode/cldr/common/annotationsDerived/en.xml',
]
UCD = '/usr/share/unicode/ucd/UnicodeData.txt'

TONES = ['light skin tone', 'medium-light skin tone', 'medium skin tone',
         'medium-dark skin tone', 'dark skin tone']

CATEGORIES = [
    ('smileys', 'Smiley faces and animals', '😀'),
    ('people', 'People', '🧑'),
    ('celebrations', 'Celebrations and objects', '🎉'),
    ('food', 'Food and plants', '🍕'),
    ('travel', 'Transportation and places', '🚗'),
    ('symbols', 'Symbols', '💖'),
]


def category_for(group, subgroup):
    if group == 'Smileys & Emotion':
        return 'smileys'
    if group == 'Animals & Nature':
        return 'food' if subgroup.startswith('plant') else 'smileys'
    if group == 'People & Body':
        return 'people'
    if group in ('Activities', 'Objects'):
        return 'celebrations'
    if group == 'Food & Drink':
        return 'food'
    if group == 'Travel & Places':
        return 'travel'
    if group in ('Symbols', 'Flags'):
        return 'symbols'
    return None


def load_annotations():
    names, keywords = {}, {}
    for path in CLDR:
        if not os.path.exists(path):
            continue
        for node in ET.parse(path).getroot().iter('annotation'):
            cp = node.get('cp')
            text = (node.text or '').strip()
            if node.get('type') == 'tts':
                names.setdefault(cp, text)
            else:
                keywords.setdefault(cp, [k.strip() for k in text.split('|') if k.strip()])
    return names, keywords


def build_emoji():
    names, keywords = load_annotations()
    line_re = re.compile(r'^([0-9A-F ]+?)\s*;\s*fully-qualified\s*#\s*(\S+)\s+E[\d.]+\s+(.*)$')
    by_cat = {c[0]: [] for c in CATEGORIES}
    by_name = {}
    group = subgroup = ''
    with gzip.open(EMOJI_TEST, 'rt', encoding='utf-8') as fh:
        for line in fh:
            line = line.rstrip('\n')
            if line.startswith('# group:'):
                group = line.split(':', 1)[1].strip()
                continue
            if line.startswith('# subgroup:'):
                subgroup = line.split(':', 1)[1].strip()
                continue
            m = line_re.match(line)
            if not m:
                continue
            char, name = m.group(2), m.group(3)
            cat = category_for(group, subgroup)
            if cat is None:
                continue
            if ': ' in name:
                base, qual = name.split(': ', 1)
                if qual in TONES and base in by_name:
                    entry = by_name[base]
                    entry.setdefault('t', [None] * 5)[TONES.index(qual)] = char
                    continue
                if 'skin tone' in qual:
                    # Multi-person mixed tones and tone+hair combinations are
                    # reached through the global skin tone only when the base
                    # exists; skip the long tail of combinations.
                    continue
            key = char.replace('️', '')
            words = keywords.get(key) or keywords.get(char) or []
            entry = {'e': char, 'n': names.get(key, names.get(char, name)), 'k': ' '.join(words)}
            by_name[name] = entry
            by_cat[cat].append(entry)

    for entries in by_cat.values():
        for entry in entries:
            if 't' in entry and None in entry['t']:
                del entry['t']

    data = {
        'categories': [
            {'id': cid, 'name': cname, 'icon': icon, 'items': by_cat[cid]}
            for cid, cname, icon in CATEGORIES
        ],
    }
    return data


SYMBOL_CATEGORIES = [
    ('punctuation', 'General punctuation', '§',
     [(0x21, 0x2F), (0x3A, 0x40), (0x5B, 0x60), (0x7B, 0x7E), (0xA1, 0xBF), (0x2010, 0x205E)]),
    ('currency', 'Currency symbols', '€', [(0x24, 0x24), (0xA2, 0xA5), (0x20A0, 0x20C1)]),
    ('latin', 'Latin symbols', 'Ç', [(0xC0, 0x17F)]),
    ('geometric', 'Geometric symbols', '◆', [(0x25A0, 0x25FF), (0x2B1B, 0x2B2F), (0x2B50, 0x2B59)]),
    ('math', 'Math symbols', '∑', [(0xAC, 0xAC), (0xB1, 0xB1), (0xD7, 0xD7), (0xF7, 0xF7), (0x2200, 0x22FF), (0x2070, 0x209C)]),
    ('supplemental', 'Supplemental symbols', '♥', [(0x2100, 0x214F), (0x2150, 0x218B), (0x2190, 0x21FF), (0x2460, 0x24FF), (0x2600, 0x26FF), (0x2700, 0x27BF)]),
    ('language', 'Language symbols', 'Ω', [(0x0391, 0x03C9), (0x0410, 0x044F)]),
]

SKIP_CATS = {'Cc', 'Cf', 'Zs', 'Zl', 'Zp', 'Mn', 'Me', 'Cn', 'Co', 'Cs'}


def build_symbols():
    ucd = {}
    with open(UCD, encoding='utf-8') as fh:
        for line in fh:
            parts = line.split(';')
            ucd[int(parts[0], 16)] = (parts[1], parts[2])
    cats = []
    for cid, cname, icon, ranges in SYMBOL_CATEGORIES:
        items, seen = [], set()
        for lo, hi in ranges:
            for cp in range(lo, hi + 1):
                info = ucd.get(cp)
                if not info or info[1] in SKIP_CATS or cp in seen:
                    continue
                if cid == 'punctuation' and info[1] == 'Sc':
                    continue
                seen.add(cp)
                items.append({'e': chr(cp), 'n': info[0].lower()})
        cats.append({'id': cid, 'name': cname, 'icon': icon, 'items': items})
    return {'categories': cats}


def write(name, data):
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, name)
    with open(path, 'w', encoding='utf-8') as fh:
        json.dump(data, fh, ensure_ascii=False, separators=(',', ':'))
    total = sum(len(c['items']) for c in data['categories'])
    print(f'{path}: {total} items, {os.path.getsize(path) // 1024} KiB')


def main():
    for path in (EMOJI_TEST, UCD):
        if not os.path.exists(path):
            sys.exit(f'missing input: {path}')
    write('emoji.json', build_emoji())
    write('symbols.json', build_symbols())


if __name__ == '__main__':
    main()
