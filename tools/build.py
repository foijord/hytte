"""Regenerate every derived file, in dependency order.

Usage: uv run tools/build.py [step ...]

Steps (default: all, in this order):
  heightmap   data/dtm_25cm.tif          -> web/heights.bin, heights_site.bin, meta.json
  buildings   OSM footprints + DOM/DTM   -> web/buildings.json
  deck        LiDAR deck next to cabin   -> data/extra_structures.json, then
              buildings again so the deck is merged into web/buildings.json
  bare        today's cabin painted out  -> web/tex/ortho_bare.{png,json}
  textures    procedural cladding/roofs  -> web/tex/{wall,roof}_*.png
  facades     elevation-drawing crops    -> web/tex/fac_*.jpg
  newbuild    design list + floor plan   -> web/newbuild.json, docs/floorplan.svg

Not included: data/fetch_ortho.py (network + token; the orthophoto is
committed).
"""
import subprocess
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent

STEPS = {
    'heightmap': ['make_heightmap.py'],
    'buildings': ['extract_buildings.py'],
    'deck': ['extract_deck.py', 'extract_buildings.py'],
    'bare': ['make_bare_ortho.py'],
    'textures': ['make_textures.py'],
    'facades': ['make_facades.py'],
    'newbuild': ['new_build.py'],
}


def main(argv):
    names = argv or list(STEPS)
    unknown = [n for n in names if n not in STEPS]
    if unknown:
        sys.exit(f'unknown step(s) {unknown}; choose from {list(STEPS)}')
    for name in names:
        for script in STEPS[name]:
            print(f'== {name}: {script}', flush=True)
            subprocess.run([sys.executable, str(TOOLS / script)], cwd=TOOLS, check=True)


if __name__ == '__main__':
    main(sys.argv[1:])
