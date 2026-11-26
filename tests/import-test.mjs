// Importação de outros formatos: DXF/SVG → esboço, OpenSCAD → sólido exato, malhas (3MF, PLY, OFF, GLB),
// B-rep nativo e projeto do FreeCAD. Gera os arquivos de entrada numa pasta temporária.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projetista-imp-'));
process.env.PROJETISTA_HOME = dir;
process.env.PROJETISTA_THREADS = '0';
const { Studio } = await import('../src/studio.js');
const { toBRep, box } = await import('../src/occ/occ.js');
const st = await Studio.create();
let fails = 0;
const ok = (name, cond, extra = '') => { if (!cond) fails++; console.log(cond ? 'ok  ' : 'FALHA', name, extra); };
const near = (name, got, exp, tol = 1e-6) => ok(name, Math.abs(got - exp) <= tol * Math.max(1, Math.abs(exp)), `${got} (esperado ${exp})`);
const W = (name, data) => { const f = path.join(dir, name); fs.writeFileSync(f, data); return f; };
const vol = (b) => st.doc.bodies.get(b).m.volume();
const imp = async (f, extra = {}) => st.run('import_file', { file: f, ...extra });

// ---------------------------------------------------------------- DXF → esboço → extrusão
const dxf = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1', '10', '0', '20', '0', '10', '60', '20', '0', '42', '0', '10', '60', '20', '40', '10', '0', '20', '40',
  '0', 'CIRCLE', '8', '0', '10', '30', '20', '20', '40', '8',
  '0', 'ENDSEC', '0', 'EOF'].join('\n');
let r = await imp(W('placa.dxf', dxf));
ok('DXF vira esboço', r.kind === 'desenho 2D' && st.doc.features.at(-1).type === 'sketch', r.created);
await st.run('add_feature', { feature: { type: 'extrude', sketch: r.created, distance: 5, body: 'PlacaDXF' } });
near('DXF: volume da placa furada', vol('PlacaDXF'), (60 * 40 - Math.PI * 64) * 5, 1e-9);

// DXF com arco por bulge (rasgo arredondado)
const slot = ['0', 'SECTION', '2', 'ENTITIES', '0', 'LWPOLYLINE', '90', '4', '70', '1',
  '10', '0', '20', '0', '10', '20', '20', '0', '42', '1', '10', '20', '20', '10', '10', '0', '20', '10', '42', '1', '0', 'ENDSEC', '0', 'EOF'].join('\n');
r = await imp(W('rasgo.dxf', slot));
await st.run('add_feature', { feature: { type: 'extrude', sketch: r.created, distance: 2, body: 'Rasgo' } });
near('DXF bulge: volume do rasgo', vol('Rasgo'), (20 * 10 + Math.PI * 25) * 2, 1e-6);

// ---------------------------------------------------------------- SVG → esboço
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50"><g transform="translate(10,5)"><rect x="0" y="0" width="40" height="20"/></g><circle cx="80" cy="25" r="10"/></svg>';
r = await imp(W('logo.svg', svg));
await st.run('add_feature', { feature: { type: 'extrude', sketch: r.created, distance: 1, body: 'SVG' } });
near('SVG: área (retângulo + círculo) × 1 mm', vol('SVG'), 40 * 20 + Math.PI * 100, 1e-9);

// ---------------------------------------------------------------- OpenSCAD
const scad = `
largura = 30; furo = 8;
module suporte(w) {
  difference() {
    cube([w, 20, 10]);
    translate([w/2, 10, -1]) cylinder(h = 12, d = furo);
  }
}
suporte(largura);
for (i = [0:2]) translate([i * 12, 40, 0]) cylinder(r = 4, h = 5, $fn = 6);
translate([0, 70, 0]) linear_extrude(height = 3) difference() { square([10, 10]); translate([5, 5]) circle(r = 2); }
translate([90, 0, 0]) rotate_extrude() translate([10, 0]) square([2, 6]);
function dobro(x) = x * 2;
translate([0, -30, 0]) cube(dobro(5));
`;
r = await imp(W('peca.scad', scad));
ok('OpenSCAD vira recurso com variáveis', r.kind === 'OpenSCAD' && st.doc.features.at(-1).vars.largura === 30, JSON.stringify(st.doc.features.at(-1).vars));
const b = st.doc.features.at(-1).body;
const hex = 3 * (3 * Math.sqrt(3) / 2 * 16) * 5; // hexágonos $fn=6, r=4
const expected = 30 * 20 * 10 - Math.PI * 16 * 10 + hex + (100 - Math.PI * 4) * 3 + Math.PI * (144 - 100) * 6 + 1000;
near('OpenSCAD: volume exato (cilindros verdadeiros)', vol(b), expected, 1e-6);
// variável do script ligada a um parâmetro do documento
await st.run('set_parameter', { name: 'larg', expr: '50' });
await st.run('update_feature', { name: r.created, patch: { vars: { ...st.doc.features.at(-1).vars, largura: 'larg' } } });
near('OpenSCAD: variável dirigida por parâmetro', vol(b), expected + 20 * 20 * 10, 1e-6);

