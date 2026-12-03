"""Paint today's cabin out of the orthophoto, for the groundwork and cabin stages.

The terrain is draped with data/ortho_16cm.jpg, which shows today's roofs.
Once the old cabin, outdoor wing, storage and deck are gone (the viewer's
groundwork and cabin stages), the ground under them should read as ground.
This writes a small RGBA patch over their footprints:

  web/tex/ortho_bare.png   colour = the photo with the roofs filled in,
                           alpha  = 1 over the footprints, feathered outward
  web/tex/ortho_bare.json  the patch's extent (EPSG:25833) and pixel size

The fill is the colour of the sunlit ground around the footprints, diffused
inward (pull-push; shadowed pixels - much of it the old cabin's own shadow -
are left out), plus the fine texture of nearby natural ground (rock, heather)
borrowed in soft-edged overlapping blocks from a few metres away, so it is
neither a flat smear nor a copy of anything that is not there. The LiDAR never saw this ground either, so it is
a plausible surface, not a measured one.

Usage: python tools/make_bare_ortho.py
"""
import json
import os

import numpy as np
import tifffile
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PX = 0.165283203125                   # m per orthophoto pixel
OE, ON = 71128.0, 6458399.0           # its outer top-left corner
DTM_RES, DTM_E, DTM_N = 0.25, 71128.0, 6458399.0

# today's buildings the new build replaces; keep in step with REPLACED_IDS
# in js/groundwork.js
REPLACED = {'936839960:1', '936839960:2', '936839960:3', 'deck'}
GROW = 0.45        # m, beyond the roof edge: gutters, walls leaning in the photo
FEATHER = 0.6      # m, alpha fades to 0 over this distance beyond GROW
MARGIN = 4.0       # m, patch extent beyond the footprints
BLOCK = 1.2        # m, stride of the overlapping blocks texture is borrowed in
DETAIL = 0.7       # amplitude of the borrowed texture
SHADOW_PCT = 40    # ring pixels darker than this percentile don't set the fill colour
# where to borrow texture from, in m (east, north), tried in order
OFFSETS = [(-7, 3), (-8, -2), (-6, 7), (-10, 5), (-4, -8), (7, 4), (9, -3), (-12, 0),
           (0, -11), (-14, 6), (12, 6), (-5, 12)]


def corners(r, grow=0.0):
    t = np.radians(r['angleDeg'])
    wu, du = (np.cos(t), np.sin(t)), (np.sin(t), -np.cos(t))
    hw, hd = r['w'] / 2 + grow, r['d'] / 2 + grow
    return [(r['cE'] + u * wu[0] + v * du[0], r['cN'] + u * wu[1] + v * du[1])
            for u, v in ((-hw, -hd), (hw, -hd), (hw, hd), (-hw, hd))]


def gauss(a, sigma_px):
    """Separable Gaussian blur of a float HxW or HxWxC array, edges clamped."""
    a = np.atleast_3d(a).astype(np.float32)
    r = max(1, int(np.ceil(sigma_px * 3)))
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma_px) ** 2)
    k /= k.sum()
    for axis in (0, 1):
        pad = [(0, 0)] * 3
        pad[axis] = (r, r)
        p = np.pad(a, pad, mode='edge')
        n = a.shape[axis]
        a = sum(w * np.take(p, np.arange(i, i + n), axis=axis) for i, w in enumerate(k))
    return a


