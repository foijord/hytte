"""Convert data/dtm_25cm.tif to a web-friendly Float32 heightmap.

Writes web/heights.bin (row-major, north row first, little-endian float32)
and web/meta.json describing the grid, plus web/heights_site.bin: the full
0.25 m DTM in a SITE_M square around the property (meta.json "site"). The
viewer meshes the site at 0.25 m and the groundwork volumes integrate it.

Usage: python tools/make_heightmap.py [downsample_factor]
       factor 1 = 0.25 m (2400x2400), 2 = 0.5 m (1200x1200, default);
       the site square is always full resolution
"""
import json
import os
import sys

import numpy as np
import tifffile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_RES = 0.25
XMIN, YMAX = 71128.0, 6458399.0  # outer corner of top-left pixel

factor = int(sys.argv[1]) if len(sys.argv) > 1 else 2
SITE_M = 150                     # m, side of the full-resolution square
ORIGIN_E, ORIGIN_N = 71428.47, 6458099.03

dtm = tifffile.imread(os.path.join(ROOT, "data", "dtm_25cm.tif"))
rows, cols = dtm.shape
assert rows % factor == 0 and cols % factor == 0

# sink the sea: LiDAR "terrain" over water sits at ~0.0, which forces the
# water plane above it; drop those pixels so the plane can sit lower and
# the beach/rocks above 0.05 stay dry land
dtm[(dtm > -100) & (dtm < 0.05)] = -1.2

# full-resolution square around the address point, on an even pixel so
# its edges fall on the downsampled grid's cell edges
half = int(SITE_M / SRC_RES) // 2
c0 = int(round((ORIGIN_E - XMIN) / SRC_RES / 2)) * 2 - half
r0 = int(round((YMAX - ORIGIN_N) / SRC_RES / 2)) * 2 - half
site = dtm[r0:r0 + 2 * half, c0:c0 + 2 * half]

if factor > 1:
    dtm = dtm.reshape(rows // factor, factor, cols // factor, factor).mean(axis=(1, 3))

res = SRC_RES * factor
meta = {
    "cols": dtm.shape[1],
    "rows": dtm.shape[0],
    "res": res,
    # coordinates of the FIRST sample (center of top-left downsampled cell)
    "e0": XMIN + res / 2,
    "n0": YMAX - res / 2,
    "crs": "EPSG:25833",
    "originE": ORIGIN_E,   # scene origin = address point
    "originN": ORIGIN_N,
    # full-resolution square: web/heights_site.bin, same layout
    "site": {
        "cols": site.shape[1],
        "rows": site.shape[0],
        "res": SRC_RES,
        "e0": XMIN + (c0 + 0.5) * SRC_RES,
        "n0": YMAX - (r0 + 0.5) * SRC_RES,
    },
}

os.makedirs(os.path.join(ROOT, "web"), exist_ok=True)
dtm.astype("<f4").tofile(os.path.join(ROOT, "web", "heights.bin"))
site.astype("<f4").tofile(os.path.join(ROOT, "web", "heights_site.bin"))
with open(os.path.join(ROOT, "web", "meta.json"), "w") as f:
    json.dump(meta, f, indent=1)

print(f"heights.bin: {dtm.shape[1]}x{dtm.shape[0]} @ {res} m "
      f"({dtm.nbytes / 1e6:.1f} MB), range {dtm.min():.2f}..{dtm.max():.2f} m")
print(f"heights_site.bin: {site.shape[1]}x{site.shape[0]} @ {SRC_RES} m "
      f"({site.nbytes / 1e6:.1f} MB), E {meta['site']['e0']:.3f} N {meta['site']['n0']:.3f}")
