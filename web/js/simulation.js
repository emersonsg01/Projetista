// Simulação na interface: estudo de movimento (anima as articulações e marca colisões)
// e análise de tensão por elementos finitos (mapa de cores de von Mises sobre o corpo).
import * as THREE from 'three';
import { rpc } from './rpc.js';
import { app, bodyNames, facesOf, r6 } from './store.js';
import { h, toast, setPrompt, dialog } from './ui.js';

const fmt = (v, d = 2) => (+(+v).toFixed(d)).toLocaleString('pt-BR');

// ================================================================ estudo de movimento
let anim = null;
function resetPose() {
  for (const b of app.vp.bodies.values()) { b.group.matrixAutoUpdate = true; b.group.matrix.identity(); b.group.updateMatrix(); tint(b, null); }
}
function tint(b, color) {
  const m = b.mesh.material;
  if (!m.emissive) return;
  if (color === null) { if (b._em !== undefined) { m.emissive.setHex(b._em); delete b._em; } return; }
  if (b._em === undefined) b._em = m.emissive.getHex();
  m.emissive.setHex(color);
}

export function motionDialog() {
  const joints = (app.state?.features || []).filter((f) => f.type === 'joint' && !f.suppressed && f.kind !== 'rigid');
  if (!joints.length) { toast('Crie uma articulação primeiro (Montagem › Articulação).', 'warn'); return; }
  const rows = joints.map((j, i) => {
    const slider = j.kind === 'slider';
    const lo = j.min !== undefined && j.min !== '' ? j.min : slider ? 0 : 0;
    const hi = j.max !== undefined && j.max !== '' ? j.max : slider ? 50 : 360;
    return { j, on: h('input', { type: 'checkbox', checked: i === 0 }), from: h('input', { class: 'pp-input', value: lo, style: 'width:70px' }), to: h('input', { class: 'pp-input', value: hi, style: 'width:70px' }), unit: slider ? 'mm' : '°' };
  });
  const dur = h('input', { class: 'pp-input', value: 4, style: 'width:60px' });
  const steps = h('input', { class: 'pp-input', value: 90, style: 'width:60px' });
  const coll = h('input', { type: 'checkbox', checked: true });
  const bounce = h('input', { type: 'checkbox', checked: true });
  const loop = h('input', { type: 'checkbox', checked: true });
  const scrub = h('input', { type: 'range', min: 0, max: 1000, value: 0, style: 'width:100%' });
  const marks = h('div', { class: 'mo-marks' });
  const info = h('div', { class: 'muted', style: 'min-height:34px' }, 'Escolha as articulações, a faixa de valores e clique em Calcular.');
  const playBtn = h('button', { disabled: true }, '▶ Reproduzir');
  let study = null;

  const show = (k) => {
    if (!study) return;
    const fr = study.frames[k];
    const hits = new Set();
    for (const c of study.collisions) if (c.frame === k && !c.persistent) { hits.add(c.a); hits.add(c.b); }
    for (const [name, b] of app.vp.bodies) {
      const m = fr.matrices[name];
      b.group.matrixAutoUpdate = false;
      if (m) b.group.matrix.fromArray(m); else b.group.matrix.identity();
      b.group.matrixWorldNeedsUpdate = true;
      tint(b, hits.has(name) ? 0xa8423d : null);
    }
    const vals = Object.entries(fr.values).map(([n, v]) => `${n} = ${fmt(v, 1)}${rows.find((r) => r.j.name === n)?.unit || ''}`).join(' · ');
    const cs = study.collisions.filter((c) => c.frame === k && !c.persistent);
    const moving = study.collisions.some((c) => !c.persistent);
    info.innerHTML = '';
    info.append(h('div', {}, vals), cs.length ? h('div', { style: 'color:var(--err);font-weight:600' }, `⚠ Colisão: ${cs.map((c) => `${c.a} × ${c.b} (${fmt(c.volume, 3)} mm³)`).join(', ')}`) : h('div', { style: 'color:var(--ok)' }, moving ? 'Sem colisão nesta posição' : 'Nenhuma colisão durante o movimento'));
    if (study.persistent?.length) info.append(h('div', { style: 'color:var(--warn)' }, `⚠ Interferência fixa (em todas as posições): ${study.persistent.map(([a, b]) => `${a} × ${b}`).join(', ')} — falta um furo ou folga?`));
  };
  const stop = () => { if (anim) cancelAnimationFrame(anim.raf); anim = null; playBtn.textContent = '▶ Reproduzir'; };
  const play = () => {
    if (!study) return;
    if (anim) return stop();
    playBtn.textContent = '⏸ Pausar';
    const n = study.frames.length, T = Math.max(0.3, +String(dur.value).replace(',', '.') || 4) * 1000;
    let t0 = performance.now() - (+scrub.value / 1000) * T;
    anim = { raf: 0 };
    const tick = (now) => {
      let u = (now - t0) / T;
      if (u >= 1) {
        if (!loop.checked && !bounce.checked) { scrub.value = 1000; show(n - 1); return stop(); }
        if (bounce.checked && Math.floor(u) % 2 === 1) u = 1 - (u % 1); else u %= 1;
        if (!loop.checked && u <= 0.001) { show(0); return stop(); }
      }
      const k = Math.round(u * (n - 1));
      scrub.value = Math.round(u * 1000);
      show(k);
      anim.raf = requestAnimationFrame(tick);
    };
    anim.raf = requestAnimationFrame(tick);
  };
  scrub.addEventListener('input', () => { stop(); if (study) show(Math.round((+scrub.value / 1000) * (study.frames.length - 1))); });
  playBtn.addEventListener('click', play);

  const d = dialog({
    id: 'motion', title: 'Estudo de movimento', iconName: 'motion', width: 520, x: innerWidth - 560,
    onClose: () => { stop(); resetPose(); },
    body: (b) => {
      const tbl = h('table', { class: 'mo-table' }, h('tr', {}, h('th', {}, ''), h('th', {}, 'Articulação'), h('th', {}, 'De'), h('th', {}, 'Até'), h('th', {}, '')));
      for (const r of rows) tbl.append(h('tr', {}, h('td', {}, r.on), h('td', {}, `${r.j.name} (${{ revolute: 'rotação', slider: 'deslizante', cylindrical: 'cilíndrica' }[r.j.kind]}: ${r.j.body})`), h('td', {}, r.from), h('td', {}, r.to), h('td', {}, r.unit)));
      b.append(tbl,
        h('div', { class: 'mo-opts' }, h('label', {}, 'Duração ', dur, ' s'), h('label', {}, 'Quadros ', steps), h('label', {}, coll, ' Verificar colisões'), h('label', {}, bounce, ' Ir e voltar'), h('label', {}, loop, ' Repetir')),
        h('div', { class: 'mo-track' }, scrub, marks), info);
    },
    buttons: [
      { label: 'Calcular', primary: true, action: async () => {
        stop();
        const drivers = rows.filter((r) => r.on.checked).map((r) => ({ joint: r.j.name, from: r.from.value.replace(',', '.'), to: r.to.value.replace(',', '.') }));
        if (!drivers.length) { toast('Marque ao menos uma articulação.', 'warn'); return; }
        info.textContent = coll.checked ? 'Calculando o movimento e verificando colisões na geometria exata…' : 'Calculando o movimento…';
        try {
          study = await rpc('motion_study', { drivers, steps: Math.max(2, Math.min(720, parseInt(steps.value, 10) || 90)), interference: coll.checked, checks: 36 });
          marks.innerHTML = '';
          const n = study.frames.length;
          for (const k of new Set(study.collisions.filter((c) => !c.persistent).map((c) => c.frame))) marks.append(h('span', { style: `left:${(k / (n - 1)) * 100}%`, title: `colisão em ${Math.round((k / (n - 1)) * 100)}%` }));
          playBtn.disabled = false;
          scrub.value = 0; show(0);
          const mv = study.collisions.filter((c) => !c.persistent);
          if (mv.length) toast(`${new Set(mv.map((c) => `${c.a}×${c.b}`)).size} par(es) de peças colidem durante o movimento — marcas vermelhas na linha do tempo`, 'warn');
          play();
        } catch (e) { info.textContent = e.message; toast(e.message, 'err'); }
      } },
      { label: 'Fixar esta posição', action: async () => {
        if (!study) return;
        const fr = study.frames[Math.round((+scrub.value / 1000) * (study.frames.length - 1))];
        stop(); resetPose();
        await rpc('tx_begin', { label: 'Fixar posição do mecanismo' });
        try {
          for (const [name, v] of Object.entries(fr.values)) {
            const j = rows.find((r) => r.j.name === name).j;
            await rpc('update_feature', { name, patch: j.kind === 'slider' ? { distance: +v.toFixed(4) } : { angle: +v.toFixed(4) } });
          }
          await rpc('tx_commit', {});
          toast('Posição fixada nas articulações (Ctrl+Z desfaz).');
        } catch (e) { await rpc('tx_cancel', {}); toast(e.message, 'err'); }
        d.close();
      } },
      { label: 'Fechar', action: ({ close }) => close() },
    ],
  });
  d.el.querySelector('.dlg-foot').prepend(playBtn);
}

