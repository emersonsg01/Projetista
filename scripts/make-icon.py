"""Gera o ícone do Tesseract CAD (hipercubo em projeção: cubo externo, cubo interno e as
arestas que ligam os vértices) nas cores da paleta Dusty Blue Suede.

Saídas: build/icon.png (1024), build/icon.ico (16–256), web/img/logo.svg e o SVG embutido
no ícone 'app' da interface. Uso: python scripts/make-icon.py
"""
import io
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BG_TOP, BG_BOTTOM = (0x42, 0x5C, 0x7A), (0x1C, 0x27, 0x33)   # primária → texto escuro
OUTER, INNER, LINK = '#EEF2F6', '#9DB4D1', '#7A96B8'


def cube(cx, cy, s, d):
    """Cubo em projeção oblíqua: quadrado da frente (lado s) e o de trás deslocado por d."""
    f = [(cx - s / 2 - d[0] / 2, cy - s / 2 - d[1] / 2), (cx + s / 2 - d[0] / 2, cy - s / 2 - d[1] / 2),
         (cx + s / 2 - d[0] / 2, cy + s / 2 - d[1] / 2), (cx - s / 2 - d[0] / 2, cy + s / 2 - d[1] / 2)]
    b = [(x + d[0], y + d[1]) for x, y in f]
    return f, b


# geometria em coordenadas 0..100
OF, OB = cube(50, 50, 46, (16, -14))
IF, IB = cube(50, 50, 20, (7, -6))


def edges(f, b):
    out = []
    for i in range(4):
        out.append((f[i], f[(i + 1) % 4]))
        out.append((b[i], b[(i + 1) % 4]))
        out.append((f[i], b[i]))
    return out


OUTER_E, INNER_E = edges(OF, OB), edges(IF, IB)
LINK_E = [(OF[i], IF[i]) for i in range(4)] + [(OB[i], IB[i]) for i in range(4)]
VERTS = OF + OB


def svg(size_attr=''):
    def lines(es, color, w, op=1):
        return ''.join(f'<line x1="{a[0]:.2f}" y1="{a[1]:.2f}" x2="{b[0]:.2f}" y2="{b[1]:.2f}" stroke="{color}" stroke-width="{w}" stroke-opacity="{op}"/>' for a, b in es)
    dots = ''.join(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="2.6" fill="{OUTER}"/>' for x, y in VERTS)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"{size_attr}>'
            '<defs><linearGradient id="tg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#425C7A"/><stop offset="1" stop-color="#1C2733"/></linearGradient></defs>'
            '<rect x="2" y="2" width="96" height="96" rx="22" fill="url(#tg)"/>'
            f'<g stroke-linecap="round">{lines(LINK_E, LINK, 2.2, 0.9)}{lines(INNER_E, INNER, 2.6)}{lines(OUTER_E, OUTER, 3.4)}</g>{dots}</svg>')


def png(size):
    k = 4  # superamostragem para bordas suaves
    S = size * k
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    grad = Image.new('RGBA', (S, S))
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        t = y / (S - 1)
        gd.line([(0, y), (S, y)], fill=tuple(round(BG_TOP[i] + (BG_BOTTOM[i] - BG_TOP[i]) * t) for i in range(3)) + (255,))
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0.02 * S, 0.02 * S, 0.98 * S, 0.98 * S], radius=0.22 * S, fill=255)
    im.paste(grad, (0, 0), mask)
    d = ImageDraw.Draw(im)
    P = lambda p: (p[0] / 100 * S, p[1] / 100 * S)
    small = size <= 32
    for es, color, w in ((LINK_E, LINK, 2.2), (INNER_E, INNER, 2.6), (OUTER_E, OUTER, 3.4)):
        if small and es is LINK_E:
            w = 3.0
        if small:
            w *= 1.5
        for a, b in es:
            d.line([P(a), P(b)], fill=color, width=max(1, round(w / 100 * S)))
            r = w / 200 * S
            for q in (P(a), P(b)):
                d.ellipse([q[0] - r, q[1] - r, q[0] + r, q[1] + r], fill=color)
    for v in VERTS:
        q, r = P(v), (3.2 if small else 2.6) / 100 * S
        d.ellipse([q[0] - r, q[1] - r, q[0] + r, q[1] + r], fill=OUTER)
    return im.resize((size, size), Image.LANCZOS)


if __name__ == '__main__':
    os.makedirs(os.path.join(ROOT, 'build'), exist_ok=True)
    os.makedirs(os.path.join(ROOT, 'web', 'img'), exist_ok=True)
    png(1024).save(os.path.join(ROOT, 'build', 'icon.png'))
    sizes = [16, 24, 32, 48, 64, 128, 256]
    imgs = [png(s) for s in sizes]
    imgs[-1].save(os.path.join(ROOT, 'build', 'icon.ico'), sizes=[(s, s) for s in sizes], append_images=imgs[:-1])
    png(256).save(os.path.join(ROOT, 'web', 'img', 'icon-256.png'))
    png(32).save(os.path.join(ROOT, 'web', 'favicon.png'))
    io.open(os.path.join(ROOT, 'web', 'img', 'logo.svg'), 'w', encoding='utf-8').write(svg())
    io.open(os.path.join(ROOT, 'build', 'logo-inline.svg'), 'w', encoding='utf-8').write(svg())
    print('ícones gerados')
