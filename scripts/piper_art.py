#!/usr/bin/env python3
"""Draw the Piper Sandwich illustrations into site/piper-sandwich/img/.

Every image is an original vector drawing made here, so the pages look finished before any
approved marketing photography exists. No person is drawn: Piper's photos are added only after
the approved images exist (see docs/piper-sandwich.md, "Photo slots").

Run: python3 scripts/piper_art.py   (output is deterministic, so CI can check it is current)
"""
from pathlib import Path
from xml.sax.saxutils import escape

OUT = Path(__file__).resolve().parent.parent / "site/piper-sandwich/img"

CREAM = "#fff6e9"
CRUST = "#c98a4b"
CRUST_DK = "#a86a33"
CRUMB = "#f7dcae"
PB = "#c8873f"
PB_HI = "#e0a65f"
JELLY = {"raspberry": ("#d9346b", "#f0789f"), "strawberry": ("#e0383a", "#f57d6f"), "grape": ("#6a2c8f", "#9a5cc0")}
PLATE = "#ffffff"
SHADOW = "rgba(90,45,20,.16)"


def svg(w, h, body, title):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" role="img" aria-labelledby="t">'
            f'<title id="t">{escape(title)}</title>{body}</svg>\n')


def cut_sandwich(cx, cy, size, jelly):
    """A square slice cut corner to corner, seen from above, halves pulled apart to show the fillings."""
    j, jh = JELLY[jelly]
    h = size / 2
    gap = size * .07

    def tri(pts, dx, dy):
        p = " ".join(f"{x + dx:.1f},{y + dy:.1f}" for x, y in pts)
        return p

    out = []
    for sign in (-1, 1):
        dx = dy = sign * gap
        if sign < 0:
            outer = [(-h, -h), (h, -h), (-h, h)]
            inner = [(-h + 9, -h + 9), (h - 22, -h + 9), (-h + 9, h - 22)]
            cut = [(h, -h), (-h, h)]
        else:
            outer = [(h, h), (-h, h), (h, -h)]
            inner = [(h - 9, h - 9), (-h + 22, h - 9), (h - 9, -h + 22)]
            cut = [(-h, h), (h, -h)]
        out.append(f'<polygon points="{tri(outer, cx + dx + 6, cy + dy + 8)}" fill="{SHADOW}"/>')
        out.append(f'<polygon points="{tri(outer, cx + dx, cy + dy)}" fill="{CRUST}" stroke="{CRUST_DK}" stroke-width="4" stroke-linejoin="round"/>')
        out.append(f'<polygon points="{tri(inner, cx + dx, cy + dy)}" fill="{CRUMB}"/>')
        # fillings along the cut: peanut butter then jelly, with a few drips
        (x1, y1), (x2, y2) = cut
        nx, ny = -sign * .7071, -sign * .7071
        for w, col in ((15, PB), (8, j)):
            ox, oy = nx * w, ny * w
            pts = [(x1, y1), (x2, y2), (x2 + ox, y2 + oy), (x1 + ox, y1 + oy)]
            out.append(f'<polygon points="{tri(pts, cx + dx, cy + dy)}" fill="{col}"/>')
        for t in (.3, .55, .78):
            px, py = x1 + (x2 - x1) * t + cx + dx, y1 + (y2 - y1) * t + cy + dy
            out.append(f'<circle cx="{px - sign * 3:.1f}" cy="{py - sign * 3:.1f}" r="{size * .035:.1f}" fill="{j}"/>')
            out.append(f'<circle cx="{px - sign * 6:.1f}" cy="{py - sign * 7:.1f}" r="{size * .012:.1f}" fill="{jh}"/>')
    return "".join(out)


def sandwich_scene(jelly, count=1, label="Sandwich"):
    body = [f'<rect width="640" height="480" rx="36" fill="{CREAM}"/>',
            '<circle cx="540" cy="80" r="70" fill="#f9e1c4"/>',
            '<circle cx="90" cy="410" r="90" fill="#f4d7ea"/>']
    plates = {1: [(320, 240)], 2: [(190, 240), (450, 240)], 6: [(140, 140), (320, 140), (500, 140), (140, 340), (320, 340), (500, 340)]}[count]
    r = 190 if count == 1 else (120 if count == 2 else 88)
    for i, (cx, cy) in enumerate(plates):
        flavor = jelly if count != 6 else ["raspberry", "strawberry", "grape"][i % 3]
        body.append(f'<circle cx="{cx + 8}" cy="{cy + 12}" r="{r * .95}" fill="{SHADOW}"/>')
        body.append(f'<circle cx="{cx}" cy="{cy}" r="{r * .95}" fill="{PLATE}" stroke="#f0e2cf" stroke-width="5"/>')
        body.append(cut_sandwich(cx, cy - r * .02, r * 1.05, flavor))
    return svg(640, 480, "".join(body), label)


def jar(x, y, fill, cap, label):
    return (f'<g transform="translate({x} {y})">'
            f'<rect x="0" y="22" width="90" height="110" rx="20" fill="{fill}"/>'
            '<rect x="10" y="40" width="26" height="70" rx="12" fill="rgba(255,255,255,.28)"/>'
            f'<rect x="6" y="0" width="78" height="28" rx="8" fill="{cap}"/>'
            f'<rect x="16" y="62" width="58" height="34" rx="8" fill="{CREAM}"/>'
            f'<text x="45" y="85" font-family="Georgia,serif" font-size="15" text-anchor="middle" fill="#5a3214">{label}</text>'
            '</g>')


