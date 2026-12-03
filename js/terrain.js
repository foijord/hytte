import * as THREE from 'three';

// The terrain mesh: one rectilinear grid whose spacing is graded by distance
// from the property - 0.25 m over the site square (web/heights_site.bin,
// the full LiDAR resolution), 0.5 m in a BAND around it and 1 m beyond.
// Every column and row runs the full width, so the tiers join without seams;
// where a fine column crosses a coarse row the cells are just long and thin.
//
// Coordinates: E/N in EPSG:25833; scene x = E - originE, z = originN - N.
// grid.xs / grid.zs are the vertex columns / rows in scene coordinates, both
// ascending (west to east, north to south); vertex k = i * nx + j.

const BAND = 50;            // m of 0.5 m spacing around the 0.25 m square

// offsets t from the first coarse sample along one axis: 1 m steps, then
// 0.5 m from BAND before the fine square, the fine samples, and back out
function gradedAxis(count, step, fineT0, fineCount, fineStep) {
  const last = (count - 1) * step;
  const fineT1 = fineT0 + (fineCount - 1) * fineStep;
  const out = [];
  let t = 0;
  while (t < fineT0 - BAND - 1e-6) { out.push(t); t += 2 * step; }
  while (t < fineT0 - 0.1) { out.push(t); t += step; }
  for (let k = 0; k < fineCount; k++) out.push(fineT0 + k * fineStep);
  t = Math.ceil((fineT1 + 0.1) / step) * step;
  while (t <= fineT1 + BAND + 1e-6 && t <= last + 1e-6) { out.push(t); t += step; }
  while (t <= last + 1e-6) { out.push(t); t += 2 * step; }
  if (out[out.length - 1] < last - 1e-6) out.push(last);
  return out;
}

export function buildGrid(meta) {
  const s = meta.site;
  const tx = s ? gradedAxis(meta.cols, meta.res, s.e0 - meta.e0, s.cols, s.res)
               : Array.from({ length: meta.cols }, (_, j) => j * meta.res);
  const tz = s ? gradedAxis(meta.rows, meta.res, meta.n0 - s.n0, s.rows, s.res)
               : Array.from({ length: meta.rows }, (_, i) => i * meta.res);
  const es = Float64Array.from(tx, t => meta.e0 + t);
  const ns = Float64Array.from(tz, t => meta.n0 - t);
  return {
    nx: es.length, nz: ns.length, es, ns,
    xs: Float64Array.from(es, e => e - meta.originE),
    zs: Float64Array.from(ns, n => meta.originN - n),
  };
}

