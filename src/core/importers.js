// Leitura de arquivos de outros programas: desenhos 2D (DXF, SVG) viram esboços editáveis,
// projetos do FreeCAD (.FCStd) e B-rep nativo (.brep) viram corpos exatos, malhas (3MF, PLY,
// OFF, GLB) se somam a STL/OBJ, e o que o kernel não lê sozinho (IGES…) é convertido pelo
// FreeCAD instalado no computador, quando existir.
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

// ----------------------------------------------------------------- ZIP (3MF, FCStd)
export function unzip(buf) {
  const files = new Map();
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Arquivo ZIP inválido ou corrompido');
  const n = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let k = 0; k < n; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    const lnl = buf.readUInt16LE(off + 26), lxl = buf.readUInt16LE(off + 28);
    const data = buf.subarray(off + 30 + lnl + lxl, off + 30 + lnl + lxl + csize);
    files.set(name, method === 8 ? zlib.inflateRawSync(data) : method === 0 ? Buffer.from(data) : null);
    p += 46 + nlen + xlen + clen;
  }
  return files;
}

// ----------------------------------------------------------------- malhas extras
/** 3MF: todos os objetos do modelo, com as transformações dos itens de montagem. */
export function read3MF(buf) {
  const z = unzip(buf);
  const name = [...z.keys()].find((k) => /3dmodel\.model$/i.test(k));
  if (!name) throw new Error('3MF sem 3dmodel.model');
  const xml = z.get(name).toString('utf8');
  const pos = [], idx = [];
  const objRe = /<object\b[^>]*\bid="(\d+)"[^>]*>([\s\S]*?)<\/object>/g;
  const meshes = new Map();
  let m;
  while ((m = objRe.exec(xml))) {
    const v = [...m[2].matchAll(/<vertex\b[^>]*x="([^"]+)"[^>]*y="([^"]+)"[^>]*z="([^"]+)"/g)].map((a) => [+a[1], +a[2], +a[3]]);
    const t = [...m[2].matchAll(/<triangle\b[^>]*v1="(\d+)"[^>]*v2="(\d+)"[^>]*v3="(\d+)"/g)].map((a) => [+a[1], +a[2], +a[3]]);
    if (v.length) meshes.set(m[1], { v, t });
  }
  const items = [...xml.matchAll(/<item\b[^>]*objectid="(\d+)"([^>]*)\/?>/g)].map((a) => ({ id: a[1], tf: (a[2].match(/transform="([^"]+)"/) || [])[1] }));
  const use = items.length ? items : [...meshes.keys()].map((id) => ({ id }));
  for (const it of use) {
    const me = meshes.get(it.id);
    if (!me) continue;
    const T = it.tf ? it.tf.trim().split(/\s+/).map(Number) : null; // 3×4, linhas
    const base = pos.length / 3;
    for (const [x, y, z] of me.v) {
      if (T) pos.push(x * T[0] + y * T[3] + z * T[6] + T[9], x * T[1] + y * T[4] + z * T[7] + T[10], x * T[2] + y * T[5] + z * T[8] + T[11]);
      else pos.push(x, y, z);
    }
    for (const [a, b, c] of me.t) idx.push(base + a, base + b, base + c);
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

/** PLY ASCII ou binário (little/big endian). */
export function readPLY(buf) {
  const headEnd = buf.indexOf('end_header');
  if (headEnd < 0) throw new Error('PLY sem cabeçalho');
  const head = buf.subarray(0, headEnd).toString('latin1');
  let dataStart = headEnd + 'end_header'.length;
  while (buf[dataStart] === 0x0d || buf[dataStart] === 0x0a) { dataStart++; if (buf[dataStart - 1] === 0x0a) break; }
  const fmt = (head.match(/format\s+(\w+)/) || [])[1];
  const elements = [];
  for (const line of head.split(/\r?\n/)) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'element') elements.push({ name: p[1], count: +p[2], props: [] });
    else if (p[0] === 'property') elements.at(-1).props.push(p[1] === 'list' ? { list: true, ct: p[2], it: p[3], name: p[4] } : { t: p[1], name: p[2] });
  }
  const pos = [], idx = [];
  if (fmt === 'ascii') {
    const tok = buf.subarray(dataStart).toString('latin1').trim().split(/\s+/).map(Number);
    let i = 0;
    for (const el of elements) for (let k = 0; k < el.count; k++) {
      const vals = {};
      for (const pr of el.props) { if (pr.list) { const n = tok[i++]; vals[pr.name] = tok.slice(i, i + n); i += n; } else vals[pr.name] = tok[i++]; }
      if (el.name === 'vertex') pos.push(vals.x, vals.y, vals.z);
      else if (el.name === 'face') { const f = vals.vertex_indices || vals.vertex_index || []; for (let j = 1; j + 1 < f.length; j++) idx.push(f[0], f[j], f[j + 1]); }
    }
  } else {
    const le = fmt !== 'binary_big_endian';
    const size = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2, int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
    const rd = (t, o) => {
      switch (t) {
        case 'char': case 'int8': return buf.readInt8(o);
        case 'uchar': case 'uint8': return buf.readUInt8(o);
        case 'short': case 'int16': return le ? buf.readInt16LE(o) : buf.readInt16BE(o);
        case 'ushort': case 'uint16': return le ? buf.readUInt16LE(o) : buf.readUInt16BE(o);
        case 'int': case 'int32': return le ? buf.readInt32LE(o) : buf.readInt32BE(o);
        case 'uint': case 'uint32': return le ? buf.readUInt32LE(o) : buf.readUInt32BE(o);
        case 'float': case 'float32': return le ? buf.readFloatLE(o) : buf.readFloatBE(o);
        default: return le ? buf.readDoubleLE(o) : buf.readDoubleBE(o);
      }
    };
    let o = dataStart;
    for (const el of elements) for (let k = 0; k < el.count; k++) {
      const vals = {};
      for (const pr of el.props) {
        if (pr.list) { const n = rd(pr.ct, o); o += size[pr.ct]; const arr = []; for (let j = 0; j < n; j++) { arr.push(rd(pr.it, o)); o += size[pr.it]; } vals[pr.name] = arr; }
        else { vals[pr.name] = rd(pr.t, o); o += size[pr.t]; }
      }
      if (el.name === 'vertex') pos.push(vals.x, vals.y, vals.z);
      else if (el.name === 'face') { const f = vals.vertex_indices || vals.vertex_index || []; for (let j = 1; j + 1 < f.length; j++) idx.push(f[0], f[j], f[j + 1]); }
    }
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

export function readOFF(s) {
  const tok = s.replace(/#.*$/gm, '').trim().split(/\s+/);
  let i = 0;
  if (/^C?OFF$/.test(tok[0])) i++;
  const nv = +tok[i++], nf = +tok[i++]; i++;
  const pos = [], idx = [];
  for (let k = 0; k < nv; k++) { pos.push(+tok[i], +tok[i + 1], +tok[i + 2]); i += 3; }
  for (let k = 0; k < nf; k++) { const n = +tok[i++]; const f = tok.slice(i, i + n).map(Number); i += n; for (let j = 1; j + 1 < n; j++) idx.push(f[0], f[j], f[j + 1]); }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

/** GLB (glTF 2.0 binário): todas as primitivas de triângulos, com a hierarquia de nós. */
export function readGLB(buf) {
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('Arquivo GLB inválido (use .glb binário)');
  let o = 12, json = null, bin = null;
  while (o < buf.length) {
    const len = buf.readUInt32LE(o), type = buf.readUInt32LE(o + 4);
    const chunk = buf.subarray(o + 8, o + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(chunk.toString('utf8'));
    else if (type === 0x004e4942) bin = chunk;
    o += 8 + len;
  }
  const acc = (i) => {
    const a = json.accessors[i], bv = json.bufferViews[a.bufferView];
    const comps = { SCALAR: 1, VEC3: 3, VEC4: 4, VEC2: 2 }[a.type];
    const C = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array }[a.componentType];
    const start = (bv.byteOffset || 0) + (a.byteOffset || 0), stride = bv.byteStride || comps * C.BYTES_PER_ELEMENT;
    const out = [];
    for (let k = 0; k < a.count; k++) for (let c = 0; c < comps; c++) {
      const at = start + k * stride + c * C.BYTES_PER_ELEMENT;
      out.push(C === Float32Array ? bin.readFloatLE(at) : C === Uint32Array ? bin.readUInt32LE(at) : C === Uint16Array ? bin.readUInt16LE(at) : bin.readUInt8(at));
    }
    return out;
  };
  const pos = [], idx = [];
  const mulM = (a, b) => { const r = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) for (let k = 0; k < 4; k++) r[c * 4 + rr] += a[k * 4 + rr] * b[c * 4 + k]; return r; };
  const local = (n) => {
    if (n.matrix) return n.matrix;
    const [x, y, z, w] = n.rotation || [0, 0, 0, 1], s = n.scale || [1, 1, 1], t = n.translation || [0, 0, 0];
    return [(1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0, 2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0, 2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0, t[0], t[1], t[2], 1];
  };
  const visit = (ni, M) => {
    const n = json.nodes[ni], W = mulM(M, local(n));
    if (n.mesh !== undefined) for (const pr of json.meshes[n.mesh].primitives) {
      if (pr.mode !== undefined && pr.mode !== 4) continue;
      const p = acc(pr.attributes.POSITION), base = pos.length / 3;
      for (let k = 0; k < p.length; k += 3) pos.push(W[0] * p[k] + W[4] * p[k + 1] + W[8] * p[k + 2] + W[12], W[1] * p[k] + W[5] * p[k + 1] + W[9] * p[k + 2] + W[13], W[2] * p[k] + W[6] * p[k + 1] + W[10] * p[k + 2] + W[14]);
      const ix = pr.indices !== undefined ? acc(pr.indices) : Array.from({ length: p.length / 3 }, (_, k) => k);
      for (const i of ix) idx.push(base + i);
    }
    for (const c of n.children || []) visit(c, W);
  };
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  // glTF é Y para cima e em metros; o Tesseract CAD é Z para cima e em mm
  const Yup = [1000, 0, 0, 0, 0, 0, 1000, 0, 0, -1000, 0, 0, 0, 0, 0, 1];
  const roots = json.scenes?.[json.scene || 0]?.nodes || json.nodes.map((_, i) => i);
  for (const r of roots) visit(r, mulM(Yup, I));
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

// ----------------------------------------------------------------- desenhos 2D → esboço
/**
 * Constrói a definição de esboço a partir de primitivas 2D, juntando extremidades que
 * coincidem (tolerância) para que os contornos fechados virem perfis extrudáveis.
 */
class SketchBuilder {
  constructor(tol = 1e-4) { this.tol = tol; this.points = { O: [0, 0] }; this.entities = []; this.grid = new Map(); this.n = 0; }
  pt(p) {
    const k = `${Math.round(p[0] / this.tol)},${Math.round(p[1] / this.tol)}`;
    let id = this.grid.get(k);
    if (!id) { id = `p${++this.n}`; this.points[id] = [+p[0].toFixed(9), +p[1].toFixed(9)]; this.grid.set(k, id); }
    return id;
  }
  line(a, b) { if (Math.hypot(b[0] - a[0], b[1] - a[1]) > this.tol) { const ia = this.pt(a), ib = this.pt(b); if (ia !== ib) this.entities.push({ id: `l${this.entities.length + 1}`, type: 'line', a: ia, b: ib }); } }
  poly(pts, closed) { for (let i = 0; i + 1 < pts.length; i++) this.line(pts[i], pts[i + 1]); if (closed && pts.length > 2) this.line(pts.at(-1), pts[0]); }
  circle(c, r) { if (r > this.tol) this.entities.push({ id: `c${this.entities.length + 1}`, type: 'circle', c: this.pt(c), r }); }
  /** Arco anti-horário de a0 até a1 (graus). */
  arc(c, r, a0, a1) {
    if (r <= this.tol) return;
    let s = a0, e = a1;
    while (e <= s) e += 360;
    if (e - s >= 360 - 1e-9) return this.circle(c, r);
    const P = (a) => [c[0] + r * Math.cos((a * Math.PI) / 180), c[1] + r * Math.sin((a * Math.PI) / 180)];
    this.entities.push({ id: `a${this.entities.length + 1}`, type: 'arc', c: this.pt(c), a: this.pt(P(s)), b: this.pt(P(e)) });
  }
  /** Arco por bulge (DXF LWPOLYLINE): bulge = tan(ângulo/4), positivo = anti-horário. */
  bulge(a, b, g) {
    if (Math.abs(g) < 1e-9) return this.line(a, b);
    const th = 4 * Math.atan(g), d = Math.hypot(b[0] - a[0], b[1] - a[1]), r = d / (2 * Math.sin(Math.abs(th) / 2));
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], h = Math.sqrt(Math.max(0, r * r - (d * d) / 4));
    const u = [(b[0] - a[0]) / d, (b[1] - a[1]) / d], nrm = [-u[1], u[0]];
    const sgn = (g > 0 ? 1 : -1) * (Math.abs(th) > Math.PI ? -1 : 1);
    const c = [m[0] + nrm[0] * h * sgn, m[1] + nrm[1] * h * sgn];
    const ang = (p) => (Math.atan2(p[1] - c[1], p[0] - c[0]) * 180) / Math.PI;
    if (g > 0) this.arc(c, r, ang(a), ang(b)); else this.arc(c, r, ang(b), ang(a));
  }
  result() {
    if (!this.entities.length) throw new Error('O desenho não tem linhas, arcos ou círculos reconhecíveis');
    return { points: this.points, entities: this.entities, constraints: [{ type: 'fix', p: 'O', x: 0, y: 0 }] };
  }
}

const DXF_UNITS = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 8: 0.0254, 9: 0.0254, 10: 914.4 };

/** DXF (R12 a 2018, ASCII): LINE, CIRCLE, ARC, LWPOLYLINE, POLYLINE, ELLIPSE, SPLINE, POINT, INSERT de blocos. */
export function dxfToSketch(text, { scale } = {}) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([+lines[i].trim(), lines[i + 1].trim()]);
  let units = 1;
  for (let i = 0; i < pairs.length - 1; i++) if (pairs[i][0] === 9 && pairs[i][1] === '$INSUNITS') { units = DXF_UNITS[+pairs[i + 1][1]] || 1; break; }
  const k = scale ?? units;
  // separa entidades em blocos e na seção ENTITIES
  const blocks = new Map(), top = [];
  let section = null, block = null, cur = null;
  const flush = () => { if (cur) (block ? block.ents : section === 'ENTITIES' ? top : []).push(cur); cur = null; };
  for (let i = 0; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === 0) {
      flush();
      if (v === 'SECTION') { section = pairs[i + 1]?.[1]; continue; }
      if (v === 'ENDSEC') { section = null; continue; }
      if (section === 'BLOCKS' && v === 'BLOCK') { block = { name: null, base: [0, 0], ents: [] }; cur = null; let j = i + 1; while (j < pairs.length && pairs[j][0] !== 0) { if (pairs[j][0] === 2) block.name = pairs[j][1]; if (pairs[j][0] === 10) block.base[0] = +pairs[j][1]; if (pairs[j][0] === 20) block.base[1] = +pairs[j][1]; j++; } i = j - 1; continue; }
      if (v === 'ENDBLK') { if (block?.name) blocks.set(block.name, block); block = null; continue; }
      if (section === 'ENTITIES' || block) cur = { type: v, g: [] };
    } else if (cur) cur.g.push([c, v]);
  }
  flush();
  const sb = new SketchBuilder(1e-4 * Math.max(1, k));
  const one = (e, c) => { const r = e.g.find((x) => x[0] === c); return r ? +r[1] : undefined; };
  const all = (e, c) => e.g.filter((x) => x[0] === c).map((x) => +x[1]);
  // POLYLINE/VERTEX vêm em sequência
  const emit = (list, M) => {
    const T = (x, y) => [(M[0] * x + M[2] * y + M[4]) * k, (M[1] * x + M[3] * y + M[5]) * k];
    const sc = Math.hypot(M[0], M[1]);
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      switch (e.type) {
        case 'LINE': sb.line(T(one(e, 10), one(e, 20)), T(one(e, 11), one(e, 21))); break;
        case 'CIRCLE': sb.circle(T(one(e, 10), one(e, 20)), one(e, 40) * sc * k); break;
        case 'ARC': { const rot = (Math.atan2(M[1], M[0]) * 180) / Math.PI; sb.arc(T(one(e, 10), one(e, 20)), one(e, 40) * sc * k, one(e, 50) + rot, one(e, 51) + rot); break; }
        case 'LWPOLYLINE': {
          const xs = all(e, 10), ys = all(e, 20), closed = (one(e, 70) || 0) & 1;
          const bul = []; let vi = -1;
          for (const [c, v] of e.g) { if (c === 10) { vi++; bul[vi] = 0; } if (c === 42) bul[vi] = +v; }
          const P = xs.map((x, j) => T(x, ys[j]));
          for (let j = 0; j + 1 < P.length; j++) sb.bulge(P[j], P[j + 1], bul[j] || 0);
          if (closed && P.length > 2) sb.bulge(P.at(-1), P[0], bul[P.length - 1] || 0);
          break;
        }
        case 'POLYLINE': {
          const closed = (one(e, 70) || 0) & 1, P = [], B = [];
          while (list[i + 1]?.type === 'VERTEX') { i++; P.push(T(one(list[i], 10), one(list[i], 20))); B.push(one(list[i], 42) || 0); }
          for (let j = 0; j + 1 < P.length; j++) sb.bulge(P[j], P[j + 1], B[j]);
          if (closed && P.length > 2) sb.bulge(P.at(-1), P[0], B.at(-1));
          break;
        }
        case 'ELLIPSE': {
          const c = [one(e, 10), one(e, 20)], mj = [one(e, 11), one(e, 21)], ratio = one(e, 40), t0 = one(e, 41) ?? 0, t1 = one(e, 42) ?? 2 * Math.PI;
          const mn = [-mj[1] * ratio, mj[0] * ratio];
          let e1 = t1; while (e1 <= t0) e1 += 2 * Math.PI;
          const n = Math.max(16, Math.ceil(((e1 - t0) / (2 * Math.PI)) * 72));
          const pts = Array.from({ length: n + 1 }, (_, j) => { const t = t0 + ((e1 - t0) * j) / n; return T(c[0] + mj[0] * Math.cos(t) + mn[0] * Math.sin(t), c[1] + mj[1] * Math.cos(t) + mn[1] * Math.sin(t)); });
          sb.poly(pts, false);
          break;
        }
        case 'SPLINE': {
          // aproximação pelos pontos de ajuste ou de controle (B-spline uniforme)
          const fx = all(e, 11), fy = all(e, 21);
          const P = (fx.length >= 2 ? fx.map((x, j) => [x, fy[j]]) : all(e, 10).map((x, j) => [x, all(e, 20)[j]])).map(([x, y]) => T(x, y));
          sb.poly(fx.length >= 2 ? P : bspline(P, one(e, 71) || 3, 12), ((one(e, 70) || 0) & 1) === 1);
          break;
        }
        case 'INSERT': {
          const b = blocks.get(e.g.find((x) => x[0] === 2)?.[1]);
          if (!b) break;
          const ip = [one(e, 10) || 0, one(e, 20) || 0], sx = one(e, 41) ?? 1, sy = one(e, 42) ?? 1, rot = ((one(e, 50) || 0) * Math.PI) / 180;
          const cs = Math.cos(rot), sn = Math.sin(rot);
          // M' = M · Trans(ip) · Rot · Scale · Trans(-base)
          const L = [cs * sx, sn * sx, -sn * sy, cs * sy, 0, 0];
          L[4] = ip[0] - (L[0] * b.base[0] + L[2] * b.base[1]); L[5] = ip[1] - (L[1] * b.base[0] + L[3] * b.base[1]);
          const N = [M[0] * L[0] + M[2] * L[1], M[1] * L[0] + M[3] * L[1], M[0] * L[2] + M[2] * L[3], M[1] * L[2] + M[3] * L[3], M[0] * L[4] + M[2] * L[5] + M[4], M[1] * L[4] + M[3] * L[5] + M[5]];
          emit(b.ents, N);
          break;
        }
        default: break; // TEXT, HATCH, DIMENSION… ficam de fora
      }
    }
  };
  emit(top, [1, 0, 0, 1, 0, 0]);
  return sb.result();
}

function bspline(P, deg, per) {
  if (P.length <= deg) return P;
  const n = P.length - 1, m = n + deg + 1;
  const U = Array.from({ length: m + 1 }, (_, i) => (i <= deg ? 0 : i >= m - deg ? 1 : (i - deg) / (m - 2 * deg)));
  const N = (i, p, u) => {
    if (p === 0) return (U[i] <= u && u < U[i + 1]) || (u === 1 && U[i + 1] === 1 && U[i] < 1) ? 1 : 0;
    const a = U[i + p] - U[i] ? ((u - U[i]) / (U[i + p] - U[i])) * N(i, p - 1, u) : 0;
    const b = U[i + p + 1] - U[i + 1] ? ((U[i + p + 1] - u) / (U[i + p + 1] - U[i + 1])) * N(i + 1, p - 1, u) : 0;
    return a + b;
  };
  const out = [], steps = per * P.length;
  for (let s = 0; s <= steps; s++) {
    const u = s / steps; let x = 0, y = 0;
    for (let i = 0; i <= n; i++) { const w = N(i, deg, u); x += w * P[i][0]; y += w * P[i][1]; }
    out.push([x, y]);
  }
  return out;
}

/** SVG: path (M L H V C S Q T A Z), rect, circle, ellipse, line, polyline, polygon. Y é invertido. */
export function svgToSketch(text) {
  const attr = (s, n) => { const m = s.match(new RegExp(`\\s${n}\\s*=\\s*["']([^"']*)["']`)); return m ? m[1] : null; };
  const svgTag = (text.match(/<svg\b[^>]*>/) || [''])[0];
  // escala: width="100mm" com viewBox → mm por unidade; sem unidade, 1 unidade = 1 px = 0,2646 mm (96 dpi)
  const vb = (attr(svgTag, 'viewBox') || '').split(/[\s,]+/).map(Number);
  const wAttr = attr(svgTag, 'width') || '';
  const unitMM = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, '': 25.4 / 96 };
  const wm = wAttr.match(/^([\d.]+)\s*(mm|cm|in|pt|pc|px)?$/);
  let k = 25.4 / 96;
  if (wm) { const wmm = +wm[1] * unitMM[wm[2] || '']; k = vb.length === 4 && vb[2] > 0 ? wmm / vb[2] : unitMM[wm[2] || '']; }
  const sb = new SketchBuilder(1e-4);
  const toMM = (x, y, M) => [(M[0] * x + M[2] * y + M[4]) * k, -(M[1] * x + M[3] * y + M[5]) * k];
  const parseTf = (s) => {
    let M = [1, 0, 0, 1, 0, 0];
    if (!s) return M;
    const mul = (A, B) => [A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1], A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3], A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5]];
    for (const m of s.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
      const a = m[2].split(/[\s,]+/).filter(Boolean).map(Number);
      const r = ((a[0] || 0) * Math.PI) / 180;
      const T = { matrix: a, translate: [1, 0, 0, 1, a[0] || 0, a[1] || 0], scale: [a[0], 0, 0, a[1] ?? a[0], 0, 0], rotate: [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0], skewX: [1, 0, Math.tan(r), 1, 0, 0], skewY: [1, Math.tan(r), 0, 1, 0, 0] }[m[1]];
      if (T) {
        if (m[1] === 'rotate' && a.length === 3) M = mul(mul(mul(M, [1, 0, 0, 1, a[1], a[2]]), T), [1, 0, 0, 1, -a[1], -a[2]]);
        else M = mul(M, T);
      }
    }
    return M;
  };
  // percorre as tags mantendo a pilha de transformações dos <g>
  const stack = [[1, 0, 0, 1, 0, 0]];
  const mulS = (A, B) => [A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1], A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3], A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5]];
  const body = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<(defs|clipPath|mask|symbol|style|title|desc|metadata)\b[\s\S]*?<\/\1>/g, '');
  for (const m of body.matchAll(/<(\/?)(\w+)\b([^>]*?)(\/?)>/g)) {
    const [, close, tag, a, self] = m;
    if (tag === 'g' || tag === 'svg' || tag === 'a') {
      if (close) { if (stack.length > 1) stack.pop(); } else if (!self) stack.push(mulS(stack.at(-1), parseTf(attr(a, 'transform'))));
      continue;
    }
    if (close) continue;
    const M = mulS(stack.at(-1), parseTf(attr(a, 'transform')));
    const sc = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2])) * k;
    const N = (n) => +(attr(a, n) || 0);
    const P = (x, y) => toMM(x, y, M);
    const rotOnly = Math.abs(M[0] - M[3]) < 1e-9 && Math.abs(M[1] + M[2]) < 1e-9;
    switch (tag) {
      case 'line': sb.line(P(N('x1'), N('y1')), P(N('x2'), N('y2'))); break;
      case 'rect': {
        const x = N('x'), y = N('y'), w = N('width'), hh = N('height');
        sb.poly([P(x, y), P(x + w, y), P(x + w, y + hh), P(x, y + hh)], true);
        break;
      }
      case 'circle': if (rotOnly) sb.circle(P(N('cx'), N('cy')), N('r') * sc); else sb.poly(ellipsePts(N('cx'), N('cy'), N('r'), N('r')).map(([x, y]) => P(x, y)), true); break;
      case 'ellipse': sb.poly(ellipsePts(N('cx'), N('cy'), N('rx'), N('ry')).map(([x, y]) => P(x, y)), true); break;
      case 'polyline': case 'polygon': {
        const v = (attr(a, 'points') || '').trim().split(/[\s,]+/).map(Number);
        const pts = []; for (let i = 0; i + 1 < v.length; i += 2) pts.push(P(v[i], v[i + 1]));
        sb.poly(pts, tag === 'polygon');
        break;
      }
      case 'path': for (const sub of pathPolylines(attr(a, 'd') || '')) sb.poly(sub.pts.map(([x, y]) => P(x, y)), sub.closed); break;
      default: break;
    }
  }
  return sb.result();
}