def bread(x, y, w=150, spread=None):
    out = (f'<g transform="translate({x} {y})">'
           f'<path d="M0 30 Q0 0 30 0 L{w - 30} 0 Q{w} 0 {w} 30 Q{w} 50 {w - 12} 56 L{w - 12} {w} L12 {w} L12 56 Q0 50 0 30Z" fill="{CRUST}"/>'
           f'<path d="M12 32 Q12 12 32 12 L{w - 32} 12 Q{w - 12} 12 {w - 12} 32 Q{w - 12} 44 {w - 22} 48 L{w - 22} {w - 10} L22 {w - 10} L22 48 Q12 44 12 32Z" fill="{CRUMB}"/>')
    if spread:
        out += f'<path d="M26 40 Q{w / 2} 24 {w - 26} 40 L{w - 30} {w - 16} Q{w / 2} {w - 6} 30 {w - 16}Z" fill="{spread}" opacity=".95"/>'
    return out + "</g>"


def knife(x, y, rot, smear=None):
    s = f'<path d="M64 6 Q96 6 104 12 Q96 18 64 18Z" fill="{smear}"/>' if smear else ""
    return (f'<g transform="translate({x} {y}) rotate({rot})">'
            '<rect x="0" y="6" width="58" height="12" rx="6" fill="#8b5a2b"/>'
            '<path d="M56 4 L120 8 Q126 12 120 16 L56 20Z" fill="#d9dde3"/>' + s + '</g>')


def step(n):
    j, _ = JELLY["raspberry"]
    bg = [f'<rect width="400" height="300" rx="28" fill="{CREAM}"/>',
          f'<circle cx="352" cy="44" r="26" fill="#6a2c8f"/><text x="352" y="53" font-family="Georgia,serif" font-size="26" font-weight="700" text-anchor="middle" fill="#fff">{n}</text>']
    if n == 1:
        bg += ['<ellipse cx="200" cy="250" rx="150" ry="20" fill="#dfe9f2"/>',
               '<path d="M150 170 q-20 -70 20 -90 q10 40 10 90z M250 170 q20 -70 -20 -90 q-10 40 -10 90z" fill="#f1c7a4"/>',
               '<g fill="#7cc4ef" opacity=".85"><circle cx="160" cy="70" r="9"/><circle cx="200" cy="52" r="12"/><circle cx="240" cy="74" r="8"/><circle cx="196" cy="100" r="6"/></g>',
               '<rect x="120" y="200" width="160" height="28" rx="14" fill="#9fd1ef"/>']
    elif n == 2:
        bg += [bread(40, 80), bread(210, 80)]
    elif n == 3:
        bg += [bread(40, 80, spread=PB), bread(210, 80), jar(300, 150, PB, "#6b3e1c", "PB"), knife(70, 60, 18, PB)]
    elif n == 4:
        bg += [bread(40, 80, spread=PB), bread(210, 80, spread=j), jar(300, 150, j, "#a51e4f", "Jam"), knife(240, 60, 18, j)]
    elif n == 5:
        bg += ['<ellipse cx="200" cy="250" rx="140" ry="22" fill="#e8d7c2"/>', bread(125, 70),
               '<path d="M110 120 q-40 -30 -10 -70" fill="none" stroke="#6a2c8f" stroke-width="6" stroke-linecap="round" stroke-dasharray="2 12"/>']
    else:
        bg += [f'<circle cx="200" cy="200" r="98" fill="{PLATE}" stroke="#f0e2cf" stroke-width="4"/>',
               cut_sandwich(200, 196, 120, "raspberry")]
    return svg(400, 300, "".join(bg), f"Step {n}")


def photo_slot(name, text):
    body = (f'<rect width="800" height="600" rx="40" fill="{CREAM}"/>'
            '<rect x="24" y="24" width="752" height="552" rx="28" fill="none" stroke="#e7b98a" stroke-width="4" stroke-dasharray="14 12"/>'
            '<g transform="translate(400 250)"><circle r="64" fill="#f4d7ea"/>'
            '<rect x="-34" y="-22" width="68" height="48" rx="10" fill="none" stroke="#6a2c8f" stroke-width="6"/>'
            '<circle r="13" fill="none" stroke="#6a2c8f" stroke-width="6"/><rect x="-14" y="-32" width="24" height="12" rx="4" fill="#6a2c8f"/></g>'
            f'<text x="400" y="382" font-family="Georgia,serif" font-size="34" text-anchor="middle" fill="#5a3214">{text}</text>'
            '<text x="400" y="426" font-family="Arial,sans-serif" font-size="20" text-anchor="middle" fill="#8a6a52">Approved marketing photo goes here</text>')
    return svg(800, 600, body, f"Photo slot: {name}")


def files():
    yield "product-classic.svg", sandwich_scene("raspberry", 1, "Classic Piper PB&J with raspberry jelly")
    yield "product-strawberry.svg", sandwich_scene("strawberry", 1, "Strawberry Piper PB&J")
    yield "product-grape.svg", sandwich_scene("grape", 1, "Grape Piper PB&J")
    yield "product-two-pack.svg", sandwich_scene("raspberry", 2, "Piper Sandwich Two-Pack")
    yield "product-party-pack.svg", sandwich_scene("raspberry", 6, "Piper Sandwich Party Pack")
    for n in range(1, 7):
        yield f"step-{n}.svg", step(n)
    for name, text in [("spreading", "Piper spreading peanut butter"), ("jelly", "Piper adding jelly"),
                       ("presenting", "Piper with her finished sandwich")]:
        yield f"slot-{name}.svg", photo_slot(name, text)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for name, text in files():
        (OUT / name).write_text(text)
    print(f"wrote {len(list(files()))} illustrations to {OUT}")


if __name__ == "__main__":
    main()
