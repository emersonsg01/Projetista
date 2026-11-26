// Análise estática linear-elástica por elementos finitos sobre uma malha de voxels.
// O sólido B-rep é tesselado, os voxels dentro dele viram hexaedros de 8 nós com modos
// incompatíveis (flexão sem travamento por cisalhamento) e o sistema K·u = f é resolvido
// por gradiente conjugado pré-condicionado sem montar a matriz: todos os elementos são
// cubos iguais, então uma única matriz de rigidez 24×24 serve para a peça inteira.
// Unidades: mm, N, MPa (N/mm²).

// ----------------------------------------------------------------- elemento hexaédrico
const GP = [-1 / Math.sqrt(3), 1 / Math.sqrt(3)];
const NODE = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]];

function Dmat(E, nu) {
  const c = E / ((1 + nu) * (1 - 2 * nu)), a = c * (1 - nu), b = c * nu, g = E / (2 * (1 + nu));
  return [[a, b, b, 0, 0, 0], [b, a, b, 0, 0, 0], [b, b, a, 0, 0, 0], [0, 0, 0, g, 0, 0], [0, 0, 0, 0, g, 0], [0, 0, 0, 0, 0, g]];
}
/** Matriz B (6×n) de um cubo de lado h a partir das derivadas naturais (∂/∂x = 2/h ∂/∂ξ). */
function Bfrom(dN, h) {
  const n = dN.length, B = Array.from({ length: 6 }, () => new Float64Array(3 * n));
  for (let i = 0; i < n; i++) {
    const [dx, dy, dz] = dN[i].map((v) => (v * 2) / h);
    B[0][3 * i] = dx; B[1][3 * i + 1] = dy; B[2][3 * i + 2] = dz;
    B[3][3 * i] = dy; B[3][3 * i + 1] = dx;
    B[4][3 * i + 1] = dz; B[4][3 * i + 2] = dy;
    B[5][3 * i] = dz; B[5][3 * i + 2] = dx;
  }
  return B;
}
const dNstd = (x, y, z) => NODE.map(([a, b, c]) => [a * (1 + b * y) * (1 + c * z) / 8, b * (1 + a * x) * (1 + c * z) / 8, c * (1 + a * x) * (1 + b * y) / 8]);
const dNinc = (x, y, z) => [[-2 * x, 0, 0], [0, -2 * y, 0], [0, 0, -2 * z]]; // modos (1−ξ²), (1−η²), (1−ζ²)