// ================================================================ análise de tensão (FEA)
let result = null;
export function clearStress() {
  if (!result) return;
  const b = app.vp.bodies.get(result.body);
  if (result.view) { result.view.parent?.remove(result.view); result.view.geometry.dispose(); }
  if (b) { b.mesh.visible = true; b.edges.visible = app.vp.style !== 'shaded'; }
  result.legend?.remove();
  result = null;
}

/**
 * Malha de exibição do resultado: triângulos da peça subdivididos até ~1,5 voxel, para
 * que o mapa de cores e a deformação apareçam mesmo em faces grandes (uma face plana da
 * caixa tem só dois triângulos na malha normal).
 */
function refined(geo, target, cap = 400000) {
  const src = geo.index ? geo.toNonIndexed() : geo;
  let P = Array.from(src.attributes.position.array);
  for (let pass = 0; pass < 8; pass++) {
    const out = [];
    let split = false;
    for (let i = 0; i < P.length; i += 9) {
      const a = P.slice(i, i + 3), b = P.slice(i + 3, i + 6), c = P.slice(i + 6, i + 9);
      const L = Math.max(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), Math.hypot(b[0] - c[0], b[1] - c[1], b[2] - c[2]), Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]));
      if (L <= target || P.length / 9 > cap / 4) { out.push(...a, ...b, ...c); continue; }
      split = true;
      const m = (u, v) => [(u[0] + v[0]) / 2, (u[1] + v[1]) / 2, (u[2] + v[2]) / 2];
      const ab = m(a, b), bc = m(b, c), ca = m(c, a);
      out.push(...a, ...ab, ...ca, ...ab, ...b, ...bc, ...ca, ...bc, ...c, ...ab, ...bc, ...ca);
    }
    P = out;
    if (!split) break;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P), 3));
  return g;
}