// hull 2D e 3D, mirror, intersection, list comprehension
const scad2 = `
pts = [for (a = [0:90:270]) [10*cos(a), 10*sin(a)]];
linear_extrude(2) polygon(pts);
translate([30,0,0]) mirror([1,0,0]) cube([5,5,5]);
translate([0,30,0]) intersection() { cube(10, center=true); sphere(6); }
translate([60,0,0]) linear_extrude(1) hull() { circle(2); translate([10,0]) circle(2); }
`;
r = await imp(W('extra.scad', scad2));
const b2 = st.doc.features.at(-1).body;
const sph6 = 4 / 3 * Math.PI * 216, cap = (h) => Math.PI * h * h * (3 * 6 - h) / 3; // esfera r6 cortada pelo cubo ±5 (6 calotas de altura 1)
near('OpenSCAD: compreensão/mirror/intersection/hull', vol(b2), 200 * 2 + 125 + (sph6 - 6 * cap(1)) + (Math.PI * 4 + 40) * 1, 2e-3);

// ---------------------------------------------------------------- malhas
const plyCube = `ply\nformat ascii 1.0\nelement vertex 8\nproperty float x\nproperty float y\nproperty float z\nelement face 6\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n10 0 0\n10 10 0\n0 10 0\n0 0 10\n10 0 10\n10 10 10\n0 10 10\n4 0 3 2 1\n4 4 5 6 7\n4 0 1 5 4\n4 1 2 6 5\n4 2 3 7 6\n4 3 0 4 7\n`;
r = await imp(W('cubo.ply', plyCube));
near('PLY: cubo 10 mm', Math.abs(vol(st.doc.features.at(-1).body)), 1000, 1e-6);
const offCube = 'OFF\n8 6 0\n0 0 0\n20 0 0\n20 20 0\n0 20 0\n0 0 20\n20 0 20\n20 20 20\n0 20 20\n4 0 3 2 1\n4 4 5 6 7\n4 0 1 5 4\n4 1 2 6 5\n4 2 3 7 6\n4 3 0 4 7\n';
r = await imp(W('cubo.off', offCube));
near('OFF: cubo 20 mm', Math.abs(vol(st.doc.features.at(-1).body)), 8000, 1e-6);
// 3MF e GLB gerados pelo próprio exportador
await st.run('add_feature', { feature: { type: 'box', width: 12, depth: 12, height: 12, body: 'Ref' } });
const e3 = await st.run('export', { format: '3mf', bodies: ['Ref'], file: path.join(dir, 'ref.3mf') });
r = await imp(e3.file);
near('3MF: caixa 12 mm', Math.abs(vol(st.doc.features.at(-1).body)), 1728, 1e-5);
const eg = await st.run('export', { format: 'glb', bodies: ['Ref'], file: path.join(dir, 'ref.glb') });
r = await imp(eg.file);
near('GLB: caixa 12 mm (metros → mm, Y → Z)', Math.abs(vol(st.doc.features.at(-1).body)), 1728, 1e-4);

// ---------------------------------------------------------------- B-rep e FreeCAD
r = await imp(W('bloco.brep', toBRep(box([0, 0, 0], [7, 8, 9]))));
near('BREP: bloco exato', vol(st.doc.features.at(-1).body), 504, 1e-12);
// projeto FreeCAD mínimo (zip com Document.xml, GuiDocument.xml e a forma em .brp)
const zipStore = (files) => {
  const parts = [], central = []; let off = 0;
  for (const [name, data] of Object.entries(files)) {
    const nb = Buffer.from(name), crc = zlib.crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nb.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, nb, data); central.push(ch, nb); off += 30 + nb.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
};
const docXml = '<Document><Objects Count="2"><Object type="Part::Box" name="Box"/><Object type="Sketcher::SketchObject" name="Sketch"/></Objects><ObjectData Count="2"><Object name="Box"><Properties><Property name="Label" type="App::PropertyString"><String value="Caixa FC"/></Property><Property name="Shape" type="Part::PropertyPartShape"><Part file="PartShape.brp"/></Property></Properties></Object><Object name="Sketch"><Properties><Property name="Label" type="App::PropertyString"><String value="Esboço"/></Property></Properties></Object></ObjectData></Document>';
const guiXml = '<Document><ViewProviderData Count="1"><ViewProvider name="Box"><Properties><Property name="Visibility" type="App::PropertyBool"><Bool value="true"/></Property></Properties></ViewProvider></ViewProviderData></Document>';
r = await imp(W('projeto.FCStd', zipStore({ 'Document.xml': Buffer.from(docXml), 'GuiDocument.xml': Buffer.from(guiXml), 'PartShape.brp': Buffer.from(toBRep(box([0, 0, 0], [10, 20, 30])), 'latin1') })));
near('FCStd: corpo com o rótulo do FreeCAD', vol('Caixa FC'), 6000, 1e-12);

// formato inválido / erro claro
const bad = await imp(W('quebrado.scad', 'cube([10,10,10]\n')).then(() => 'aceitou').catch((e) => e.message);
ok('erro de sintaxe do .scad com linha', /quebrado\.scad:\d+/.test(bad), bad);
ok('importação com erro não deixa recurso quebrado', !st.doc.status.some((s) => s.state === 'error'));

fs.rmSync(dir, { recursive: true, force: true });
console.log(fails ? `${fails} FALHA(S)` : 'TUDO OK');
process.exit(fails ? 1 : 0);