function solveDense(A, B) { // A·X = B (A n×n, B n×m), Gauss com pivotamento
  const n = A.length, m = B[0].length, M = A.map((r, i) => [...r, ...B[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; if (f) for (let k = c; k < n + m; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r.slice(n).map((v) => v / M[i][i]));
}

/**
 * Rigidez condensada do cubo (24×24) e o operador que recupera os modos internos
 * (α = −Kaa⁻¹·Kau·u), necessário para a tensão no centro do elemento.
 */
export function hexElement(E, nu, h) {
  const D = Dmat(E, nu), detJ = (h / 2) ** 3;
  const Kuu = Array.from({ length: 24 }, () => new Float64Array(24));
  const Kua = Array.from({ length: 24 }, () => new Float64Array(9));
  const Kaa = Array.from({ length: 9 }, () => new Float64Array(9));
  const add = (K, Ba, Bb) => {
    const DB = Bb.length && Array.from({ length: 6 }, (_, r) => { const row = new Float64Array(Bb[0].length); for (let c = 0; c < Bb[0].length; c++) { let s = 0; for (let k = 0; k < 6; k++) s += D[r][k] * Bb[k][c]; row[c] = s; } return row; });
    for (let i = 0; i < Ba[0].length; i++) for (let j = 0; j < Bb[0].length; j++) { let s = 0; for (let k = 0; k < 6; k++) s += Ba[k][i] * DB[k][j]; K[i][j] += s * detJ; }
  };
  for (const x of GP) for (const y of GP) for (const z of GP) {
    const Bu = Bfrom(dNstd(x, y, z), h), Ba = Bfrom(dNinc(x, y, z), h);
    add(Kuu, Bu, Bu); add(Kua, Bu, Ba); add(Kaa, Ba, Ba);
  }
  const KaaInv_Kau = solveDense(Kaa.map((r) => [...r]), Array.from({ length: 9 }, (_, a) => Array.from({ length: 24 }, (_, i) => Kua[i][a])));
  const Ke = new Float64Array(576);
  for (let i = 0; i < 24; i++) for (let j = 0; j < 24; j++) { let s = 0; for (let a = 0; a < 9; a++) s += Kua[i][a] * KaaInv_Kau[a][j]; Ke[i * 24 + j] = Kuu[i][j] - s; }
  // tensão no centro: σ = D·(Bu·u + Ba·α), α = −Kaa⁻¹Kau·u  →  σ = S·u  (S 6×24)
  const Bu0 = Bfrom(dNstd(0, 0, 0), h), Ba0 = Bfrom(dNinc(0, 0, 0), h);
  const Bc = Array.from({ length: 6 }, (_, r) => Float64Array.from({ length: 24 }, (_, j) => { let s = Bu0[r][j]; for (let a = 0; a < 9; a++) s -= Ba0[r][a] * KaaInv_Kau[a][j]; return s; }));
  const S = new Float64Array(144);
  for (let r = 0; r < 6; r++) for (let j = 0; j < 24; j++) { let s = 0; for (let k = 0; k < 6; k++) s += D[r][k] * Bc[k][j]; S[r * 24 + j] = s; }
  return { Ke, S };
}

// ----------------------------------------------------------------- voxelização
/** Marca os voxels cujo centro está dentro da malha fechada (raios em +X, paridade de cruzamentos). */
function voxelize(pos, idx, origin, h, n) {
  const [nx, ny, nz] = n;
  const inside = new Uint8Array(nx * ny * nz);
  // triângulos agrupados por célula (j,k) da projeção YZ
  const bins = Array.from({ length: ny * nz }, () => []);
  const T = idx.length / 3;
  for (let t = 0; t < T; t++) {
    const a = idx[3 * t], b = idx[3 * t + 1], c = idx[3 * t + 2];
    const ys = [pos[3 * a + 1], pos[3 * b + 1], pos[3 * c + 1]], zs = [pos[3 * a + 2], pos[3 * b + 2], pos[3 * c + 2]];
    const j0 = Math.max(0, Math.floor((Math.min(...ys) - origin[1]) / h - 0.5)), j1 = Math.min(ny - 1, Math.ceil((Math.max(...ys) - origin[1]) / h - 0.5));
    const k0 = Math.max(0, Math.floor((Math.min(...zs) - origin[2]) / h - 0.5)), k1 = Math.min(nz - 1, Math.ceil((Math.max(...zs) - origin[2]) / h - 0.5));
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) bins[j + ny * k].push(t);
  }
  const eps = h * 1.37e-6; // desvio do raio para não passar exatamente por arestas/vértices
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) {
    const yc = origin[1] + (j + 0.5) * h + eps, zc = origin[2] + (k + 0.5) * h + eps * 0.71;
    const xs = [];
    for (const t of bins[j + ny * k]) {
      const a = idx[3 * t], b = idx[3 * t + 1], c = idx[3 * t + 2];
      const ay = pos[3 * a + 1], az = pos[3 * a + 2], by = pos[3 * b + 1], bz = pos[3 * b + 2], cy = pos[3 * c + 1], cz = pos[3 * c + 2];
      const d = (by - ay) * (cz - az) - (cy - ay) * (bz - az);
      if (Math.abs(d) < 1e-30) continue;
      const u = ((yc - ay) * (cz - az) - (cy - ay) * (zc - az)) / d, v = ((by - ay) * (zc - az) - (yc - ay) * (bz - az)) / d;
      if (u < 0 || v < 0 || u + v > 1) continue;
      xs.push(pos[3 * a] + u * (pos[3 * b] - pos[3 * a]) + v * (pos[3 * c] - pos[3 * a]));
    }
    if (xs.length < 2) continue;
    xs.sort((p, q) => p - q);
    for (let s = 0; s + 1 < xs.length; s += 2) {
      const i0 = Math.max(0, Math.ceil((xs[s] - origin[0]) / h - 0.5)), i1 = Math.min(nx - 1, Math.floor((xs[s + 1] - origin[0]) / h - 0.5));
      for (let i = i0; i <= i1; i++) inside[i + nx * (j + ny * k)] = 1;
    }
  }
  return inside;
}

function ptTri(p, a, b, c) { // distância ponto-triângulo (Ericson)
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  const D = (q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  if (d1 <= 0 && d2 <= 0) return D(a);
  const bp = [p[0] - b[0], p[1] - b[1], p[2] - b[2]], d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return D(b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return D([a[0] + v * ab[0], a[1] + v * ab[1], a[2] + v * ab[2]]); }
  const cp = [p[0] - c[0], p[1] - c[1], p[2] - c[2]], d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return D(c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return D([a[0] + w * ac[0], a[1] + w * ac[1], a[2] + w * ac[2]]); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6)); return D([b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])]); }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return D([a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w]);
}