// index c of the cell axis[c] <= v < axis[c + 1], clamped to the grid
export function cellOf(axis, v) {
  let lo = 0, hi = axis.length - 2;
  if (v <= axis[0]) return 0;
  if (v >= axis[hi]) return hi;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (axis[mid] <= v) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export function spacingAt(axis, v) {
  const c = cellOf(axis, v);
  return axis[c + 1] - axis[c];
}

// height of the mesh at scene (x, z), bilinear over its vertices; null
// outside the grid
export function gridHeight(grid, pos, x, z) {
  const { nx, xs, zs } = grid;
  if (x < xs[0] || z < zs[0] || x > xs[nx - 1] || z > zs[grid.nz - 1]) return null;
  const j = cellOf(xs, x), i = cellOf(zs, z);
  const dx = (x - xs[j]) / (xs[j + 1] - xs[j]), dz = (z - zs[i]) / (zs[i + 1] - zs[i]);
  const y = k => pos[k * 3 + 1];
  const k = i * nx + j;
  return (y(k) * (1 - dx) + y(k + 1) * dx) * (1 - dz)
       + (y(k + nx) * (1 - dx) + y(k + nx + 1) * dx) * dz;
}

// vertex normals from central differences on the (unevenly spaced) grid,
// for rows i0..i1 and columns j0..j1 - cheaper than computeVertexNormals
// and local, so a carve only redoes the part it touched
export function gridNormals(grid, pos, nrm, i0 = 0, i1 = grid.nz - 1, j0 = 0, j1 = grid.nx - 1) {
  const { nx, nz, xs, zs } = grid;
  for (let i = Math.max(i0, 0); i <= Math.min(i1, nz - 1); i++) {
    const ia = i > 0 ? i - 1 : i, ib = i < nz - 1 ? i + 1 : i;
    const iz = 1 / (zs[ib] - zs[ia]);
    for (let j = Math.max(j0, 0); j <= Math.min(j1, nx - 1); j++) {
      const ja = j > 0 ? j - 1 : j, jb = j < nx - 1 ? j + 1 : j;
      const hx = (pos[(i * nx + jb) * 3 + 1] - pos[(i * nx + ja) * 3 + 1]) / (xs[jb] - xs[ja]);
      const hz = (pos[(ib * nx + j) * 3 + 1] - pos[(ia * nx + j) * 3 + 1]) * iz;
      const l = 1 / Math.sqrt(hx * hx + 1 + hz * hz);
      const k = (i * nx + j) * 3;
      nrm[k] = -hx * l; nrm[k + 1] = l; nrm[k + 2] = -hz * l;
    }
  }
}

// triangles for the grid squares in rows i0..i1 and columns j0..j1 (square
// (i, j) has corners a = (i, j), b = (i, j + 1), c = (i + 1, j), d = (i + 1, j + 1)).
// Each square is split along the diagonal whose ends are closer in height,
// so a rock edge or a cut face running at an angle to the grid follows the
// diagonals instead of zig-zagging across them.
export function gridIndices(grid, pos, idx, i0 = 0, i1 = grid.nz - 2, j0 = 0, j1 = grid.nx - 2) {
  const { nx, nz } = grid;
  for (let i = Math.max(i0, 0); i <= Math.min(i1, nz - 2); i++) {
    for (let j = Math.max(j0, 0); j <= Math.min(j1, nx - 2); j++) {
      const a = i * nx + j, b = a + 1, c = a + nx, d = c + 1;
      let p = (i * (nx - 1) + j) * 6;
      if (Math.abs(pos[b * 3 + 1] - pos[c * 3 + 1]) <= Math.abs(pos[a * 3 + 1] - pos[d * 3 + 1])) {
        idx[p++] = a; idx[p++] = c; idx[p++] = b;
        idx[p++] = b; idx[p++] = c; idx[p++] = d;
      } else {
        idx[p++] = a; idx[p++] = c; idx[p++] = d;
        idx[p++] = a; idx[p++] = d; idx[p++] = b;
      }
    }
  }
}

// the orthophoto data/ortho_16cm.jpg covers E 71128..71728, N 6457799..6458399
const ORTHO = { e0: 71128, n0: 6457799, size: 600 };

// geometry: position, normal, uv (orthophoto) and aGw (x = rock blasted
// out at the vertex, y = fill raised by a terraform pad; written by the
// viewer's excavation pass, drawn by the material below)
export function buildTerrainGeometry(grid, ground) {
  const { nx, nz, xs, zs, es, ns } = grid;
  const pos = new Float32Array(nx * nz * 3);
  const uv = new Float32Array(nx * nz * 2);
  for (let i = 0; i < nz; i++) {
    const v = (ns[i] - ORTHO.n0) / ORTHO.size;
    for (let j = 0; j < nx; j++) {
      const k = i * nx + j;
      pos[k * 3] = xs[j];
      pos[k * 3 + 1] = ground(es[j], ns[i]);
      pos[k * 3 + 2] = zs[i];
      uv[k * 2] = (es[j] - ORTHO.e0) / ORTHO.size;
      uv[k * 2 + 1] = v;
    }
  }
  const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
  gridIndices(grid, pos, idx);
  const nrm = new Float32Array(nx * nz * 3);
  gridNormals(grid, pos, nrm);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('aGw', new THREE.BufferAttribute(new Float32Array(nx * nz * 2), 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  return geo;
}

// ------------------------------------------------------------- material
// MeshStandardMaterial with the orthophoto, plus:
//  - blasted rock: where aGw.x > 0, fresh grey rock on the faces (with faint
//    drill-hole traces) and crushed stone on the floors
//  - fill (aGw.y > 0): earthy tint
//  - natural steep faces: the photo smears down them, so they keep its
//    local tone (a blurred mip level) with rock texture from 3D noise
//  - uBare: the old cabin painted out of the photo (web/tex/ortho_bare.png)
//  - uContours: 0.5 m contour lines, every metre stronger

const FRAG_PARS = /* glsl */ `
varying vec2 vGw;
varying vec3 vWPos;
varying vec3 vONormal;
uniform float uContours;
uniform float uBare;
uniform sampler2D uBareMap;
uniform vec4 uBareRect;     // x west, z north edge, width, depth (scene m)

float tHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float tNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(tHash(i), tHash(i + vec3(1, 0, 0)), f.x),
                 mix(tHash(i + vec3(0, 1, 0)), tHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(tHash(i + vec3(0, 0, 1)), tHash(i + vec3(1, 0, 1)), f.x),
                 mix(tHash(i + vec3(0, 1, 1)), tHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float tFbm(vec3 p) {
  float s = 0.0, a = 0.5;
  for (int k = 0; k < 4; k++) { s += a * tNoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s / 0.9375;
}
`;

const FRAG_GROUND = /* glsl */ `
{
  vec3 nrm = normalize(vONormal);
  float up = nrm.y;
  float n1 = tFbm(vWPos * 1.7);
  float n2 = tNoise(vWPos * 9.0);
  // today's cabin painted out of the photo
  vec2 buv = vec2((vWPos.x - uBareRect.x) / uBareRect.z, 1.0 - (vWPos.z - uBareRect.y) / uBareRect.w);
  float bare = 0.0;
  vec4 bareTone = vec4(0.0);
  if (uBare > 0.5 && buv.x >= 0.0 && buv.y >= 0.0 && buv.x <= 1.0 && buv.y <= 1.0) {
    vec4 b = texture2D(uBareMap, buv);
    bare = b.a;
    bareTone = textureLod(uBareMap, buv, 3.0);
    diffuseColor.rgb = mix(diffuseColor.rgb, b.rgb * (0.9 + 0.2 * n1), bare);
  }
  // natural steep faces: keep the photo's local tone, rock texture from noise
  #ifdef USE_MAP
  float steep = 1.0 - smoothstep(0.42, 0.72, up);
  if (steep > 0.0) {
    vec3 tone = mix(textureLod(map, vMapUv, 4.0).rgb, bareTone.rgb, bare * bareTone.a);
    float l = dot(tone, vec3(0.2126, 0.7152, 0.0722));
    tone = mix(vec3(l), tone, 0.6) * 1.1;
    diffuseColor.rgb = mix(diffuseColor.rgb, tone * (0.6 + 0.8 * n1) * (0.9 + 0.2 * n2), steep);
  }
  #endif
  // blasted rock: faces and crushed-stone floor
  float cut = smoothstep(0.02, 0.3, vGw.x);
  if (cut > 0.0) {
    float face = 1.0 - smoothstep(0.55, 0.85, up);
    vec2 t = normalize(vec2(-nrm.z, nrm.x) + 1e-5);
    float drill = smoothstep(0.8, 1.0, abs(fract(dot(vWPos.xz, t) / 0.6) * 2.0 - 1.0));
    vec3 rock = vec3(0.30, 0.29, 0.27) * (0.7 + 0.6 * n1) * (0.9 + 0.2 * n2) * (1.0 - 0.2 * drill * face);
    vec3 gravel = vec3(0.37, 0.35, 0.31) * (0.75 + 0.5 * tNoise(vWPos * 23.0)) * (0.9 + 0.2 * n1);
    diffuseColor.rgb = mix(diffuseColor.rgb, mix(gravel, rock, face), cut);
  }
  // fill raised by terraform pads
  float fill = smoothstep(0.02, 0.15, vGw.y);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.25, 0.2, 0.14) * (0.85 + 0.3 * n2), fill * 0.75);
}
`;

// drawn over the lit colour, so they read the same in sun and shade;
// faded out where the lines would crowd (steep or far) and on dead-flat
// ground (pit floors, the sea), where a whole area sits on one level
const FRAG_CONTOURS = /* glsl */ `
if (uContours > 0.5) {
  float h = vWPos.y;
  float fw = max(fwidth(h), 1e-5);
  float d1 = abs(fract(h / 0.5 + 0.5) - 0.5) * 0.5;
  float d2 = abs(fract(h + 0.5) - 0.5);
  float slope = 1.0 - smoothstep(0.9990, 0.99995, normalize(vONormal).y);
  float near = 1.0 - smoothstep(60.0, 120.0, distance(cameraPosition, vWPos));
  float a1 = (1.0 - smoothstep(0.2 * fw, 0.8 * fw, d1)) * (1.0 - smoothstep(0.04, 0.09, fw));
  float a2 = (1.0 - smoothstep(0.45 * fw, 1.15 * fw, d2)) * (1.0 - smoothstep(0.1, 0.22, fw));
  float a = max(a1 * 0.32, a2 * 0.62) * slope * near;
  gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.0, 0.95, 0.82), a);
}
`;

export function createTerrainMaterial(map) {
  const uniforms = {
    uContours: { value: 0 },
    uBare: { value: 0 },
    uBareMap: { value: null },
    uBareRect: { value: new THREE.Vector4(0, 0, 1, 1) },
  };
  const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, map });
  if (!map) mat.color.setHex(0x76705f);
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec2 aGw;
varying vec2 vGw;
varying vec3 vWPos;
varying vec3 vONormal;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
vGw = aGw;
vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vONormal = normal;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + FRAG_PARS)
      .replace('#include <map_fragment>', '#include <map_fragment>\n' + FRAG_GROUND)
      .replace('#include <tonemapping_fragment>', FRAG_CONTOURS + '\n#include <tonemapping_fragment>');
  };
  mat.customProgramCacheKey = () => 'terrain-ground-v1';
  mat.userData.uniforms = uniforms;
  return mat;
}

// the painted-out patch: texture + its extent from web/tex/ortho_bare.json
export async function loadBarePatch(material, meta) {
  const r = await fetch('web/tex/ortho_bare.json');
  if (!r.ok) return false;
  const b = await r.json();
  const tex = await new THREE.TextureLoader().loadAsync('web/tex/ortho_bare.png');
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  const u = material.userData.uniforms;
  u.uBareMap.value = tex;
  u.uBareRect.value.set(b.e0 - meta.originE, meta.originN - b.n1, b.e1 - b.e0, b.n1 - b.n0);
  return true;
}
