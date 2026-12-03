// Groundwork quantities for one design: the rock blasted out for its slabs,
// bunker and other concrete, and the material cast or filled back in.
// Plain functions, no three.js: shared by the viewer panel (js/main.js) and
// the printable sheet (groundwork.html) so both always show the same numbers.
//
// Input records are the concrete (type 'slab') records of web/newbuild.json,
// in its coordinates (EPSG:25833, heights NN2000):
//   {id, role, name, cE, cN, w, d, angleDeg, base, ridge}
// role 'slab'   insulated slab under heated rooms; top = base + ridge
//      'cold'   uninsulated slab (bod, uterom);    top = base + ridge
//      'bunker' room under the terrace; base = floor top, base + ridge = terrace,
//               roofT = its roof slab (clear headroom = terrace - roofT - floor)
// Per side, in the record's frame [w+, w-, d+, d-]:
//   cutExt  level ground at the record's base beyond that side's working
//           space, e.g. in front of the bunker door: a 'level' element
//           (see levelAreas), blasted to base - crushed stone
//   flush   the rock meets the wall in the finished ground (viewer only:
//           the working space there is still blasted, then backfilled)
//
// Excavation model (rock throughout): each element is blasted to a flat
// formation level - its concrete top minus the build-up below it - out to
// WORKING SPACE beyond its edges, with vertical rock faces. Where elements
// overlap, the deeper formation wins. Overbreak is not included.

export const ASSUMPTIONS = {
  slabConcrete: 0.10,  // m, slab thickness
  insulation: 0.25,    // m, EPS under heated slabs (build plan: 200-300 mm)
  levelling: 0.15,     // m, compacted crushed stone over the blasted rock
  edgeBeam: 0.20,      // m, width of the perimeter beam cast down to rock
  plinth: 0.35,        // m, visible concrete edge: finished ground sits this far below the top
  bunkerFloor: 0.20,   // m, bunker floor slab
  bunkerWall: 0.25,    // m, watertight bunker walls
  bunkerRoof: 0.25,    // m, bunker roof slab carrying the terrace, incl. surfacing
                       //    (default; new_build.py writes it per record as roofT)
  workingSpace: 0.5,   // m, blasted beyond every concrete edge (formwork, membrane, drainage)
  rockDensity: 2.7,    // t per m3 of solid rock
  swell: 1.6,          // m3 of blasted (loose) rock per m3 solid
  truckLoad: 20,       // t per tipper-truck load
};

export const ASSUMPTION_TEXT = [
  ['slabConcrete', 'Slab concrete thickness', 'm'],
  ['insulation', 'EPS insulation under heated slabs', 'm'],
  ['levelling', 'Compacted crushed stone over the blasted rock', 'm'],
  ['edgeBeam', 'Perimeter edge beam width, cast down to rock', 'm'],
  ['plinth', 'Visible concrete plinth above finished ground', 'm'],
  ['bunkerFloor', 'Bunker floor slab', 'm'],
  ['bunkerWall', 'Bunker walls (watertight concrete)', 'm'],
  ['bunkerRoof', 'Bunker roof slab under the terrace, incl. surfacing', 'm'],
  ['workingSpace', 'Working space blasted beyond every concrete edge', 'm'],
  ['rockDensity', 'Solid rock density', 't/m³'],
  ['swell', 'Swell factor, blasted / solid volume', '×'],
  ['truckLoad', 'Tipper-truck load', 't'],
];

// buildings of today's cabin replaced by the new build: main wing, outdoor
// wing, attached storage, deck. The LiDAR saw no ground under their roofs,
// so the terrain model is interpolated there.
export const REPLACED_IDS = new Set(['936839960:1', '936839960:2', '936839960:3', 'deck']);

export function roleOf(r) {
  if (r.role) return r.role;
  const id = String(r.id);                 // records saved before roles existed
  if (id.endsWith(':deck')) return 'bunker';
  if (id.includes('uterom') || id.includes(':bod')) return 'cold';
  return 'slab';
}

// concrete records of one design (plus the shared ones, variant null)
export function designRecords(list, key) {
  return list.filter(r => r.type === 'slab' && String(r.id).startsWith('newbuild:') &&
    (r.variant == null || r.variant === key));
}

// bilinear sampler over the web heightmap (web/meta.json + heights.bin),
// clamped at the edges; (E, N) in EPSG:25833. With siteHeights
// (web/heights_site.bin, described by meta.site) the full 0.25 m DTM is used
// inside the site square.
export function makeGround(meta, heights, siteHeights = null) {
  const coarse = bilinear(meta, heights);
  const s = meta.site;
  if (!s || !siteHeights) return coarse;
  const fine = bilinear(s, siteHeights);
  const eMax = s.e0 + (s.cols - 1) * s.res + 1e-6, nMin = s.n0 - (s.rows - 1) * s.res - 1e-6;
  const eMin = s.e0 - 1e-6, nMax = s.n0 + 1e-6;
  return (e, n) => (e >= eMin && e <= eMax && n >= nMin && n <= nMax ? fine(e, n) : coarse(e, n));
}

