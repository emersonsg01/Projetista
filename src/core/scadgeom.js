// Backend geométrico do interpretador OpenSCAD sobre o kernel B-rep (OpenCascade).
// Objetos: { s: TopoDS_Shape, dim: 2|3, color? }. O 2D vive no plano XY (z = 0).
import * as occ from '../occ/occ.js';
import { readMeshFile } from './io.js';

const D2R = Math.PI / 180;
const POLY_FN = 16; // $fn até este valor é intencionalmente poligonal (porcas sextavadas, etc.)

export function scadBackend({ warn = () => {} } = {}) {
  const S3 = (s, color) => ({ s, dim: 3, color });
  const S2 = (s) => ({ s, dim: 2 });
  const regular = (r, n) => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n), 0]);
  // remove vértices repetidos/consecutivos quase iguais (o OpenCascade recusa arestas de comprimento ~0)
  const polyFace = (pts) => {
    const q = [];
    for (const p of pts) { const v = [p[0], p[1], p[2] ?? 0]; const l = q.at(-1); if (!l || Math.hypot(v[0] - l[0], v[1] - l[1], v[2] - l[2]) > 1e-7) q.push(v); }
    while (q.length > 1 && Math.hypot(q[0][0] - q.at(-1)[0], q[0][1] - q.at(-1)[1], q[0][2] - q.at(-1)[2]) <= 1e-7) q.pop();
    if (q.length < 3) throw new Error('polígono degenerado (menos de 3 vértices distintos)');
    return occ.faceFromWires(occ.polygonWire(q));
  };
  const faces = (o) => occ.unique(o.s, 'FACE');
  const colorOf = (list) => list.find((o) => o.color)?.color;

  /** Sólido a partir de triângulos/polígonos (polyhedron, hull, transformações não uniformes). */
  function meshSolid(P, F) {
    const fs = [];
    for (const f of F) {
      if (f.length < 3) continue;
      // OpenSCAD lista as faces em sentido horário vistas de fora: invertemos para anti-horário
      try { fs.push(polyFace([...f].reverse().map((i) => P[i]))); } catch { /* face degenerada */ }
    }
    let s = occ.sew(fs, 1e-6);
    try { if (occ.massProps(s).volume < 0) s = s.Reversed(); } catch { /* casca aberta */ }
    return occ.clean(s);
  }
  function tessPoints(o) {
    const t = occ.tessellate(o.s, { linDefl: 0.05, angDefl: 0.2, edges: false });
    const pts = [];
    for (let i = 0; i < t.positions.length; i += 3) pts.push([t.positions[i], t.positions[i + 1], t.positions[i + 2]]);
    return { pts, tri: t.indices };
  }
  function isUniform(M) {
    const c = [[M[0], M[1], M[2]], [M[4], M[5], M[6]], [M[8], M[9], M[10]]];
    const n = c.map((v) => Math.hypot(...v));
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    return Math.abs(n[0] - n[1]) < 1e-9 * n[0] && Math.abs(n[0] - n[2]) < 1e-9 * n[0] && Math.abs(dot(c[0], c[1])) < 1e-9 && Math.abs(dot(c[0], c[2])) < 1e-9 && Math.abs(dot(c[1], c[2])) < 1e-9;
  }
  const det3 = (M) => M[0] * (M[5] * M[10] - M[9] * M[6]) - M[4] * (M[1] * M[10] - M[9] * M[2]) + M[8] * (M[1] * M[6] - M[5] * M[2]);

  const G = {
    cube([x, y, z], center) { const o = center ? [-x / 2, -y / 2, -z / 2] : [0, 0, 0]; return S3(occ.box(o, [o[0] + x, o[1] + y, o[2] + z])); },
    sphere(r) { return S3(occ.sphere([0, 0, 0], r)); },
    cylinder(h, r1, r2, center, fn) {
      const z0 = center ? -h / 2 : 0;
      if (fn >= 3 && fn <= POLY_FN && Math.abs(r1 - r2) < 1e-12) return S3(occ.translate(occ.prism(polyFace(regular(r1, fn)), [0, 0, h]), [0, 0, z0]));
      if (Math.abs(r1 - r2) < 1e-12) return S3(occ.cylinder([0, 0, z0], [0, 0, 1], r1, h));
      return S3(occ.cone([0, 0, z0], [0, 0, 1], r1, r2, h));
    },
    polyhedron(points, fcs) { return S3(meshSolid(points.map((p) => [p[0], p[1], p[2] ?? 0]), fcs)); },
    square([x, y], center) { const o = center ? [-x / 2, -y / 2] : [0, 0]; return S2(polyFace([[o[0], o[1]], [o[0] + x, o[1]], [o[0] + x, o[1] + y], [o[0], o[1] + y]])); },
    circle(r, fn) {
      if (fn >= 3 && fn <= POLY_FN) return S2(polyFace(regular(r, fn)));
      return S2(occ.faceFromWires(occ.wire([occ.circleEdge([0, 0, 0], [0, 0, 1], r)])));
    },
    polygon(points, paths) {
      const P = points.map((p) => [p[0], p[1], 0]);
      const loops = paths && paths.length ? paths : [P.map((_, i) => i)];
      let s = polyFace(loops[0].map((i) => P[i]));
      for (const l of loops.slice(1)) s = occ.cut(s, polyFace(l.map((i) => P[i])));
      return S2(s);
    },
    transform(o, M) {
      if (isUniform(M)) {
        let s = o.s, L = M;
        if (det3(M) < 0) { s = occ.mirror(s, [0, 0, 0], [1, 0, 0]); L = [-M[0], -M[1], -M[2], 0, M[4], M[5], M[6], 0, M[8], M[9], M[10], 0, M[12], M[13], M[14], 1]; }
        const sc = Math.cbrt(Math.abs(det3(L)));
        if (Math.abs(sc - 1) > 1e-12) { s = occ.scale(s, [0, 0, 0], sc); L = L.map((v, i) => (i < 12 && i % 4 !== 3 ? v / sc : v)); }
        return { ...o, s: occ.place(s, L) };
      }
      // escala não uniforme não existe para geometria exata neste kernel: aproximação por facetas
      warn('escala não uniforme aproximada por facetas (a geometria exata não admite deformação)');
      const T = (p) => [M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12], M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13], M[2] * p[0] + M[6] * p[1] + M[10] * p[2] + M[14]];
      if (o.dim === 2) {
        const out = faces(o).map((f) => { const ws = occ.unique(f, 'WIRE').map((w) => occ.unique(w, 'EDGE').flatMap((e) => occ.edgePolyline(e, 0.05, 0.01).slice(0, -1)).map(T)); let r = polyFace(ws[0]); for (const h of ws.slice(1)) r = occ.cut(r, polyFace(h)); return r; });
        return S2(out.length === 1 ? out[0] : occ.fuseAll(out));
      }
      const { pts, tri } = tessPoints(o);
      const F = [];
      for (let i = 0; i < tri.length; i += 3) F.push([tri[i + 2], tri[i + 1], tri[i]]);
      return S3(meshSolid(pts.map(T), F), o.color);
    },
    resize(o, ns, auto) {
      const bb = occ.bbox(o.s), size = [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]];
      let k = ns.map((n, i) => (n > 0 && size[i] > 0 ? n / size[i] : 0));
      const ref = k.find((x) => x > 0) || 1;
      k = k.map((x) => (x > 0 ? x : auto ? ref : 1));
      return G.transform(o, [k[0], 0, 0, 0, 0, k[1], 0, 0, 0, 0, k[2], 0, 0, 0, 0, 1]);
    },
    color(o, c, alpha) {
      const named = { red: '#e03131', green: '#2f9e44', blue: '#1971c2', yellow: '#fcc419', orange: '#fd7e14', purple: '#7048e8', black: '#212529', white: '#f8f9fa', gray: '#868e96', grey: '#868e96', silver: '#c0c0c0', gold: '#d4af37', brown: '#8b5a2b', cyan: '#15aabf', magenta: '#d6336c', pink: '#f783ac' };
      let hex = typeof c === 'string' ? (c.startsWith('#') ? c.slice(0, 7) : named[c.toLowerCase()]) : null;
      if (Array.isArray(c)) hex = `#${c.slice(0, 3).map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
      void alpha;
      return { ...o, color: hex || o.color };
    },
    union(list) {
      if (list.length === 1) return list[0];
      const dim = list.some((o) => o.dim === 3) ? 3 : 2;
      const same = list.filter((o) => o.dim === dim);
      return { s: occ.clean(occ.fuseAll(same.map((o) => o.s))), dim, color: colorOf(same) };
    },
    difference(base, tools) {
      const t = tools.filter((o) => o.dim === base.dim);
      return t.length ? { ...base, s: occ.clean(occ.cut(base.s, t.map((o) => o.s))) } : base;
    },
    intersection(list) {
      let s = list[0].s;
      for (const o of list.slice(1)) s = occ.common(s, o.s);
      return { ...list[0], s: occ.clean(s) };
    },
    hull(list) {
      const dim = list.some((o) => o.dim === 3) ? 3 : 2;
      const pts = [];
      for (const o of list) {
        if (o.dim === 2) for (const e of occ.unique(o.s, 'EDGE')) pts.push(...occ.edgePolyline(e, 0.05, 0.01));
        else pts.push(...tessPoints(o).pts);
      }
      if (dim === 2) return S2(polyFace(hull2d(pts)));
      warn('hull() 3D aproximado por facetas');
      const { P, F } = hull3d(pts);
      return S3(meshSolid(P, F.map((f) => [...f].reverse())), colorOf(list));
    },
    linearExtrude(o, h, center, twist, scale) {
      const z0 = center ? -h / 2 : 0;
      const out = [];
      for (const f of faces(o)) {
        let solid;
        const sx = scale[0] ?? 1, sy = scale[1] ?? sx;
        if (!twist && Math.abs(sx - 1) < 1e-12 && Math.abs(sy - 1) < 1e-12) solid = occ.prism(f, [0, 0, h]);
        else {
          const steps = twist ? Math.max(2, Math.ceil(Math.abs(twist) / 10)) : 1;
          const wires = [];
          for (let k = 0; k <= steps; k++) {
            const t = k / steps, kx = 1 + (sx - 1) * t, ky = 1 + (sy - 1) * t;
            let g = f;
            if (Math.abs(kx - ky) < 1e-12) { if (Math.abs(kx - 1) > 1e-12) g = occ.scale(g, [0, 0, 0], Math.max(kx, 1e-6)); }
            else g = G.transform(S2(g), [Math.max(kx, 1e-6), 0, 0, 0, 0, Math.max(ky, 1e-6), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]).s;
            g = occ.rotate(occ.translate(g, [0, 0, h * t]), [0, 0, 0], [0, 0, 1], -twist * t);
            wires.push(occ.unique(g, 'WIRE')[0]);
          }
          solid = occ.loft(wires, { ruled: steps === 1 });
        }
        out.push(occ.translate(solid, [0, 0, z0]));
      }
      return S3(out.length === 1 ? out[0] : occ.fuseAll(out), o.color);
    },
    rotateExtrude(o, angle) {
      // o 2D do OpenSCAD usa X como raio e Y como altura: leva o plano XY para XZ e gira em torno de Z
      const g = occ.rotate(o.s, [0, 0, 0], [1, 0, 0], 90);
      const out = occ.unique(g, 'FACE').map((f) => occ.revol(f, [0, 0, 0], [0, 0, 1], Math.min(360, Math.abs(angle)) * Math.sign(angle || 1)));
      return S3(out.length === 1 ? out[0] : occ.fuseAll(out), o.color);
    },
    offset(o, d, kind) {
      const out = faces(o).map((f) => {
        const ws = occ.unique(occ.offsetWire(f, d, kind === 'round' ? 'Arc' : 'Intersection'), 'WIRE');
        if (!ws.length) throw new Error('offset() eliminou o perfil (valor grande demais)');
        const fs = ws.map((w) => occ.faceFromWires(w)).sort((a, b) => occ.faceArea(b) - occ.faceArea(a));
        return fs.length > 1 ? occ.cut(fs[0], fs.slice(1)) : fs[0];
      });
      return S2(out.length === 1 ? out[0] : occ.fuseAll(out));
    },
    importFile(file) {
      const { positions: p, indices: t } = readMeshFile(file);
      const P = []; for (let i = 0; i < p.length; i += 3) P.push([p[i], p[i + 1], p[i + 2]]);
      const F = []; for (let i = 0; i < t.length; i += 3) F.push([t[i + 2], t[i + 1], t[i]]);
      return S3(meshSolid(P, F));
    },
  };
  return G;
}

// ----------------------------------------------------------------- envoltórias convexas
function hull2d(pts) {
  const P = [...new Map(pts.map((p) => [`${p[0].toFixed(7)},${p[1].toFixed(7)}`, p])).values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of P) { while (lo.length >= 2 && cr(lo.at(-2), lo.at(-1), p) <= 0) lo.pop(); lo.push(p); }
  for (const p of [...P].reverse()) { while (up.length >= 2 && cr(up.at(-2), up.at(-1), p) <= 0) up.pop(); up.push(p); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

/** Envoltória convexa 3D incremental; faces anti-horárias vistas de fora. */
function hull3d(input) {
  const P = [...new Map(input.map((p) => [`${p[0].toFixed(6)},${p[1].toFixed(6)},${p[2].toFixed(6)}`, p])).values()];
  if (P.length > 4000) P.splice(0, P.length, ...P.filter((_, i) => i % Math.ceil(P.length / 4000) === 0));
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const eps = 1e-9 * Math.max(1, ...P.map((p) => Math.hypot(...p)));
  // tetraedro inicial
  let i0 = 0, i1 = -1, i2 = -1, i3 = -1;
  for (let i = 1; i < P.length; i++) if (Math.hypot(...sub(P[i], P[i0])) > eps) { i1 = i; break; }
  for (let i = 1; i < P.length && i1 >= 0; i++) if (Math.hypot(...cross(sub(P[i1], P[i0]), sub(P[i], P[i0]))) > eps) { i2 = i; break; }
  for (let i = 1; i < P.length && i2 >= 0; i++) if (Math.abs(dot(cross(sub(P[i1], P[i0]), sub(P[i2], P[i0])), sub(P[i], P[i0]))) > eps) { i3 = i; break; }
  if (i3 < 0) throw new Error('hull(): pontos coplanares');
  const normal = (f) => cross(sub(P[f[1]], P[f[0]]), sub(P[f[2]], P[f[0]]));
  let F = [[i0, i1, i2], [i0, i2, i3], [i0, i3, i1], [i1, i3, i2]];
  const cen = [0, 1, 2].map((k) => (P[i0][k] + P[i1][k] + P[i2][k] + P[i3][k]) / 4);
  F = F.map((f) => (dot(normal(f), sub(P[f[0]], cen)) < 0 ? [f[0], f[2], f[1]] : f));
  for (let i = 0; i < P.length; i++) {
    if (i === i0 || i === i1 || i === i2 || i === i3) continue;
    const vis = F.map((f) => dot(normal(f), sub(P[i], P[f[0]])) > eps);
    if (!vis.some(Boolean)) continue;
    const edges = new Map();
    F.forEach((f, k) => { if (vis[k]) for (let j = 0; j < 3; j++) { const a = f[j], b = f[(j + 1) % 3]; const key = `${b},${a}`; if (edges.has(key)) edges.delete(key); else edges.set(`${a},${b}`, [a, b]); } });
    F = F.filter((_, k) => !vis[k]);
    for (const [a, b] of edges.values()) F.push([a, b, i]);
  }
  return { P, F };
}