function ellipsePts(cx, cy, rx, ry, n = 72) { return Array.from({ length: n }, (_, i) => [cx + rx * Math.cos((2 * Math.PI * i) / n), cy + ry * Math.sin((2 * Math.PI * i) / n)]); }

/** Converte o atributo d de um path em polilinhas (curvas aproximadas com precisão fina). */
export function pathPolylines(d) {
  const tok = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) || [];
  const out = [];
  let i = 0, cmd = null, cur = [0, 0], start = [0, 0], pts = null, lastCtrl = null, lastCmd = null;
  const num = () => +tok[i++];
  const begin = (p) => { if (pts && pts.length > 1) out.push({ pts, closed: false }); pts = [p]; };
  const push = (p) => { if (!pts) pts = [cur]; pts.push(p); cur = p; };
  const cubic = (p0, p1, p2, p3) => { const n = 16; for (let k = 1; k <= n; k++) { const t = k / n, u = 1 - t; push([u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]); } };
  const quad = (p0, p1, p2) => { const n = 12; for (let k = 1; k <= n; k++) { const t = k / n, u = 1 - t; push([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]]); } };
  while (i < tok.length) {
    if (/[a-zA-Z]/.test(tok[i])) cmd = tok[i++];
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase();
    const pt = () => { const x = num(), y = num(); return rel ? [cur[0] + x, cur[1] + y] : [x, y]; };
    switch (C) {
      case 'M': { const p = pt(); begin(p); cur = p; start = p; cmd = rel ? 'l' : 'L'; lastCtrl = null; break; }
      case 'L': push(pt()); lastCtrl = null; break;
      case 'H': { const x = num(); push([rel ? cur[0] + x : x, cur[1]]); lastCtrl = null; break; }
      case 'V': { const y = num(); push([cur[0], rel ? cur[1] + y : y]); lastCtrl = null; break; }
      case 'C': { const p1 = pt(), p2 = pt(), p3 = pt(); cubic(cur, p1, p2, p3); lastCtrl = p2; break; }
      case 'S': { const p1 = lastCtrl && /[CS]/i.test(lastCmd) ? [2 * cur[0] - lastCtrl[0], 2 * cur[1] - lastCtrl[1]] : cur; const p2 = pt(), p3 = pt(); cubic(cur, p1, p2, p3); lastCtrl = p2; break; }
      case 'Q': { const p1 = pt(), p2 = pt(); quad(cur, p1, p2); lastCtrl = p1; break; }
      case 'T': { const p1 = lastCtrl && /[QT]/i.test(lastCmd) ? [2 * cur[0] - lastCtrl[0], 2 * cur[1] - lastCtrl[1]] : cur; const p2 = pt(); quad(cur, p1, p2); lastCtrl = p1; break; }
      case 'A': {
        const rx0 = Math.abs(num()), ry0 = Math.abs(num()), phi = (num() * Math.PI) / 180, large = num(), sweep = num(), p = pt();
        arcPts(cur, p, rx0, ry0, phi, large, sweep).forEach(push);
        lastCtrl = null; break;
      }
      case 'Z': if (pts && pts.length > 1) { out.push({ pts, closed: true }); } pts = null; cur = start; lastCtrl = null; break;
      default: i++; break;
    }
    lastCmd = C;
  }
  if (pts && pts.length > 1) out.push({ pts, closed: false });
  return out;
}

