// Montagem com juntas (rígida, rotação, deslizante, cilíndrica) e estudo de movimento:
// a cinemática é recalculada só com matrizes (sem refazer o B-rep) para animar e, em
// quadros amostrados, as interferências entre corpos são medidas na geometria exata.
import * as occ from '../occ/occ.js';
import { selectFaces } from '../occ/select.js';
import { axisVec } from './kernel.js';
import { evaluate } from './expr.js';

export const I4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export function mul4(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
/** Inversa de uma transformação rígida (rotação + translação). */
export function invRigid(m) {
  const r = [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, 0, 0, 0, 1];
  const t = [m[12], m[13], m[14]];
  r[12] = -(r[0] * t[0] + r[4] * t[1] + r[8] * t[2]);
  r[13] = -(r[1] * t[0] + r[5] * t[1] + r[9] * t[2]);
  r[14] = -(r[2] * t[0] + r[6] * t[1] + r[10] * t[2]);
  return r;
}
export const applyP = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
export const applyV = (m, v) => [m[0] * v[0] + m[4] * v[1] + m[8] * v[2], m[1] * v[0] + m[5] * v[1] + m[9] * v[2], m[2] * v[0] + m[6] * v[1] + m[10] * v[2]];

/** Rotação de `deg` graus em torno do eixo (o, a). */
export function rotAbout(o, a, deg) {
  const l = Math.hypot(...a) || 1, [x, y, z] = a.map((c) => c / l), t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), k = 1 - c;
  const R = [k * x * x + c, k * x * y + s * z, k * x * z - s * y, 0, k * x * y - s * z, k * y * y + c, k * y * z + s * x, 0, k * x * z + s * y, k * y * z - s * x, k * z * z + c, 0, 0, 0, 0, 1];
  const p = applyV(R, o);
  R[12] = o[0] - p[0]; R[13] = o[1] - p[1]; R[14] = o[2] - p[2];
  return R;
}
export const translateM = (v) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, v[0], v[1], v[2], 1];

export const JOINT_KINDS = { rigid: 'Rígida', revolute: 'Rotação', slider: 'Deslizante', cylindrical: 'Cilíndrica' };

/**
 * Eixo da junta no pose de repouso: vem da face de referência (cilindro → eixo do cilindro,
 * plano → normal no centro da face) ou de origem/eixo digitados.
 */
export function jointAxis(f, ctx, bodies) {
  let origin = f.origin ? ctx.vec(f.origin) : [0, 0, 0];
  let axis = f.axis ? axisVec(Array.isArray(f.axis) ? ctx.vec(f.axis) : f.axis) : [0, 0, 1];
  if (f.ref && f.ref.body) {
    const rb = bodies.get(f.ref.body);
    if (!rb) throw new Error(`Corpo de referência '${f.ref.body}' não existe`);
    const face = selectFaces(rb.m, { near: f.ref.near, ...(f.ref.type ? { type: f.ref.type } : {}) }, ctx.ev)[0];
    if (face.type === 'Cylinder') { origin = face.axisPoint; axis = face.axis; }
    else if (face.type === 'Plane') { origin = face.centroid; axis = face.normal; }
    else if (face.center) origin = face.center;
    // a face foi medida na posição atual do corpo de referência: volta ao repouso
    if (rb.motion) { const inv = invRigid(rb.motion); origin = applyP(inv, origin); axis = applyV(inv, axis); }
  }
  const l = Math.hypot(...axis) || 1;
  return { origin, axis: axis.map((c) => c / l) };
}

/** Matriz local da junta para os valores dados (ângulo em graus, distância em mm). */
export function jointLocal(kind, { origin, axis }, angle = 0, distance = 0) {
  switch (kind) {
    case 'revolute': return rotAbout(origin, axis, angle);
    case 'slider': return translateM(axis.map((c) => c * distance));
    case 'cylindrical': return mul4(translateM(axis.map((c) => c * distance)), rotAbout(origin, axis, angle));
    default: return I4;
  }
}

export function clampJoint(f, ctx, angle, distance, warn) {
  const lim = (v, lo, hi, what) => {
    const a = lo === '' || lo === undefined || lo === null ? -Infinity : ctx.num(lo);
    const b = hi === '' || hi === undefined || hi === null ? Infinity : ctx.num(hi);
    if (v < a || v > b) { warn?.(`${f.name}: ${what} ${v} fora do limite [${a}, ${b}] — limitado`); return Math.min(b, Math.max(a, v)); }
    return v;
  };
  return {
    angle: lim(angle, f.min, f.max, 'ângulo'),
    distance: f.kind === 'cylindrical' ? lim(distance, f.min2, f.max2, 'distância') : f.kind === 'slider' ? lim(distance, f.min, f.max, 'distância') : distance,
  };
}