function bilinear({ cols, rows, res, e0, n0 }, heights) {
  return (e, n) => {
    const fx = Math.min(Math.max((e - e0) / res, 0), cols - 1.001);
    const fz = Math.min(Math.max((n0 - n) / res, 0), rows - 1.001);
    const j = Math.floor(fx), i = Math.floor(fz);
    const dx = fx - j, dz = fz - i;
    const k = i * cols + j;
    return (heights[k] * (1 - dx) + heights[k + 1] * dx) * (1 - dz)
         + (heights[k + cols] * (1 - dx) + heights[k + cols + 1] * dx) * dz;
  };
}

// record axes in (E, N): w along (cos a, sin a), d along (sin a, -cos a),
// the viewer's rotation convention (see tools/new_build.py unit_vectors)
function frame(r) {
  const t = r.angleDeg * Math.PI / 180;
  return { wu: [Math.cos(t), Math.sin(t)], du: [Math.sin(t), -Math.cos(t)] };
}

function toLocal(f, r, e, n) {
  const de = e - r.cE, dn = n - r.cN;
  return [de * f.wu[0] + dn * f.wu[1], de * f.du[0] + dn * f.du[1]];
}

// outer corners (E, N), counter-clockwise from the (-w/2, -d/2) corner;
// grow > 0 offsets them outward (working-space line)
export function corners(r, grow = 0) {
  const { wu, du } = frame(r);
  const hw = r.w / 2 + grow, hd = r.d / 2 + grow;
  return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([u, v]) =>
    [r.cE + u * wu[0] + v * du[0], r.cN + u * wu[1] + v * du[1]]);
}

// the level areas a record asks for with cutExt, as plain 'level' records:
// from the wall out to the end of its working space plus the extension,
// as wide as the wall plus the working space at ends that are not flush
export function levelAreas(r, A = ASSUMPTIONS) {
  const ce = Array.isArray(r.cutExt) ? r.cutExt : [0, 0, 0, 0];
  const fl = Array.isArray(r.flush) ? r.flush : [0, 0, 0, 0];
  const ws = A.workingSpace;
  const { wu, du } = frame(r);
  const out = [];
  ce.forEach((ext, k) => {
    if (!(ext > 0)) return;
    const sgn = k % 2 === 0 ? 1 : -1;
    let u0, u1, v0, v1;
    if (k < 2) {
      u0 = sgn * r.w / 2; u1 = sgn * (r.w / 2 + ws + ext);
      v0 = -(r.d / 2 + (fl[3] ? 0 : ws)); v1 = r.d / 2 + (fl[2] ? 0 : ws);
    } else {
      v0 = sgn * r.d / 2; v1 = sgn * (r.d / 2 + ws + ext);
      u0 = -(r.w / 2 + (fl[1] ? 0 : ws)); u1 = r.w / 2 + (fl[0] ? 0 : ws);
    }
    const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
    out.push({
      id: `${r.id}:level${['w+', 'w-', 'd+', 'd-'][k]}`, role: 'level',
      name: r.levelName ?? `Level area beside ${String(r.name ?? 'the concrete').toLowerCase()}`,
      cE: r.cE + uc * wu[0] + vc * du[0], cN: r.cN + uc * wu[1] + vc * du[1],
      w: Math.abs(u1 - u0), d: Math.abs(v1 - v0), angleDeg: r.angleDeg,
      base: r.base, ridge: 0,
    });
  });
  return out;
}

function levels(r, A) {
  const role = roleOf(r);
  const top = r.base + r.ridge;
  if (role === 'level') return { role, top, formation: top - A.levelling, finish: top, ws: 0 };
  if (role === 'bunker') {
    const floor = r.base;
    const roofT = r.roofT ?? A.bunkerRoof;
    return {
      role, top, floor, terrace: top, roofT,
      headroom: top - roofT - floor,
      formation: floor - A.bunkerFloor - A.levelling,
      finish: top - A.plinth,
      ws: A.workingSpace,
    };
  }
  const below = A.slabConcrete + (role === 'slab' ? A.insulation : 0) + A.levelling;
  return { role, top, formation: top - below, finish: top - A.plinth, ws: A.workingSpace };
}

function concreteOf(el, A) {
  const { w, d } = el.r;
  if (el.role === 'level') return 0;
  if (el.role === 'bunker') {
    const t = A.bunkerWall;
    const walls = (2 * (w + d) - 4 * t) * Math.max(el.headroom, 0) * t;
    return w * d * (A.bunkerFloor + el.roofT) + walls;
  }
  const beamDepth = el.top - el.formation - A.slabConcrete;
  return w * d * A.slabConcrete + 2 * (w + d) * A.edgeBeam * beamDepth;
}