function arcPts(p0, p1, rx, ry, phi, large, sweep) {
  if (!rx || !ry) return [p1];
  const cs = Math.cos(phi), sn = Math.sin(phi);
  const dx = (p0[0] - p1[0]) / 2, dy = (p0[1] - p1[1]) / 2;
  const x1 = cs * dx + sn * dy, y1 = -sn * dx + cs * dy;
  const L = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (L > 1) { rx *= Math.sqrt(L); ry *= Math.sqrt(L); }
  const s = (large !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1) / (rx * rx * y1 * y1 + ry * ry * x1 * x1)));
  const cx1 = (s * rx * y1) / ry, cy1 = (-s * ry * x1) / rx;
  const cx = cs * cx1 - sn * cy1 + (p0[0] + p1[0]) / 2, cy = sn * cx1 + cs * cy1 + (p0[1] + p1[1]) / 2;
  const ang = (u, v) => Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
  const t1 = ang([1, 0], [(x1 - cx1) / rx, (y1 - cy1) / ry]);
  let dt = ang([(x1 - cx1) / rx, (y1 - cy1) / ry], [(-x1 - cx1) / rx, (-y1 - cy1) / ry]);
  if (!sweep && dt > 0) dt -= 2 * Math.PI; else if (sweep && dt < 0) dt += 2 * Math.PI;
  const n = Math.max(4, Math.ceil((Math.abs(dt) / (2 * Math.PI)) * 72));
  const out = [];
  for (let k = 1; k <= n; k++) { const t = t1 + (dt * k) / n; out.push([cx + rx * Math.cos(t) * cs - ry * Math.sin(t) * sn, cy + rx * Math.cos(t) * sn + ry * Math.sin(t) * cs]); }
  out[out.length - 1] = p1;
  return out;
}