// ----------------------------------------------------------------- análise
/**
 * input: { positions, indices, faceIds (por triângulo), material: { E, nu, density, yield },
 *          fixed: [faceIndex], loads: [{ faces: [i], force?: [Fx,Fy,Fz], pressure? }],
 *          gravity: bool, elements: alvo de elementos, volume: volume exato (mm³) }
 */
export function solveFEA(input, progress = () => {}) {
  const { positions: pos, indices: idx, faceIds, material, fixed = [], loads = [], gravity = false } = input;
  const warnings = [];
  const E = material.E, nu = material.nu;
  // grade
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], pos[i + k]); mx[k] = Math.max(mx[k], pos[i + k]); }
  const V = input.volume;
  let h = Math.cbrt(V / (input.elements || 25000));
  const span = mx.map((v, k) => v - mn[k]);
  const thin = Math.min(...span);
  if (thin / h < 4) h = thin / 4; // ao menos 4 elementos na menor dimensão
  const n = span.map((s) => Math.max(1, Math.ceil(s / h - 1e-9)));
  const cells = n[0] * n[1] * n[2];
  if (cells > 6e6) throw new Error('Malha grande demais para esta peça — escolha uma qualidade menor');
  const origin = mn.map((v, k) => v - (n[k] * h - span[k]) / 2);
  progress('voxelização');
  // fração de material em cada voxel por subamostragem (3×3×3): o voxel de borda entra com a
  // rigidez proporcional ao material que realmente contém, então a peça não engorda nem afina
  const sub = cells * 27 <= 8e7 ? 3 : cells * 8 <= 8e7 ? 2 : 1;
  const fine = voxelize(pos, idx, origin, h / sub, n.map((v) => v * sub));
  const [nx, ny, nz] = n;
  const frac = new Float32Array(cells);
  {
    const fx = nx * sub, fy = ny * sub, s3 = sub ** 3;
    for (let k = 0; k < nz * sub; k++) for (let j = 0; j < fy; j++) {
      const row = fx * (j + fy * k), cbase = nx * (Math.floor(j / sub) + ny * Math.floor(k / sub));
      for (let i = 0; i < fx; i++) if (fine[row + i]) frac[cbase + Math.floor(i / sub)] += 1 / s3;
    }
  }
  const NX = nx + 1, NY = ny + 1;
  const nodeId = (i, j, k) => i + NX * (j + NY * k);
  const elems = [], efrac = [];
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const fr = frac[i + nx * (j + ny * k)]; if (fr > 1e-6) { elems.push(i, j, k); efrac.push(Math.min(1, fr)); } }
  const ne = elems.length / 3;
  if (!ne) throw new Error('A peça é fina demais para a malha escolhida — aumente a qualidade');
  const ef = Float64Array.from(efrac);
  const voxVol = ef.reduce((a, b) => a + b, 0) * h ** 3;
  if (Math.abs(voxVol - V) / V > 0.08) warnings.push(`A malha representa ${((voxVol / V) * 100).toFixed(0)}% do volume real — paredes finas ou detalhes pequenos: use uma qualidade maior para resultados melhores`);
  // nós usados → graus de liberdade
  const totalNodes = NX * NY * (nz + 1);
  const dofOf = new Int32Array(totalNodes).fill(-1);
  const conn = new Int32Array(ne * 8);
  let nn = 0;
  for (let e = 0; e < ne; e++) {
    const i = elems[3 * e], j = elems[3 * e + 1], k = elems[3 * e + 2];
    const L = [nodeId(i, j, k), nodeId(i + 1, j, k), nodeId(i + 1, j + 1, k), nodeId(i, j + 1, k), nodeId(i, j, k + 1), nodeId(i + 1, j, k + 1), nodeId(i + 1, j + 1, k + 1), nodeId(i, j + 1, k + 1)];
    for (let a = 0; a < 8; a++) { if (dofOf[L[a]] < 0) dofOf[L[a]] = nn++; conn[8 * e + a] = dofOf[L[a]]; }
  }
  const ndof = nn * 3;
  const nodePos = (gid) => { const i = gid % NX, j = Math.floor(gid / NX) % NY, k = Math.floor(gid / (NX * NY)); return [origin[0] + i * h, origin[1] + j * h, origin[2] + k * h]; };
  // nós próximos de cada face selecionada
  const triOf = new Map();
  for (let t = 0; t < faceIds.length; t++) { const f = faceIds[t]; if (!triOf.has(f)) triOf.set(f, []); triOf.get(f).push(t); }
  const P = (v) => [pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]];
  const faceNodes = (faces) => {
    const out = new Set();
    for (const f of faces) {
      const tris = triOf.get(f) || [];
      if (!tris.length) continue;
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const t of tris) for (let c = 0; c < 3; c++) { const p = P(idx[3 * t + c]); for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); } }
      const r0 = lo.map((v, k) => Math.max(0, Math.floor((v - origin[k]) / h) - 1)), r1 = hi.map((v, k) => Math.min(n[k], Math.ceil((v - origin[k]) / h) + 1));
      for (let k = r0[2]; k <= r1[2]; k++) for (let j = r0[1]; j <= r1[1]; j++) for (let i = r0[0]; i <= r1[0]; i++) {
        const g = nodeId(i, j, k);
        if (dofOf[g] < 0) continue;
        const p = nodePos(g);
        let d = Infinity;
        for (const t of tris) { d = Math.min(d, ptTri(p, P(idx[3 * t]), P(idx[3 * t + 1]), P(idx[3 * t + 2]))); if (d <= 0.55 * h) break; }
        if (d <= 0.55 * h) out.add(dofOf[g]);
      }
    }
    return [...out];
  };
  progress('condições de contorno');
  const fixedNodes = faceNodes(fixed);
  if (!fixedNodes.length) throw new Error('As faces fixas não tocam a malha — escolha outras faces');
  const fixedMask = new Uint8Array(ndof);
  for (const a of fixedNodes) fixedMask[3 * a] = fixedMask[3 * a + 1] = fixedMask[3 * a + 2] = 1;
  const f = new Float64Array(ndof);
  const applied = [0, 0, 0];
  for (const ld of loads) {
    const nodes = faceNodes(ld.faces || []);
    if (!nodes.length) { warnings.push('Uma das faces de carga não toca a malha e foi ignorada'); continue; }
    let F = ld.force ? [...ld.force] : [0, 0, 0];
    if (ld.pressure) {
      F = [0, 0, 0];
      for (const fc of ld.faces) for (const t of triOf.get(fc) || []) {
        const a = P(idx[3 * t]), b = P(idx[3 * t + 1]), c = P(idx[3 * t + 2]);
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const nA = [(u[1] * v[2] - u[2] * v[1]) / 2, (u[2] * v[0] - u[0] * v[2]) / 2, (u[0] * v[1] - u[1] * v[0]) / 2]; // normal externa × área
        for (let k = 0; k < 3; k++) F[k] -= ld.pressure * nA[k];
      }
    }
    for (const a of nodes) for (let k = 0; k < 3; k++) f[3 * a + k] += F[k] / nodes.length;
    for (let k = 0; k < 3; k++) applied[k] += F[k];
  }
  if (gravity) {
    const w = (material.density || 1) * 9.80665e-6 * h ** 3 / 8; // N por nó de cada elemento
    for (let e = 0; e < ne; e++) for (let a = 0; a < 8; a++) f[3 * conn[8 * e + a] + 2] -= w * ef[e];
    applied[2] -= (material.density || 1) * 9.80665e-6 * voxVol;
  }
  for (let i = 0; i < ndof; i++) if (fixedMask[i]) f[i] = 0;

  // rigidez do elemento (igual para todos) e diagonal para o pré-condicionador
  const { Ke, S } = hexElement(E, nu, h);
  const diag = new Float64Array(ndof);
  for (let e = 0; e < ne; e++) for (let a = 0; a < 8; a++) for (let c = 0; c < 3; c++) diag[3 * conn[8 * e + a] + c] += ef[e] * Ke[(3 * a + c) * 25];
  const Minv = new Float64Array(ndof);
  for (let i = 0; i < ndof; i++) Minv[i] = fixedMask[i] ? 0 : 1 / diag[i];
  const ue = new Float64Array(24), ye = new Float64Array(24), dofs = new Int32Array(24);
  const par = input.threads > 1 && ne > 4000 ? parallelMatvec(input.threads, conn, ef, Ke, ndof, fixedMask) : null;
  const matvec = par ? par.run : (x, y) => {
    y.fill(0);
    for (let e = 0; e < ne; e++) {
      const base = 8 * e;
      for (let a = 0; a < 8; a++) { const d = 3 * conn[base + a]; dofs[3 * a] = d; dofs[3 * a + 1] = d + 1; dofs[3 * a + 2] = d + 2; }
      for (let i = 0; i < 24; i++) ue[i] = x[dofs[i]];
      const w = ef[e];
      for (let i = 0; i < 24; i++) { let s = 0; const r = i * 24; for (let j = 0; j < 24; j++) s += Ke[r + j] * ue[j]; ye[i] = s * w; }
      for (let i = 0; i < 24; i++) y[dofs[i]] += ye[i];
    }
    for (let i = 0; i < ndof; i++) if (fixedMask[i]) y[i] = 0;
  };
  // gradiente conjugado pré-condicionado (Jacobi)
  progress('solução');
  const u = new Float64Array(ndof), r = Float64Array.from(f), z = new Float64Array(ndof), p = new Float64Array(ndof), q = new Float64Array(ndof);
  for (let i = 0; i < ndof; i++) z[i] = Minv[i] * r[i];
  p.set(z);
  let rz = 0, fn = 0;
  for (let i = 0; i < ndof; i++) { rz += r[i] * z[i]; fn += f[i] * f[i]; }
  fn = Math.sqrt(fn);
  if (fn === 0) throw new Error('Nenhuma carga aplicada');
  const tol = input.tolerance || 1e-7, maxIt = input.maxIterations || 20000;
  let it = 0, rn = fn;
  for (; it < maxIt; it++) {
    matvec(p, q);
    let pq = 0; for (let i = 0; i < ndof; i++) pq += p[i] * q[i];
    const alpha = rz / pq;
    rn = 0;
    for (let i = 0; i < ndof; i++) { u[i] += alpha * p[i]; r[i] -= alpha * q[i]; rn += r[i] * r[i]; }
    rn = Math.sqrt(rn);
    if (rn / fn < tol) break;
    let rz2 = 0; for (let i = 0; i < ndof; i++) { z[i] = Minv[i] * r[i]; rz2 += r[i] * z[i]; }
    const beta = rz2 / rz; rz = rz2;
    for (let i = 0; i < ndof; i++) p[i] = z[i] + beta * p[i];
    if (it % 50 === 0) progress('solução', it, rn / fn);
  }
  par?.close();
  if (rn / fn >= tol) warnings.push(`A solução não convergiu totalmente (resíduo ${(rn / fn).toExponential(1)}) — verifique se a peça está bem apoiada`);
  // reações nos apoios = forças internas nos graus de liberdade fixos
  const reaction = [0, 0, 0];
  {
    const y = new Float64Array(ndof), mask = fixedMask;
    // K·u sem zerar os fixos
    for (let e = 0; e < ne; e++) {
      for (let a = 0; a < 8; a++) { const d = 3 * conn[8 * e + a]; dofs[3 * a] = d; dofs[3 * a + 1] = d + 1; dofs[3 * a + 2] = d + 2; }
      for (let i = 0; i < 24; i++) ue[i] = u[dofs[i]];
      for (let i = 0; i < 24; i++) { if (!mask[dofs[i]]) continue; let s = 0; for (let j = 0; j < 24; j++) s += Ke[i * 24 + j] * ue[j]; y[dofs[i]] += s * ef[e]; }
    }
    for (let i = 0; i < ndof; i++) if (mask[i]) reaction[i % 3] += y[i];
  }
  // tensões no centro dos elementos → von Mises, médias nos nós
  progress('tensões');
  const vmE = new Float32Array(ne);
  let maxVM = 0;
  for (let e = 0; e < ne; e++) {
    for (let a = 0; a < 8; a++) { const d = 3 * conn[8 * e + a]; ue[3 * a] = u[d]; ue[3 * a + 1] = u[d + 1]; ue[3 * a + 2] = u[d + 2]; }
    const s = [0, 0, 0, 0, 0, 0];
    for (let rr = 0; rr < 6; rr++) { let acc = 0; for (let j = 0; j < 24; j++) acc += S[rr * 24 + j] * ue[j]; s[rr] = acc; }
    const vm = Math.sqrt(0.5 * ((s[0] - s[1]) ** 2 + (s[1] - s[2]) ** 2 + (s[2] - s[0]) ** 2) + 3 * (s[3] ** 2 + s[4] ** 2 + s[5] ** 2));
    vmE[e] = vm;
    if (vm > maxVM) maxVM = vm;
  }
  const solid = new Uint8Array(totalNodes), vmN = new Float32Array(totalNodes), cnt = new Uint16Array(totalNodes), uN = new Float32Array(totalNodes * 3);
  for (let e = 0; e < ne; e++) {
    const i = elems[3 * e], j = elems[3 * e + 1], k = elems[3 * e + 2];
    for (const [di, dj, dk] of [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]) { const g = nodeId(i + di, j + dj, k + dk); vmN[g] += vmE[e]; cnt[g]++; }
  }
  let maxU = 0;
  for (let g = 0; g < totalNodes; g++) {
    if (!cnt[g]) continue;
    solid[g] = 1; vmN[g] /= cnt[g];
    const d = 3 * dofOf[g];
    uN[3 * g] = u[d]; uN[3 * g + 1] = u[d + 1]; uN[3 * g + 2] = u[d + 2];
    maxU = Math.max(maxU, Math.hypot(u[d], u[d + 1], u[d + 2]));
  }
  // o máximo absoluto num único voxel de canto vivo (singularidade) é reportado, mas a escala de cores usa o máximo nodal
  const maxNodal = vmN.reduce((m, v) => Math.max(m, v), 0);
  const bbox = Math.max(...span);
  return {
    grid: { origin, h, n, solid },
    fields: { vm: vmN, u: uN },
    elements: ne, nodes: nn, iterations: it + 1, residual: rn / fn,
    maxVonMises: maxNodal, peakVonMises: maxVM, maxDisplacement: maxU,
    safetyFactor: material.yield && maxNodal > 0 ? material.yield / maxNodal : null,
    yield: material.yield || null,
    reaction, applied, voxelVolume: voxVol,
    autoScale: maxU > 0 ? (0.1 * bbox) / maxU : 1,
    warnings,
  };
}