// recs: concrete records (designRecords); ground(e, n): original terrain;
// unmeasured: records whose roof hid the ground from the LiDAR.
// Integrates on a `step` m grid in (E, N); also returns 0.5 m cells of mean
// cut depth for plan drawings.
export function computeGroundwork(recs, ground, unmeasured = [], A = ASSUMPTIONS, step = 0.1) {
  if (!recs.length) return null;
  recs = recs.flatMap(r => [r, ...levelAreas(r, A)]);
  const els = recs.map(r => ({
    r, id: String(r.id), name: r.name ?? roleOf(r), ...levels(r, A), f: frame(r),
    cut: 0, cutUnmeasured: 0, maxDepth: 0, area: r.w * r.d,
  }));
  const um = unmeasured.map(r => ({ r, f: frame(r) }));
  let emin = Infinity, emax = -Infinity, nmin = Infinity, nmax = -Infinity;
  for (const el of els) {
    const R = Math.hypot(el.r.w, el.r.d) / 2 + el.ws;
    emin = Math.min(emin, el.r.cE - R); emax = Math.max(emax, el.r.cE + R);
    nmin = Math.min(nmin, el.r.cN - R); nmax = Math.max(nmax, el.r.cN + R);
  }
  emin = Math.floor(emin / step) * step; nmin = Math.floor(nmin / step) * step;
  const cellA = step * step;
  const CELL = 0.5;
  const cells = new Map();
  let backfill = 0, fill = 0;
  const ne = Math.ceil((emax - emin) / step), nn = Math.ceil((nmax - nmin) / step);
  for (let a = 0; a < nn; a++) {
    const n = nmin + (a + 0.5) * step;
    for (let b = 0; b < ne; b++) {
      const e = emin + (b + 0.5) * step;
      let deepest = null, core = null;
      for (const el of els) {
        const [u, v] = toLocal(el.f, el.r, e, n);
        const ou = Math.abs(u) - el.r.w / 2, ov = Math.abs(v) - el.r.d / 2;
        if (ou > el.ws || ov > el.ws) continue;
        if (ou <= 0 && ov <= 0 && (!core || el.formation < core.formation)) core = el;
        if (!deepest || el.formation < deepest.formation) deepest = el;
      }
      if (!deepest) continue;
      const g = ground(e, n);
      const depth = Math.max(0, g - deepest.formation);
      const vol = depth * cellA;
      deepest.cut += vol;
      deepest.maxDepth = Math.max(deepest.maxDepth, depth);
      if (!core) {
        // working space: drainage stone back up to where finished ground meets the concrete
        backfill += Math.max(0, Math.min(g, deepest.finish) - deepest.formation) * cellA;
      } else if (core === deepest && g < core.formation) {
        fill += (core.formation - g) * cellA;           // rock below formation: stone up to it
      }
      if (vol > 0 && um.some(o => {
        const [u, v] = toLocal(o.f, o.r, e, n);
        return Math.abs(u) <= o.r.w / 2 && Math.abs(v) <= o.r.d / 2;
      })) deepest.cutUnmeasured += vol;
      const ci = Math.floor(e / CELL), cj = Math.floor(n / CELL);
      const key = `${ci},${cj}`;
      let c = cells.get(key);
      if (!c) cells.set(key, c = { e: (ci + 0.5) * CELL, n: (cj + 0.5) * CELL, sum: 0, k: 0 });
      c.sum += depth;
      c.k++;
    }
  }
  const elements = els.map(el => ({
    id: el.id, name: el.name, role: el.role,
    w: el.r.w, d: el.r.d, area: el.area, angleDeg: el.r.angleDeg,
    top: el.top, floor: el.floor, terrace: el.terrace, headroom: el.headroom, roofT: el.roofT,
    formation: el.formation, maxDepth: el.maxDepth,
    cut: el.cut, cutUnmeasured: el.cutUnmeasured,
    concrete: concreteOf(el, A),
    insulation: el.role === 'slab' ? el.area * A.insulation : 0,
    corners: corners(el.r),
    ws: el.ws,
    blastCorners: corners(el.r, el.ws),     // the blasting line
  }));
  const sum = k => elements.reduce((s, x) => s + x[k], 0);
  const cut = sum('cut');
  return {
    elements,
    total: {
      cut, cutUnmeasured: sum('cutUnmeasured'),
      loose: cut * A.swell, tonnes: cut * A.rockDensity,
      loads: Math.ceil(cut * A.rockDensity / A.truckLoad),
      maxDepth: Math.max(...elements.map(x => x.maxDepth)),
      concrete: sum('concrete'), insulation: sum('insulation'),
      levelling: sum('area') * A.levelling,   // the crushed-stone layer itself
      fill,                                   // stone where the rock is below the blasting level
      backfill,                               // drainage stone in the working space
    },
    cells: [...cells.values()].map(c => ({ e: c.e, n: c.n, depth: c.sum / c.k, cover: c.k * cellA / (CELL * CELL) })),
    assumptions: A,
  };
}