// ----------------------------------------------------------------- FreeCAD (.FCStd)
/**
 * Lê as formas B-rep gravadas dentro do projeto do FreeCAD: só os objetos visíveis que
 * têm sólidos (o resultado final da árvore, não as etapas intermediárias).
 */
export function readFCStd(buf) {
  const z = unzip(buf);
  const doc = z.get('Document.xml')?.toString('utf8');
  if (!doc) throw new Error('Projeto do FreeCAD sem Document.xml');
  const gui = z.get('GuiDocument.xml')?.toString('utf8') || '';
  const visible = new Map();
  for (const m of gui.matchAll(/<ViewProvider\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/ViewProvider>/g)) {
    const v = m[2].match(/<Property name="Visibility"[^>]*>\s*<Bool value="(\w+)"/);
    if (v) visible.set(m[1], v[1] === 'true');
  }
  const labels = new Map();
  const out = [];
  const dataStart = doc.indexOf('<ObjectData');
  const data = dataStart >= 0 ? doc.slice(dataStart) : doc;
  for (const m of data.matchAll(/<Object\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/Object>/g)) {
    const name = m[1], body = m[2];
    const label = (body.match(/<Property name="Label"[^>]*>\s*<String value="([^"]*)"/) || [])[1] || name;
    labels.set(name, label);
    const file = (body.match(/<Property name="Shape"[^>]*>\s*<Part\b[^>]*file="([^"]+)"/) || [])[1];
    if (!file || visible.get(name) === false) continue;
    const content = z.get(file);
    if (!content || !content.length) continue;
    if (!/\.brp$/i.test(file)) { out.push({ name, label, binary: true }); continue; }
    const txt = content.toString('latin1');
    if (!/^So\b/m.test(txt)) continue; // sem sólidos (esboços, eixos…): no BREP cada sólido é uma linha "So"
    out.push({ name, label, brep: txt });
  }
  return out;
}

