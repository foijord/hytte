"""Stitch Norge i bilder WMTS tiles into a georeferenced orthophoto (EPSG:25833).

Usage: NIB_TOKEN=<token> uv run data/fetch_ortho.py

The tile cache wants a short-lived (~1 h) anonymous token: GET
https://backend-api.klienter-prod-k8s2.norgeibilder.no/token/nib with the
header "Origin: https://norgeibilder.no" (see data/README.md).
Writes data/ortho_16cm.jpg and its world file data/ortho_16cm.jgw.
"""
import io
import math
import os
import sys
import time
import urllib.request
from pathlib import Path

from PIL import Image

DATA = Path(__file__).resolve().parent
TOKEN = os.environ.get("NIB_TOKEN", "").strip()
if not TOKEN:
    sys.exit("set NIB_TOKEN to a Norge i bilder token (see the docstring)")
BASE = "https://tilecache.norgeibilder.no/arcgis/rest/services/Nibcache_UTM33_EUREF89_v2/MapServer/tile"
LEVEL = 17
RES = 0.165283203125
TILE = 256
ORIGIN_X, ORIGIN_Y = -2500000.0, 9045984.0
SPAN = RES * TILE

XMIN, YMIN, XMAX, YMAX = 71128.0, 6457799.0, 71728.0, 6458399.0

c0 = math.floor((XMIN - ORIGIN_X) / SPAN)
c1 = math.floor((XMAX - ORIGIN_X) / SPAN)
r0 = math.floor((ORIGIN_Y - YMAX) / SPAN)
r1 = math.floor((ORIGIN_Y - YMIN) / SPAN)
ncols, nrows = c1 - c0 + 1, r1 - r0 + 1
print(f"tiles: {ncols} x {nrows} = {ncols*nrows}")

mosaic = Image.new("RGB", (ncols * TILE, nrows * TILE))
fail = 0
for r in range(r0, r1 + 1):
    for c in range(c0, c1 + 1):
        url = f"{BASE}/{LEVEL}/{r}/{c}?token={TOKEN}"
        req = urllib.request.Request(url, headers={"Referer": "https://norgeibilder.no/"})
        for attempt in range(3):
            try:
                with urllib.request.urlopen(req, timeout=30) as resp:
                    data = resp.read()
                img = Image.open(io.BytesIO(data)).convert("RGB")
                mosaic.paste(img, ((c - c0) * TILE, (r - r0) * TILE))
                break
            except Exception as e:
                if attempt == 2:
                    print(f"  FAILED {r}/{c}: {e}")
                    fail += 1
                else:
                    time.sleep(1)
print(f"downloaded, {fail} failures")

# crop to exact bbox
mosaic_xmin = ORIGIN_X + c0 * SPAN
mosaic_ymax = ORIGIN_Y - r0 * SPAN
px0 = round((XMIN - mosaic_xmin) / RES)
py0 = round((mosaic_ymax - YMAX) / RES)
px1 = round((XMAX - mosaic_xmin) / RES)
py1 = round((mosaic_ymax - YMIN) / RES)
crop = mosaic.crop((px0, py0, px1, py1))
print(f"cropped: {crop.size}")

out = DATA / "ortho_16cm.jpg"
crop.save(out, quality=92)
# world file for georeferencing
with open(DATA / "ortho_16cm.jgw", "w") as f:
    f.write(f"{RES}\n0.0\n0.0\n-{RES}\n{XMIN + RES/2}\n{YMAX - RES/2}\n")
print("saved", out)