/** Escala do mapa: sequencial da paleta (claro = valor baixo, escuro = alto). */
function ramp(t) {
  t = Math.max(0, Math.min(1, t));
  const hx = (c) => [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
  const stops = [[0, hx(0xEEF2F6)], [0.25, hx(0xC9D6E5)], [0.5, hx(0x7A96B8)], [0.75, hx(0x425C7A)], [1, hx(0x1C2733)]];
  for (let i = 1; i < stops.length; i++) if (t <= stops[i][0]) { const [a, ca] = stops[i - 1], [b, cb] = stops[i], u = (t - a) / (b - a); return ca.map((c, k) => c + (cb[k] - c) * u); }
  return stops.at(-1)[1];
}

/** Amostra um campo do grid de voxels (trilinear, só nós sólidos) num ponto do mundo. */
function sampler(g) {
  const { origin: o, h: hh, n: [nx, ny, nz] } = g;
  const idx = (i, j, k) => i + (nx + 1) * (j + (ny + 1) * k);
  return (field, comps, p, out) => {
    const fx = (p[0] - o[0]) / hh, fy = (p[1] - o[1]) / hh, fz = (p[2] - o[2]) / hh;
    const i0 = Math.max(0, Math.min(nx - 1, Math.floor(fx))), j0 = Math.max(0, Math.min(ny - 1, Math.floor(fy))), k0 = Math.max(0, Math.min(nz - 1, Math.floor(fz)));
    const u = Math.max(0, Math.min(1, fx - i0)), v = Math.max(0, Math.min(1, fy - j0)), w = Math.max(0, Math.min(1, fz - k0));
    for (let c = 0; c < comps; c++) out[c] = 0;
    let wsum = 0;
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) for (let e = 0; e < 2; e++) {
      const n = idx(i0 + a, j0 + b, k0 + e);
      if (!g.solid[n]) continue;
      const wt = (a ? u : 1 - u) * (b ? v : 1 - v) * (e ? w : 1 - w) + 1e-9;
      for (let c = 0; c < comps; c++) out[c] += wt * field[n * comps + c];
      wsum += wt;
    }
    if (wsum > 0) { for (let c = 0; c < comps; c++) out[c] /= wsum; return true; }
    // fora da malha de voxels (detalhe menor que um voxel): procura o nó sólido mais próximo
    let best = -1, bd = Infinity;
    const R = 2;
    for (let k = Math.max(0, k0 - R); k <= Math.min(nz, k0 + R + 1); k++) for (let j = Math.max(0, j0 - R); j <= Math.min(ny, j0 + R + 1); j++) for (let i = Math.max(0, i0 - R); i <= Math.min(nx, i0 + R + 1); i++) {
      const n = idx(i, j, k); if (!g.solid[n]) continue;
      const dd = (i - fx) ** 2 + (j - fy) ** 2 + (k - fz) ** 2; if (dd < bd) { bd = dd; best = n; }
    }
    if (best >= 0) for (let c = 0; c < comps; c++) out[c] = field[best * comps + c];
    return best >= 0;
  };
}
const b64f = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Float32Array(u.buffer); };
const b64u8 = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };

function paint(r, { deform = 0, field = 'vm' } = {}) {
  const b = app.vp.bodies.get(r.body);
  if (!b) return;
  if (!r.view) {
    const geo = refined(b.mesh.geometry, r.grid.h * 1.5);
    r.basePos = Float32Array.from(geo.attributes.position.array);
    r.view = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, envMapIntensity: 0.3, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
    r.view.userData = { body: r.body, feaView: true };
    b.group.add(r.view);
    b.mesh.visible = false;
    b.edges.visible = false;
  }
  const geo = r.view.geometry, pos = geo.attributes.position;
  const g = r.grid, S = sampler(g);
  const vm = r.fields.vm, disp = r.fields.u;
  const col = new Float32Array(pos.count * 3), tmp = [0], uu = [0, 0, 0];
  const lo = 0, hi = field === 'vm' ? r.legendMax : r.maxDisplacement || 1;
  if (!r.um) { r.um = new Float32Array(g.solid.length); for (let n = 0; n < r.um.length; n++) r.um[n] = Math.hypot(disp[3 * n], disp[3 * n + 1], disp[3 * n + 2]); }
  for (let i = 0; i < pos.count; i++) {
    const p = [r.basePos[3 * i], r.basePos[3 * i + 1], r.basePos[3 * i + 2]];
    S(field === 'vm' ? vm : r.um, 1, p, tmp);
    const over = field === 'vm' && r.yield && tmp[0] > r.yield;
    const c = over ? [0xA8 / 255, 0x42 / 255, 0x3D / 255] : ramp((tmp[0] - lo) / (hi - lo || 1));
    // cores de vértice são lineares no three.js: converte do sRGB da escala
    col[3 * i] = c[0] ** 2.2; col[3 * i + 1] = c[1] ** 2.2; col[3 * i + 2] = c[2] ** 2.2;
    if (deform) S(disp, 3, p, uu); else uu[0] = uu[1] = uu[2] = 0;
    pos.array[3 * i] = p[0] + uu[0] * deform; pos.array[3 * i + 1] = p[1] + uu[1] * deform; pos.array[3 * i + 2] = p[2] + uu[2] * deform;
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  // legenda
  r.legend?.remove();
  const unit = field === 'vm' ? 'MPa' : 'mm';
  const ticks = Array.from({ length: 6 }, (_, k) => hi - (k * (hi - lo)) / 5);
  r.legend = h('div', { class: 'fea-legend' },
    h('b', {}, field === 'vm' ? 'Tensão de von Mises' : 'Deslocamento'),
    h('div', { class: 'fea-bar' }, h('div', { class: 'fea-grad' }), h('div', { class: 'fea-ticks' }, ...ticks.map((t) => h('span', {}, `${fmt(t, t < 10 ? 3 : 1)} ${unit}`)))),
    field === 'vm' && r.yield ? h('div', { class: 'muted' }, `escoamento do material: ${fmt(r.yield, 0)} MPa`) : '',
    field === 'vm' && r.yield && r.maxVonMises > r.yield ? h('div', { class: 'fea-over' }, '⚠ vermelho = acima do escoamento') : '');
  app.vp.el.append(r.legend);
}

/** Painel de análise de tensão: corpo, faces fixas, faces com carga, força/pressão, malha. */
export function stressDialog() {
  const bodies = bodyNames();
  if (!bodies.length) { toast('O modelo não tem corpos sólidos para analisar.', 'warn'); return; }
  const st = { body: app.selectedBody && bodies.includes(app.selectedBody) ? app.selectedBody : bodies[0], fixed: [], loaded: [], mode: 'force', fx: 0, fy: 0, fz: -100, pressure: 1, gravity: false, quality: 'normal', picking: null };
  const body = h('select', { class: 'pp-input' }, ...bodies.map((b) => h('option', { selected: b === st.body }, b)));
  body.addEventListener('change', () => { st.body = body.value; st.fixed = []; st.loaded = []; refresh(); });
  const matInfo = h('div', { class: 'muted' });
  const fixedBtn = h('button', {}, 'Selecionar faces fixas');
  const loadBtn = h('button', {}, 'Selecionar faces com carga');
  const fixedTxt = h('span', { class: 'muted' }), loadTxt = h('span', { class: 'muted' });
  const mode = h('select', { class: 'pp-input' }, h('option', { value: 'force' }, 'Força total (N)'), h('option', { value: 'pressure' }, 'Pressão (MPa = N/mm²)'));
  const fx = h('input', { class: 'pp-input', value: 0, style: 'width:70px' }), fy = h('input', { class: 'pp-input', value: 0, style: 'width:70px' }), fz = h('input', { class: 'pp-input', value: -100, style: 'width:70px' });
  const pr = h('input', { class: 'pp-input', value: 1, style: 'width:80px' });
  const forceRow = h('div', { class: 'fea-row' }, 'Fx ', fx, ' Fy ', fy, ' Fz ', fz, ' N');
  const presRow = h('div', { class: 'fea-row', style: 'display:none' }, 'Pressão ', pr, ' MPa (empurra a face para dentro)');
  mode.addEventListener('change', () => { st.mode = mode.value; forceRow.style.display = st.mode === 'force' ? '' : 'none'; presRow.style.display = st.mode === 'pressure' ? '' : 'none'; });
  const grav = h('input', { type: 'checkbox' });
  const quality = h('select', { class: 'pp-input' }, h('option', { value: 'draft' }, 'Rápida (~8 mil elementos)'), h('option', { value: 'normal', selected: true }, 'Normal (~25 mil)'), h('option', { value: 'fine' }, 'Fina (~70 mil)'), h('option', { value: 'ultra' }, 'Muito fina (~150 mil)'));
  const out = h('div', { class: 'fea-out' });
  const showSel = h('select', { class: 'pp-input' }, h('option', { value: 'vm' }, 'Tensão de von Mises'), h('option', { value: 'u' }, 'Deslocamento'));
  const deform = h('input', { type: 'range', min: 0, max: 100, value: 0 });
  const redraw = () => { if (result) paint(result, { field: showSel.value, deform: (+deform.value / 100) * result.autoScale }); };
  showSel.addEventListener('change', redraw);
  deform.addEventListener('input', redraw);

  const markers = () => app.vp.setSelection([...st.fixed.map((f) => ({ kind: 'face', body: st.body, index: f.index })), ...st.loaded.map((f) => ({ kind: 'face', body: st.body, index: f.index }))]);
  function refresh() {
    const mat = app.state.summary.bodies.find((b) => b.name === st.body)?.material;
    const m = app.state.materialProps?.[mat];
    matInfo.textContent = m ? `${mat}: E = ${fmt(m.E / 1000, 1)} GPa · ν = ${m.nu} · escoamento ${fmt(m.yield, 0)} MPa` : `${mat || ''}`;
    fixedTxt.textContent = st.fixed.length ? ` ${st.fixed.length} face(s)` : ' nenhuma';
    loadTxt.textContent = st.loaded.length ? ` ${st.loaded.length} face(s)` : ' nenhuma';
    markers();
  }
  const pick = (which) => {
    st.picking = which;
    app.vp.hoverFilter = { faces: true };
    setPrompt(which === 'fixed' ? 'Clique nas faces FIXAS (engastadas) — clique de novo remove · Esc termina' : 'Clique nas faces onde a CARGA é aplicada — clique de novo remove · Esc termina', true);
    app.oneShotPick = async (e) => {
      const hit = app.vp.pick(e, { faces: true });
      if (!hit) return;
      if (hit.body !== st.body) { toast(`Selecione faces do corpo ${st.body}.`, 'warn'); return; }
      const list = st[which];
      const i = list.findIndex((f) => f.index === hit.index);
      if (i >= 0) list.splice(i, 1);
      else { const f = (await facesOf(hit.body)).find((x) => x.index === hit.index); list.push({ index: hit.index, near: r6(f.centroid), type: f.type }); }
      refresh();
    };
  };
  fixedBtn.addEventListener('click', () => pick('fixed'));
  loadBtn.addEventListener('click', () => pick('loaded'));

  const d = dialog({
    id: 'stress', title: 'Análise de tensão (elementos finitos)', iconName: 'stress', width: 470, x: innerWidth - 510,
    onClose: () => { app.oneShotPick = null; app.vp.hoverFilter = null; setPrompt(''); app.vp.setSelection([]); clearStress(); },
    body: (b) => {
      b.append(
        h('div', { class: 'fea-row' }, h('b', {}, 'Corpo '), body), matInfo,
        h('div', { class: 'fea-sec' }, '1. Apoios'), h('div', { class: 'fea-row' }, fixedBtn, fixedTxt),
        h('div', { class: 'fea-sec' }, '2. Cargas'), h('div', { class: 'fea-row' }, loadBtn, loadTxt), h('div', { class: 'fea-row' }, mode), forceRow, presRow,
        h('label', { class: 'fea-row' }, grav, ' Incluir peso próprio (gravidade −Z)'),
        h('div', { class: 'fea-sec' }, '3. Malha'), h('div', { class: 'fea-row' }, quality),
        out);
      refresh();
    },
    buttons: [
      { label: 'Calcular', primary: true, action: async () => {
        app.oneShotPick = null; app.vp.hoverFilter = null; setPrompt('');
        if (!st.fixed.length) { toast('Escolha ao menos uma face fixa (apoio).', 'warn'); return; }
        if (!st.loaded.length && !grav.checked) { toast('Escolha faces com carga ou ligue o peso próprio.', 'warn'); return; }
        const num = (el) => +String(el.value).replace(',', '.') || 0;
        const loads = st.loaded.length ? [{ faces: st.loaded.map((f) => f.index), ...(st.mode === 'force' ? { force: [num(fx), num(fy), num(fz)] } : { pressure: num(pr) }) }] : [];
        out.innerHTML = '';
        out.append(h('div', { class: 'muted' }, 'Gerando a malha de voxels e resolvendo o sistema (usa todos os núcleos do processador)…'));
        clearStress();
        const t0 = performance.now();
        try {
          const r = await rpc('stress_study', { body: st.body, fixed: st.fixed.map((f) => f.index), loads, gravity: grav.checked, quality: quality.value });
          r.grid.solid = b64u8(r.grid.solid);
          r.fields = { vm: b64f(r.fields.vm), u: b64f(r.fields.u) };
          r.legendMax = r.maxVonMises;
          result = { ...r, body: st.body };
          app.vp.setSelection([]);
          paint(result, { field: showSel.value });
          const sf = r.safetyFactor;
          out.innerHTML = '';
          out.append(
            h('div', { class: 'fea-res' },
              h('div', {}, 'Tensão máxima (von Mises)'), h('b', {}, `${fmt(r.maxVonMises, 2)} MPa`),
              h('div', {}, 'Deslocamento máximo'), h('b', {}, `${fmt(r.maxDisplacement, 4)} mm`),
              h('div', {}, 'Fator de segurança'), h('b', { style: `color:${sf < 1 ? 'var(--err)' : sf < 2 ? 'var(--warn)' : 'var(--ok)'}` }, sf ? `${fmt(sf, 2)} ${sf < 1 ? '— a peça escoa/quebra' : sf < 2 ? '— margem pequena' : '— seguro'}` : '—'),
              h('div', {}, 'Reação nos apoios'), h('b', {}, `${fmt(Math.hypot(...r.reaction), 1)} N`),
              h('div', {}, 'Malha'), h('span', {}, `${r.elements.toLocaleString('pt-BR')} elementos de ${fmt(r.grid.h, 3)} mm · ${r.iterations} iterações · ${fmt((performance.now() - t0) / 1000, 1)} s`)),
            h('div', { class: 'fea-row' }, 'Mostrar ', showSel), h('div', { class: 'fea-row' }, 'Deformação exagerada ', deform),
            h('div', { class: 'muted', style: 'font-size:11px' }, 'Estimativa linear-elástica com malha de voxels: ótima para comparar versões e achar pontos críticos; cantos vivos concentram tensão. Para certificação, valide com um software de simulação dedicado.'));
          if (r.warnings?.length) for (const w of r.warnings) toast(w, 'warn');
        } catch (e) { out.innerHTML = ''; out.append(h('div', { style: 'color:var(--err)' }, `⚠ ${e.message}`)); }
      } },
      { label: 'Limpar resultado', action: () => { clearStress(); out.innerHTML = ''; refresh(); } },
      { label: 'Fechar', action: ({ close }) => close() },
    ],
  });
  return d;
}