// ----------------------------------------------------------------- FreeCAD instalado (conversão)
let freecadExe;
/** Procura o FreeCADCmd instalado (FreeCAD 0.19 a 1.x). */
export function findFreeCAD() {
  if (freecadExe !== undefined) return freecadExe;
  const cands = [];
  for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], path.join(os.homedir(), 'AppData', 'Local', 'Programs')].filter(Boolean)) {
    try { for (const d of fs.readdirSync(base)) if (/^FreeCAD/i.test(d)) cands.push(path.join(base, d, 'bin', 'FreeCADCmd.exe'), path.join(base, d, 'bin', 'freecadcmd.exe')); } catch { /* pasta inexistente */ }
  }
  cands.push('/usr/bin/freecadcmd', '/usr/bin/FreeCADCmd', '/Applications/FreeCAD.app/Contents/Resources/bin/freecadcmd');
  freecadExe = cands.find((c) => { try { return fs.statSync(c).isFile(); } catch { return false; } }) || null;
  return freecadExe;
}

/**
 * Converte qualquer arquivo que o FreeCAD abre (IGES, STEP, FCStd, BREP…) em B-rep nativo,
 * guardado em cache ao lado da pasta de projetos para que o documento regenere sem o FreeCAD.
 */
export function convertWithFreeCAD(file, cacheDir) {
  const st = fs.statSync(file);
  const key = crypto.createHash('sha1').update(`${path.resolve(file)}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16);
  fs.mkdirSync(cacheDir, { recursive: true });
  const out = path.join(cacheDir, `${path.basename(file).replace(/[^\w.-]+/g, '_')}-${key}.brep`);
  if (fs.existsSync(out)) return out;
  const exe = findFreeCAD();
  if (!exe) throw new Error(`O formato ${path.extname(file)} precisa do FreeCAD instalado para ser convertido (não encontrado). Instale o FreeCAD ou exporte o arquivo como STEP.`);
  const script = path.join(os.tmpdir(), `tesseract-fc-${process.pid}-${Date.now()}.py`);
  const fwd = (p) => p.replace(/\\/g, '/');
  fs.writeFileSync(script, [
    'import FreeCAD, Part',
    `src = r"${fwd(file)}"`,
    `dst = r"${fwd(out)}"`,
    'shapes = []',
    'if src.lower().endswith(".fcstd"):',
    '    doc = FreeCAD.openDocument(src)',
    '    for o in doc.Objects:',
    '        if hasattr(o, "Shape") and o.Shape.Solids and getattr(o, "Visibility", True) and not o.InList:',
    '            shapes.append(o.Shape)',
    'else:',
    '    s = Part.Shape()',
    '    s.read(src)',
    '    if not s.Solids and s.Faces:',
    '        # IGES costuma trazer só superfícies: costura numa casca e fecha o sólido',
    '        try:',
    '            sh = Part.Shell(s.Faces)',
    '            sh.sewShape()',
    '            sol = Part.Solid(sh)',
    '            if sol.isValid() and abs(sol.Volume) > 1e-9:',
    '                s = sol',
    '        except Exception:',
    '            pass',
    '    shapes.append(s)',
    'if not shapes:',
    '    raise SystemExit("nenhum solido encontrado")',
    'c = Part.makeCompound(shapes) if len(shapes) > 1 else shapes[0]',
    'c.exportBrep(dst)',
  ].join('\n'));
  try {
    execFileSync(exe, [script], { timeout: 180000, stdio: 'pipe', windowsHide: true });
  } catch (e) {
    throw new Error(`O FreeCAD não conseguiu converter ${path.basename(file)}: ${String(e.stderr || e.message).trim().split('\n').slice(-2).join(' ')}`);
  } finally { fs.rmSync(script, { force: true }); }
  if (!fs.existsSync(out)) throw new Error(`O FreeCAD não gerou a conversão de ${path.basename(file)}`);
  return out;
}

/** Tipos de arquivo que o Tesseract CAD abre/importa, por categoria (para os diálogos). */
export const IMPORT_FORMATS = {
  projeto: ['tcad', 'projetista'],
  exato: ['step', 'stp', 'brep', 'brp', 'fcstd', 'iges', 'igs'],
  desenho2d: ['dxf', 'svg'],
  codigo: ['scad'],
  malha: ['stl', 'obj', '3mf', 'ply', 'off', 'glb'],
};