/**
 * Estudo de movimento: varia as juntas indicadas e devolve, por quadro, a matriz de cada
 * corpo em movimento relativa à posição atual do modelo (para animar a malha já exibida),
 * mais as interferências encontradas nos quadros verificados.
 */
export function motionStudy(doc, { drivers = [], steps = 60, interference = true, checks = 24 } = {}) {
  const joints = doc.features.filter((f) => f.type === 'joint' && !f.suppressed);
  if (!joints.length) throw new Error('O modelo não tem juntas. Crie uma em Montagem › Junta.');
  if (!drivers.length) throw new Error('Escolha ao menos uma junta para mover');
  const table = doc.paramTable(), resolve = table.resolver();
  const ev = (v) => evaluate(v, resolve);
  const ctx = { num: (v) => ev(v), vec: (v) => v.map(ev), ev };
  // eixos de cada junta, medidos na regeneração atual (posição de repouso)
  const rest = new Map();
  for (const st of doc.status) if (st.type === 'joint' && st.output?.axis) rest.set(st.name, st.output);
  const drv = new Map(drivers.map((d) => [d.joint, d]));
  for (const d of drivers) if (!joints.some((j) => j.name === d.joint)) throw new Error(`Junta '${d.joint}' não existe`);
  const pose = (t) => {
    const M = new Map();
    for (const j of joints) {
      const r = rest.get(j.name);
      if (!r) continue;
      const d = drv.get(j.name);
      let angle = j.angle !== undefined ? ev(j.angle) : 0, distance = j.distance !== undefined ? ev(j.distance) : 0;
      if (d) {
        const v = ev(d.from) + (ev(d.to) - ev(d.from)) * t;
        if (j.kind === 'slider') distance = v; else angle = v;
        if (d.to2 !== undefined && j.kind === 'cylindrical') distance = ev(d.from2 ?? 0) + (ev(d.to2) - ev(d.from2 ?? 0)) * t;
      }
      ({ angle, distance } = clampJoint(j, ctx, angle, distance));
      const P = j.parent ? M.get(j.parent) || r.parentMotion || I4 : I4;
      M.set(j.body, mul4(P, jointLocal(j.kind, r, angle, distance)));
    }
    return M;
  };
  const cur = new Map([...doc.bodies].filter(([, b]) => b.motion).map(([n, b]) => [n, b.motion]));
  const frames = [];
  const n = Math.max(2, Math.min(720, steps | 0));
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const M = pose(t);
    const mats = {};
    for (const [body, m] of M) mats[body] = mul4(m, invRigid(cur.get(body) || I4));
    frames.push({ t, values: Object.fromEntries(drivers.map((d) => [d.joint, ev(d.from) + (ev(d.to) - ev(d.from)) * t])), matrices: mats });
  }
  // interferências nos quadros amostrados (geometria exata transformada)
  const collisions = [], checkedFrames = new Set();
  if (interference) {
    const moving = new Set(frames.flatMap((f) => Object.keys(f.matrices)));
    const names = [...doc.bodies.keys()];
    const every = Math.max(1, Math.round((n - 1) / Math.max(1, checks - 1)));
    for (let i = 0; i < n; i += every) {
      const fr = frames[i];
      checkedFrames.add(i);
      const shape = (b) => (fr.matrices[b] ? occ.place(doc.bodies.get(b).m.shape, fr.matrices[b]) : doc.bodies.get(b).m.shape);
      const boxes = new Map(names.map((b) => [b, occ.bbox(shape(b), false)]));
      for (let a = 0; a < names.length; a++) for (let b = a + 1; b < names.length; b++) {
        const A = names[a], B = names[b];
        if (!moving.has(A) && !moving.has(B)) continue;
        const ba = boxes.get(A), bb = boxes.get(B);
        if ([0, 1, 2].some((k) => ba.max[k] < bb.min[k] - 1e-6 || bb.max[k] < ba.min[k] - 1e-6)) continue;
        try {
          const v = occ.massProps(occ.common(shape(A), shape(B))).volume;
          if (v > 1e-3) collisions.push({ frame: i, t: fr.t, a: A, b: B, volume: +v.toFixed(4) });
        } catch { /* booleana falhou neste quadro */ }
      }
    }
  }
  // pares que se sobrepõem em todos os quadros verificados = interferência fixa (ex.: pino sem furo),
  // separada das colisões que só acontecem em parte do movimento
  const checked = checkedFrames.size;
  const byPair = new Map();
  for (const c of collisions) { const k = [c.a, c.b].sort().join('|'); byPair.set(k, (byPair.get(k) || 0) + 1); }
  const persistent = [...byPair].filter(([, cnt]) => checked > 1 && cnt >= checked).map(([k]) => k.split('|'));
  for (const c of collisions) c.persistent = persistent.some(([a, b]) => (a === c.a && b === c.b) || (a === c.b && b === c.a));
  return { frames, collisions, persistent, bodies: [...new Set(frames.flatMap((f) => Object.keys(f.matrices)))], steps: n };
}
