#!/usr/bin/env python3
"""Write small animated test GIFs and still previews into media/ (needs Pillow)."""
import colorsys
import os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
SIZES = [(220, 160), (220, 220), (220, 124), (220, 290), (220, 180), (220, 140)]


def frames(w, h, hue, n=8):
    out = []
    for i in range(n):
        r, g, b = (int(c * 255) for c in colorsys.hsv_to_rgb(hue, 0.55, 0.85))
        im = Image.new('RGB', (w, h), (r, g, b))
        d = ImageDraw.Draw(im)
        x = int((w - 40) * i / (n - 1))
        d.ellipse([x, h // 2 - 20, x + 40, h // 2 + 20], fill=(255, 255, 255))
        d.text((8, 8), f'GIF {w}x{h}', fill=(20, 20, 20))
        out.append(im)
    return out


def main():
    media = os.path.join(HERE, 'media')
    os.makedirs(media, exist_ok=True)
    for idx, (w, h) in enumerate(SIZES):
        f = frames(w, h, idx / len(SIZES))
        f[0].save(os.path.join(media, f'anim{idx}.gif'), save_all=True, append_images=f[1:], duration=80, loop=0)
        f[0].save(os.path.join(media, f'still{idx}.gif'))
        big = [im.resize((w * 2, h * 2)) for im in f]
        big[0].save(os.path.join(media, f'full{idx}.gif'), save_all=True, append_images=big[1:], duration=80, loop=0)
    print(sorted(os.listdir(media)))


main()