// ----------------------------------------------------------------- produto K·x em paralelo
// Cada thread soma a contribuição de uma faixa de elementos num vetor próprio (memória
// compartilhada); a thread principal junta as parcelas. A sincronização é por Atomics.
const WORKER_SRC = `
const { workerData: w } = require('node:worker_threads');
const { ctrl, X, Y, conn, ef, Ke, ndof, e0, e1, slot } = w;
const ue = new Float64Array(24), ye = new Float64Array(24), dofs = new Int32Array(24);
const y = new Float64Array(Y.buffer, Y.byteOffset + slot * ndof * 8, ndof);
Atomics.add(ctrl, 2, 1); Atomics.notify(ctrl, 2);
let gen = 0;
for (;;) {
  Atomics.wait(ctrl, 0, gen);
  gen = Atomics.load(ctrl, 0);
  if (Atomics.load(ctrl, 3) === 1) break;
  y.fill(0);
  for (let e = e0; e < e1; e++) {
    const base = 8 * e;
    for (let a = 0; a < 8; a++) { const d = 3 * conn[base + a]; dofs[3 * a] = d; dofs[3 * a + 1] = d + 1; dofs[3 * a + 2] = d + 2; }
    for (let i = 0; i < 24; i++) ue[i] = X[dofs[i]];
    const wt = ef[e];
    for (let i = 0; i < 24; i++) { let s = 0; const r = i * 24; for (let j = 0; j < 24; j++) s += Ke[r + j] * ue[j]; ye[i] = s * wt; }
    for (let i = 0; i < 24; i++) y[dofs[i]] += ye[i];
  }
  Atomics.add(ctrl, 1, 1); Atomics.notify(ctrl, 1);
}
`;
function parallelMatvec(threads, conn, ef, Ke, ndof, fixedMask) {
  let Worker;
  try { ({ Worker } = process.getBuiltinModule('node:worker_threads')); } catch { return null; }
  const W = Math.max(2, Math.min(threads, 32));
  const sh = (T, n) => new T(new SharedArrayBuffer(n * T.BYTES_PER_ELEMENT));
  const ctrl = sh(Int32Array, 4), X = sh(Float64Array, ndof), Y = sh(Float64Array, ndof * W);
  const C = sh(Int32Array, conn.length); C.set(conn);
  const F = sh(Float64Array, ef.length); F.set(ef);
  const K = sh(Float64Array, 576); K.set(Ke);
  const ne = ef.length, workers = [];
  for (let t = 0; t < W; t++) {
    const e0 = Math.floor((ne * t) / W), e1 = Math.floor((ne * (t + 1)) / W);
    workers.push(new Worker(WORKER_SRC, { eval: true, workerData: { ctrl, X, Y, conn: C, ef: F, Ke: K, ndof, e0, e1, slot: t } }));
  }
  const t0 = Date.now();
  while (Atomics.load(ctrl, 2) < W) { Atomics.wait(ctrl, 2, Atomics.load(ctrl, 2), 200); if (Date.now() - t0 > 20000) { Atomics.store(ctrl, 3, 1); workers.forEach((w) => w.terminate()); return null; } }
  return {
    run(x, y) {
      X.set(x);
      Atomics.store(ctrl, 1, 0);
      Atomics.add(ctrl, 0, 1); Atomics.notify(ctrl, 0);
      let done;
      while ((done = Atomics.load(ctrl, 1)) < W) Atomics.wait(ctrl, 1, done, 1000);
      y.fill(0);
      for (let t = 0; t < W; t++) { const o = t * ndof; for (let i = 0; i < ndof; i++) y[i] += Y[o + i]; }
      for (let i = 0; i < ndof; i++) if (fixedMask[i]) y[i] = 0;
    },
    close() { Atomics.store(ctrl, 3, 1); Atomics.add(ctrl, 0, 1); Atomics.notify(ctrl, 0); for (const w of workers) w.unref(); },
  };
}