def pull_push(img, known):
    """Fill pixels where known == 0 from the known ones, coarse to fine."""
    levels = [(img * known[..., None], known.astype(np.float32))]
    while min(levels[-1][1].shape) > 2:
        c, w = levels[-1]
        h2, w2 = (c.shape[0] // 2) * 2, (c.shape[1] // 2) * 2
        c, w = c[:h2, :w2], w[:h2, :w2]
        cs = c.reshape(h2 // 2, 2, w2 // 2, 2, 3).sum(axis=(1, 3))
        ws = w.reshape(h2 // 2, 2, w2 // 2, 2).sum(axis=(1, 3))
        levels.append((cs, ws))
    # normalise to colours; push coarse values into empty fine pixels
    col = levels[-1][0] / np.maximum(levels[-1][1], 1e-6)[..., None]
    for c, w in reversed(levels[:-1]):
        up = np.repeat(np.repeat(col, 2, axis=0), 2, axis=1)
        pad = ((0, c.shape[0] - up.shape[0]), (0, c.shape[1] - up.shape[1]), (0, 0))
        up = np.pad(up, pad, mode='edge')
        up = gauss(up, 1.0)
        a = np.clip(w, 0, 1)[..., None]
        col = c / np.maximum(w, 1e-6)[..., None] * a + up * (1 - a)
    return col


def main():
    blds = json.load(open(os.path.join(ROOT, 'web', 'buildings.json')))
    old = [r for r in blds if str(r['id']) in REPLACED]
    assert len(old) == len(REPLACED), 'replaced buildings not found in web/buildings.json'
    pts = np.array([c for r in old for c in corners(r, GROW + FEATHER)])
    e0 = np.floor((pts[:, 0].min() - MARGIN - OE) / PX) * PX + OE
    e1 = np.ceil((pts[:, 0].max() + MARGIN - OE) / PX) * PX + OE
    n1 = ON - np.floor((ON - pts[:, 1].max() - MARGIN) / PX) * PX
    n0 = ON - np.ceil((ON - pts[:, 1].min() + MARGIN) / PX) * PX
    x0, y0 = int(round((e0 - OE) / PX)), int(round((ON - n1) / PX))
    W, H = int(round((e1 - e0) / PX)), int(round((n1 - n0) / PX))

    ortho = Image.open(os.path.join(ROOT, 'data', 'ortho_16cm.jpg')).convert('RGB')
    big = 64                                   # extra context for borrowing texture
    ctx = np.asarray(ortho.crop((x0 - big * 3, y0 - big * 3, x0 + W + big * 3, y0 + H + big * 3)),
                     dtype=np.float32)
    off = big * 3

    def to_px(e, n):                           # metres -> context pixel (x, y)
        return ((e - OE) / PX - x0 + off, (ON - n) / PX - y0 + off)

    def poly_mask(recs, grow):
        m = Image.new('L', (ctx.shape[1], ctx.shape[0]), 0)
        d = ImageDraw.Draw(m)
        for r in recs:
            d.polygon([to_px(*c) for c in corners(r, grow)], fill=255)
        return np.asarray(m) > 127

    hole = poly_mask(old, GROW)
    # every other building, and today's cabin itself, is never a texture source
    others = poly_mask(blds, 1.0)
    # nor is the sea or the shore: ground below +1 m in the 0.25 m DTM
    dtm = tifffile.imread(os.path.join(ROOT, 'data', 'dtm_25cm.tif'))
    yy, xx = np.mgrid[0:ctx.shape[0], 0:ctx.shape[1]]
    ee = OE + (xx - off + x0 + 0.5) * PX
    nn = ON - (yy - off + y0 + 0.5) * PX
    hi = dtm[np.clip(((DTM_N - nn) / DTM_RES).astype(int), 0, dtm.shape[0] - 1),
             np.clip(((ee - DTM_E) / DTM_RES).astype(int), 0, dtm.shape[1] - 1)]
    source_ok = ~others & (hi > 1.0)

    # fill colour from the lit ground in a ring around the footprints
    ring = poly_mask(old, GROW + 5.0) & ~hole & ~others
    lum = ctx @ np.array([0.299, 0.587, 0.114], dtype=np.float32)
    lit = lum > np.percentile(lum[ring], SHADOW_PCT)
    low = pull_push(ctx, ~hole & ~others & lit)
    low = gauss(low, 4.0)
    detail = ctx - gauss(ctx, 2.0)
    filled = ctx.copy()
    filled[hole] = low[hole]
    # texture: overlapping 2b blocks under a Hann window, so no block edges
    b = int(round(BLOCK / PX))
    win = np.outer(np.hanning(2 * b + 2)[1:-1], np.hanning(2 * b + 2)[1:-1]).astype(np.float32)
    acc = np.zeros_like(ctx)
    wacc = np.zeros(ctx.shape[:2], np.float32)
    used = {}
    ys, xs = np.nonzero(hole)
    for by in range(ys.min() // b * b - b, ys.max() + 1, b):
        for bx in range(xs.min() // b * b - b, xs.max() + 1, b):
            if by < 0 or bx < 0 or not hole[by:by + 2 * b, bx:bx + 2 * b].any():
                continue
            for oe, on in OFFSETS:
                sx, sy = bx + int(round(oe / PX)), by - int(round(on / PX))
                if sx < 0 or sy < 0 or sx + 2 * b > ctx.shape[1] or sy + 2 * b > ctx.shape[0]:
                    continue
                if source_ok[sy:sy + 2 * b, sx:sx + 2 * b].all():
                    hh, ww = acc[by:by + 2 * b, bx:bx + 2 * b].shape[:2]
                    acc[by:by + hh, bx:bx + ww] += detail[sy:sy + hh, sx:sx + ww] * win[:hh, :ww, None]
                    wacc[by:by + hh, bx:bx + ww] += win[:hh, :ww]
                    used[(oe, on)] = used.get((oe, on), 0) + 1
                    break
    tex = acc / np.maximum(wacc, 1e-6)[..., None] * np.clip(wacc / 0.5, 0, 1)[..., None]
    filled[hole] += DETAIL * tex[hole]
    # alpha: 1 over the hole, fading out over FEATHER beyond it
    soft = poly_mask(old, GROW + FEATHER * 0.5).astype(np.float32)
    alpha = np.maximum(hole.astype(np.float32), gauss(soft, FEATHER / PX / 2.5)[..., 0])
    alpha = np.clip(alpha * 1.15, 0, 1)

    crop = (slice(off, off + H), slice(off, off + W))
    rgba = np.dstack([np.clip(filled[crop], 0, 255), alpha[crop] * 255]).astype(np.uint8)
    os.makedirs(os.path.join(ROOT, 'web', 'tex'), exist_ok=True)
    Image.fromarray(rgba, 'RGBA').save(os.path.join(ROOT, 'web', 'tex', 'ortho_bare.png'), optimize=True)
    with open(os.path.join(ROOT, 'web', 'tex', 'ortho_bare.json'), 'w') as f:
        json.dump({'e0': round(e0, 4), 'e1': round(e1, 4), 'n0': round(n0, 4), 'n1': round(n1, 4),
                   'px': PX, 'replaces': sorted(REPLACED)}, f, indent=1)
    print(f'ortho_bare.png: {W}x{H} px ({(e1 - e0):.1f} x {(n1 - n0):.1f} m), '
          f'{hole[crop].sum() * PX * PX:.0f} m2 filled, texture blocks by offset {used}')


if __name__ == '__main__':
    main()
