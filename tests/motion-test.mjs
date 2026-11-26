// Juntas de montagem e estudo de movimento: braço girando sobre uma base (com colisão
// esperada contra um bloco), corpo filho preso ao braço por junta rígida e corrediça com limite.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projetista-mov-'));
process.env.PROJETISTA_HOME = dir;
process.env.PROJETISTA_THREADS = '0';
const { Studio } = await import('../src/studio.js');
const st = await Studio.create();
let fails = 0;
const ok = (name, cond, extra = '') => { if (!cond) fails++; console.log(cond ? 'ok  ' : 'FALHA', name, extra); };
const near = (name, got, exp, tol = 1e-6) => ok(name, Math.abs(got - exp) <= tol * Math.max(1, Math.abs(exp)), `${got} (esperado ${exp})`);
const add = (feature) => st.run('add_feature', { feature });
const bb = (b) => st.doc.bodies.get(b).m.boundingBox();

await add({ type: 'box', width: 40, depth: 40, height: 10, body: 'Base' });                       // z 0..10
await add({ type: 'cylinder', diameter: 8, height: 30, at: [0, 0, 10], body: 'Pino' });           // eixo z
await add({ type: 'box', width: 60, depth: 10, height: 5, at: [30, 0, 20], body: 'Braco' });      // x 0..60
await add({ type: 'box', width: 10, depth: 10, height: 10, at: [0, 45, 20], body: 'Bloco' });     // obstáculo em +y
await add({ type: 'box', width: 6, depth: 6, height: 6, at: [55, 0, 25], body: 'Ponta' });        // na ponta do braço
// junta de rotação do braço em torno do pino (eixo tirado da face cilíndrica)
const pinoFace = (await st.run('list_faces', { body: 'Pino' })).find((f) => f.type === 'Cylinder');
let r = await add({ type: 'joint', kind: 'revolute', body: 'Braco', ref: { body: 'Pino', type: 'Cylinder', near: pinoFace.centroid }, angle: 90 });
const j1 = r.created;
let b = bb('Braco');
near('rotação 90°: braço passa para +y (y máx = 60)', b.max[1], 60, 1e-9);
near('rotação 90°: x fica ±5', b.max[0], 5, 1e-9);
// filho rígido acompanha o braço
r = await add({ type: 'joint', kind: 'rigid', body: 'Ponta', parent: 'Braco' });
b = bb('Ponta');
near('junta rígida: a ponta acompanha o braço (y central 55)', (b.min[1] + b.max[1]) / 2, 55, 1e-9);
// valor dirigido por parâmetro
await st.run('set_parameter', { name: 'giro', expr: '45' });
await st.run('update_feature', { name: j1, patch: { angle: 'giro' } });
b = bb('Braco');
near('ângulo por parâmetro (45°): canto do braço', b.max[0], 60 * Math.SQRT1_2 + 5 * Math.SQRT1_2, 1e-9);
// estudo de movimento 0 → 180° com colisão contra o bloco por volta de 90°
const t0 = Date.now();
const ms = await st.run('motion_study', { drivers: [{ joint: j1, from: 0, to: 180 }], steps: 37, interference: true, checks: 37 });
ok('estudo: 37 quadros com matrizes para braço e ponta', ms.frames.length === 37 && ms.bodies.includes('Braco') && ms.bodies.includes('Ponta'), `${ms.bodies} ${Date.now() - t0}ms`);
const hit = ms.collisions.filter((c) => (c.a === 'Bloco' || c.b === 'Bloco'));
ok('colisão detectada perto de 90°', hit.length > 0 && hit.every((c) => c.t > 0.3 && c.t < 0.7), JSON.stringify(hit.map((c) => [+(c.t * 180).toFixed(0), c.a, c.b])));
// a matriz do quadro 90° aplicada à posição atual (45°) leva o braço a +y
const f90 = ms.frames[18];
const M = f90.matrices.Braco, p = [60 * Math.SQRT1_2, 60 * Math.SQRT1_2, 22];
const q = [M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12], M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13]];
near('matriz do quadro 90° (relativa à pose atual)', q[1], 60, 1e-9);
// corrediça com limite
await add({ type: 'box', width: 10, depth: 10, height: 10, at: [100, 0, 0], body: 'Carro' });
r = await add({ type: 'joint', kind: 'slider', body: 'Carro', axis: 'x', distance: 50, max: 20 });
b = bb('Carro');
near('corrediça limitada a 20 mm', b.min[0], 115, 1e-9);
ok('aviso de limite', (st.doc.status.find((s) => s.name === r.created).warnings || []).some((w) => /limite/.test(w)));
const dup = await add({ type: 'joint', kind: 'slider', body: 'Carro', axis: 'y', distance: 5 }).then((x) => x.errors?.length ? x.errors[0] : 'aceitou').catch((e) => e.message);
ok('duas juntas no mesmo corpo são recusadas', /já tem uma junta/.test(dup), dup);
fs.rmSync(dir, { recursive: true, force: true });
console.log(fails ? `${fails} FALHA(S)` : 'TUDO OK');
process.exit(fails ? 1 : 0);
