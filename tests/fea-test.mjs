// Análise de tensão (elementos finitos de voxel) comparada com a teoria de vigas:
// viga engastada de aço 100×10×10 mm com 100 N na ponta → δ = PL³/3EI ≈ 0,195 mm; σ ≈ 60 MPa.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projetista-fea-'));
process.env.PROJETISTA_HOME = dir;
process.env.PROJETISTA_THREADS = '0';
const { Studio } = await import('../src/studio.js');
const st = await Studio.create();
let fails = 0;
const ok = (name, cond, extra = '') => { if (!cond) fails++; console.log(cond ? 'ok  ' : 'FALHA', name, extra); };
await st.run('add_feature', { feature: { type: 'box', width: 100, depth: 10, height: 10, at: [50, 0, 0], body: 'Viga', material: 'Aço 1020' } });
const faces = await st.run('list_faces', { body: 'Viga' });
const fx0 = faces.find((f) => f.normal && f.normal[0] < -0.99).index, fx1 = faces.find((f) => f.normal && f.normal[0] > 0.99).index;
const I = (10 * 10 ** 3) / 12, defl = (100 * 100 ** 3) / (3 * 205000 * I);
const t0 = Date.now();
const r = await st.run('stress_study', { body: 'Viga', fixed: [fx0], loads: [{ faces: [fx1], force: [0, 0, -100] }], quality: 'normal' });
console.log(`     ${r.elements} elementos, ${r.iterations} iterações, ${Date.now() - t0} ms`);
ok('deslocamento na ponta ≈ PL³/3EI (±10%)', Math.abs(r.maxDisplacement / defl - 1) < 0.1, `${r.maxDisplacement.toFixed(4)} mm (teoria ${defl.toFixed(4)})`);
ok('reação no apoio = carga aplicada', Math.abs(r.reaction[2] - 100) < 0.5, r.reaction.map((v) => v.toFixed(2)).join(', '));
ok('tensão máxima na faixa da teoria (60 MPa, com concentração no engaste)', r.maxVonMises > 45 && r.maxVonMises < 90, `${r.maxVonMises.toFixed(1)} MPa`);
ok('fator de segurança = escoamento / tensão', Math.abs(r.safetyFactor - 350 / r.maxVonMises) < 1e-9, r.safetyFactor.toFixed(2));
ok('campos em base64 para o mapa de cores', typeof r.fields.vm === 'string' && Buffer.from(r.fields.vm, 'base64').length === 4 * (r.grid.n[0] + 1) * (r.grid.n[1] + 1) * (r.grid.n[2] + 1));
// pressão: placa apoiada embaixo com 1 MPa em cima → reação = p·A
await st.run('add_feature', { feature: { type: 'box', width: 20, depth: 20, height: 4, at: [0, 50, 0], body: 'Placa', material: 'Alumínio 6061' } });
const pf = await st.run('list_faces', { body: 'Placa' });
const bot = pf.find((f) => f.normal && f.normal[2] < -0.99).index, top = pf.find((f) => f.normal && f.normal[2] > 0.99).index;
const rp = await st.run('stress_study', { body: 'Placa', fixed: [bot], loads: [{ faces: [top], pressure: 1 }], quality: 'draft' });
ok('pressão de 1 MPa em 400 mm² → reação 400 N', Math.abs(rp.reaction[2] - 400) < 2, rp.reaction.map((v) => v.toFixed(1)).join(', '));
// peso próprio
const rg = await st.run('stress_study', { body: 'Viga', fixed: [fx0], loads: [], gravity: true, quality: 'draft' });
const peso = 7.87e-6 * 9.80665 * 10000;
ok('peso próprio da viga de aço (≈ 0,77 N)', Math.abs(rg.reaction[2] - peso) / peso < 0.05, `${rg.reaction[2].toFixed(4)} N (esperado ${peso.toFixed(4)})`);
const bad = await st.run('stress_study', { body: 'Viga', fixed: [], loads: [{ faces: [fx1], force: [0, 0, -1] }] }).then(() => 'aceitou').catch((e) => e.message);
ok('sem apoio → erro claro', /fixas|apoi/.test(bad), bad);
fs.rmSync(dir, { recursive: true, force: true });
console.log(fails ? `${fails} FALHA(S)` : 'TUDO OK');
process.exit(fails ? 1 : 0);
