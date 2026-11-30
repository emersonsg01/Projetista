// Interpretador da linguagem OpenSCAD (subconjunto amplo): variáveis, módulos, funções,
// for/if/let, listas por compreensão, include/use e os módulos nativos de sólidos, 2D,
// transformações, booleanas e extrusões. A geometria é feita por um "backend" (o kernel
// B-rep exato do Tesseract CAD), então cilindros e esferas saem exatos, não facetados.
import fs from 'node:fs';
import path from 'node:path';

// ----------------------------------------------------------------- léxico
const OPS = ['<=', '>=', '==', '!=', '&&', '||', '+', '-', '*', '/', '%', '^', '!', '<', '>', '?', ':', '=', '(', ')', '[', ']', '{', '}', ',', ';', '.', '#'];
function lex(src, file) {
  const t = [];
  let i = 0, line = 1;
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (src.startsWith('//', i)) { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (src.startsWith('/*', i)) { const e = src.indexOf('*/', i + 2); const chunk = src.slice(i, e < 0 ? src.length : e + 2); line += (chunk.match(/\n/g) || []).length; i = e < 0 ? src.length : e + 2; continue; }
    const prev = t.at(-1);
    if (c === '<' && prev && prev.type === 'id' && (prev.v === 'include' || prev.v === 'use')) {
      const e = src.indexOf('>', i);
      t.push({ type: 'path', v: src.slice(i + 1, e).trim(), line }); i = e + 1; continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1]))) {
      const m = src.slice(i).match(/^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/);
      t.push({ type: 'num', v: +m[0], line }); i += m[0].length; continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const m = src.slice(i).match(/^[$A-Za-z_][A-Za-z0-9_]*/);
      t.push({ type: 'id', v: m[0], line }); i += m[0].length; continue;
    }
    if (c === '"') {
      let s = '', j = i + 1;
      while (j < src.length && src[j] !== '"') { if (src[j] === '\\') { j++; s += { n: '\n', t: '\t', '"': '"', '\\': '\\' }[src[j]] ?? src[j]; } else s += src[j]; j++; }
      t.push({ type: 'str', v: s, line }); i = j + 1; continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new Error(`${path.basename(file)}:${line}: caractere inesperado '${c}'`);
    t.push({ type: 'op', v: op, line }); i += op.length;
  }
  t.push({ type: 'eof', line });
  return t;
}

// ----------------------------------------------------------------- sintaxe
function parse(src, file) {
  const T = lex(src, file);
  let p = 0;
  const peek = (o = 0) => T[p + o];
  const err = (msg) => { throw new Error(`${path.basename(file)}:${peek().line}: ${msg}`); };
  const isOp = (v, o = 0) => peek(o).type === 'op' && peek(o).v === v;
  const isId = (v, o = 0) => peek(o).type === 'id' && peek(o).v === v;
  const eat = (v) => { if (!isOp(v)) err(`esperava '${v}' e encontrou '${peek().v ?? 'fim do arquivo'}'`); return T[p++]; };
  const id = () => { if (peek().type !== 'id') err(`esperava um nome e encontrou '${peek().v}'`); return T[p++].v; };

  function params() {
    eat('(');
    const out = [];
    while (!isOp(')')) {
      const name = id();
      let def = null;
      if (isOp('=')) { p++; def = expr(); }
      out.push({ name, def });
      if (!isOp(')')) eat(',');
    }
    eat(')');
    return out;
  }
  function args() {
    eat('(');
    const out = [];
    while (!isOp(')')) {
      if (peek().type === 'id' && isOp('=', 1)) { const name = id(); p++; out.push({ name, e: expr() }); }
      else out.push({ name: null, e: expr() });
      if (!isOp(')')) eat(',');
    }
    eat(')');
    return out;
  }
  function assigns() {
    eat('(');
    const out = [];
    while (!isOp(')')) { const name = id(); let e = null; if (isOp('=')) { p++; e = expr(); } out.push({ name, e }); if (!isOp(')')) eat(','); }
    eat(')');
    return out;
  }
  function stmt() {
    const line = peek().line;
    if (isOp(';')) { p++; return null; }
    if (isOp('{')) { p++; const body = []; while (!isOp('}')) { const s = stmt(); if (s) body.push(s); } p++; return { k: 'block', body, line }; }
    if (isId('module')) { p++; const name = id(); const ps = params(); return { k: 'moddef', name, params: ps, body: stmt(), line }; }
    if (isId('function')) { p++; const name = id(); const ps = params(); eat('='); const e = expr(); eat(';'); return { k: 'fundef', name, params: ps, e, line }; }
    if (isId('include') || isId('use')) { const kind = T[p++].v; const file2 = T[p++].v; if (isOp(';')) p++; return { k: kind, file: file2, line }; }
    if (peek().type === 'id' && isOp('=', 1)) { const name = id(); p++; const e = expr(); eat(';'); return { k: 'assign', name, e, line }; }
    return inst();
  }
  function inst() {
    const line = peek().line;
    if (isOp('!') || isOp('#') || isOp('%') || isOp('*')) { const m = T[p++].v; const s = inst(); return m === '*' || m === '%' ? null : s; }
    if (isId('if')) {
      p++; eat('('); const c = expr(); eat(')');
      const a = stmt(); let b = null;
      if (isId('else')) { p++; b = stmt(); }
      return { k: 'if', c, a, b, line };
    }
    if (isId('for') || isId('intersection_for')) { const kind = T[p++].v; const vars = assigns(); return { k: kind === 'for' ? 'for' : 'ifor', vars, body: stmt(), line }; }
    if (isId('let')) { p++; const vars = assigns(); return { k: 'let', vars, body: stmt(), line }; }
    const name = id();
    const a = args();
    let child = null;
    if (isOp(';')) p++; else child = stmt();
    return { k: 'call', name, args: a, child, line };
  }
  // expressões (precedência do OpenSCAD)
  function expr() {
    if (isId('let')) { p++; const vars = assigns(); return { k: 'let', vars, e: expr() }; }
    if (isId('function')) { p++; const ps = params(); return { k: 'lambda', params: ps, e: expr() }; }
    if (isId('assert') || isId('echo')) { p++; args(); return expr(); }
    const c = or();
    if (isOp('?')) { p++; const a = expr(); eat(':'); const b = expr(); return { k: 'tern', c, a, b }; }
    return c;
  }
  const bin = (next, ops) => () => { let l = next(); while (peek().type === 'op' && ops.includes(peek().v)) { const op = T[p++].v; l = { k: 'bin', op, l, r: next() }; } return l; };
  function unary() {
    if (isOp('!') || isOp('-') || isOp('+')) { const op = T[p++].v; return { k: 'un', op, e: unary() }; }
    return pow();
  }
  function pow() { const b = postfix(); if (isOp('^')) { p++; return { k: 'bin', op: '^', l: b, r: unary() }; } return b; }
  const mul = bin(unary, ['*', '/', '%']);
  const add = bin(mul, ['+', '-']);
  const cmp = bin(add, ['<', '<=', '>', '>=']);
  const eq = bin(cmp, ['==', '!=']);
  const and = bin(eq, ['&&']);
  const or = bin(and, ['||']);
  function postfix() {
    let e = primary();
    for (;;) {
      if (isOp('(')) e = { k: 'fcall', f: e, args: args() };
      else if (isOp('[')) { p++; const i = expr(); eat(']'); e = { k: 'index', e, i }; }
      else if (isOp('.')) { p++; e = { k: 'member', e, m: id() }; }
      else return e;
    }
  }
  function genElem() {
    if (isId('for')) { p++; const vars = assigns(); return { k: 'gfor', vars, body: genElem() }; }
    if (isId('if')) { p++; eat('('); const c = expr(); eat(')'); const a = genElem(); let b = null; if (isId('else')) { p++; b = genElem(); } return { k: 'gif', c, a, b }; }
    if (isId('let')) { p++; const vars = assigns(); return { k: 'glet', vars, body: genElem() }; }
    if (isId('each')) { p++; return { k: 'each', e: expr() }; }
    if (isOp('(') && (isId('for', 1) || isId('if', 1) || isId('let', 1) || isId('each', 1))) { p++; const g = genElem(); eat(')'); return g; }
    return expr();
  }
  function primary() {
    const t = peek();
    if (t.type === 'num') { p++; return { k: 'num', v: t.v }; }
    if (t.type === 'str') { p++; return { k: 'str', v: t.v }; }
    if (isOp('(')) { p++; const e = expr(); eat(')'); return e; }
    if (isOp('[')) {
      p++;
      if (isOp(']')) { p++; return { k: 'vec', items: [] }; }
      const first = genElem();
      if (isOp(':')) { p++; const b = expr(); let c = null; if (isOp(':')) { p++; c = expr(); } eat(']'); return c ? { k: 'range', a: first, s: b, b: c } : { k: 'range', a: first, s: null, b }; }
      const items = [first];
      while (isOp(',')) { p++; if (isOp(']')) break; items.push(genElem()); }
      eat(']');
      return { k: 'vec', items };
    }
    if (t.type === 'id') {
      p++;
      if (t.v === 'true') return { k: 'num', v: true };
      if (t.v === 'false') return { k: 'num', v: false };
      if (t.v === 'undef') return { k: 'num', v: undefined };
      return { k: 'var', name: t.v };
    }
    err(`expressão inesperada '${t.v ?? 'fim do arquivo'}'`);
  }
  const body = [];
  while (peek().type !== 'eof') { const s = stmt(); if (s) body.push(s); }
  return body;
}

// ----------------------------------------------------------------- valores e funções nativas
const D2R = Math.PI / 180;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const toList = (v) => (Array.isArray(v) ? v : v && v.range ? rangeList(v.range) : []);
function rangeList([a, s, b]) { const out = []; if (s === 0 || !isNum(a) || !isNum(b) || !isNum(s)) return out; if (s > 0) for (let x = a; x <= b + 1e-12; x += s) out.push(x); else for (let x = a; x >= b - 1e-12; x += s) out.push(x); return out.length > 1e6 ? out.slice(0, 1e6) : out; }
const BUILTIN_FN = {
  sin: (x) => Math.sin(x * D2R), cos: (x) => Math.cos(x * D2R), tan: (x) => Math.tan(x * D2R),
  asin: (x) => Math.asin(x) / D2R, acos: (x) => Math.acos(x) / D2R, atan: (x) => Math.atan(x) / D2R, atan2: (y, x) => Math.atan2(y, x) / D2R,
  abs: Math.abs, sqrt: Math.sqrt, exp: Math.exp, ln: Math.log, log: (a, b) => (b === undefined ? Math.log10(a) : Math.log(b) / Math.log(a)),
  pow: Math.pow, floor: Math.floor, ceil: Math.ceil, round: Math.round, sign: Math.sign,
  min: (...a) => Math.min(...(a.length === 1 && Array.isArray(a[0]) ? a[0] : a)), max: (...a) => Math.max(...(a.length === 1 && Array.isArray(a[0]) ? a[0] : a)),
  len: (v) => (Array.isArray(v) || typeof v === 'string' ? v.length : undefined),
  concat: (...a) => a.flatMap((x) => (Array.isArray(x) ? x : [x])),
  norm: (v) => Math.hypot(...v), cross: (a, b) => (a.length === 2 ? a[0] * b[1] - a[1] * b[0] : [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]),
  str: (...a) => a.map(fmtVal).join(''), chr: (...a) => a.flat().map((c) => String.fromCodePoint(c)).join(''), ord: (s) => s.codePointAt(0),
  is_undef: (v) => v === undefined, is_num: isNum, is_bool: (v) => typeof v === 'boolean', is_string: (v) => typeof v === 'string', is_list: Array.isArray, is_function: (v) => typeof v === 'function',
  lookup: (k, tbl) => { if (k <= tbl[0][0]) return tbl[0][1]; for (let i = 1; i < tbl.length; i++) if (k <= tbl[i][0]) { const [a, va] = tbl[i - 1], [b, vb] = tbl[i]; return va + ((k - a) / (b - a)) * (vb - va); } return tbl.at(-1)[1]; },
  search: (m, s) => { const out = []; for (const x of Array.isArray(m) ? m : [m]) { const i = (Array.isArray(s) ? s : [...s]).findIndex((y) => (Array.isArray(y) ? y[0] : y) === x); if (i >= 0) out.push(i); } return out; },
  rands: (lo, hi, n, seed) => { let x = seed ?? 42; return Array.from({ length: n }, () => { x = (x * 16807) % 2147483647; return lo + ((x - 1) / 2147483646) * (hi - lo); }); },
  version: () => [2021, 1, 0], version_num: () => 20210100,
};
function fmtVal(v) { if (Array.isArray(v)) return `[${v.map(fmtVal).join(', ')}]`; if (v === undefined) return 'undef'; return String(v); }

function binop(op, a, b) {
  const arr = Array.isArray(a), brr = Array.isArray(b);
  switch (op) {
    case '+': if (arr && brr) return a.map((x, i) => binop('+', x, b[i])); return arr || brr ? undefined : a + b;
    case '-': if (arr && brr) return a.map((x, i) => binop('-', x, b[i])); return arr || brr ? undefined : a - b;
    case '*':
      if (arr && brr) {
        if (Array.isArray(a[0]) && Array.isArray(b[0])) return a.map((row) => b[0].map((_, j) => row.reduce((s, x, k) => s + x * b[k][j], 0))); // matriz × matriz
        if (Array.isArray(a[0])) return a.map((row) => row.reduce((s, x, k) => s + x * b[k], 0)); // matriz × vetor
        if (Array.isArray(b[0])) return b[0].map((_, j) => a.reduce((s, x, k) => s + x * b[k][j], 0));
        return a.reduce((s, x, i) => s + x * b[i], 0); // produto escalar
      }
      if (arr) return a.map((x) => binop('*', x, b));
      if (brr) return b.map((x) => binop('*', a, x));
      return a * b;
    case '/': if (arr && !brr) return a.map((x) => binop('/', x, b)); return a / b;
    case '%': return a % b;
    case '^': return Math.pow(a, b);
    case '<': return a < b; case '<=': return a <= b; case '>': return a > b; case '>=': return a >= b;
    case '==': return JSON.stringify(a) === JSON.stringify(b);
    case '!=': return JSON.stringify(a) !== JSON.stringify(b);
    default: return undefined;
  }
}

// ----------------------------------------------------------------- avaliação
class Scope {
  constructor(parent = null) { this.parent = parent; this.vars = new Map(); this.mods = new Map(); this.funs = new Map(); }
  get(n) { for (let s = this; s; s = s.parent) if (s.vars.has(n)) return s.vars.get(n); return undefined; }
  mod(n) { for (let s = this; s; s = s.parent) if (s.mods.has(n)) return s.mods.get(n); return null; }
  fun(n) { for (let s = this; s; s = s.parent) if (s.funs.has(n)) return s.funs.get(n); return null; }
}

/**
 * Executa um arquivo .scad e devolve a lista de sólidos de nível superior.
 * `G` é o backend geométrico (ver features.js: scadBackend).
 */
export function runScad(file, G, { vars = {}, warn = () => {} } = {}) {
  const loaded = new Set();
  const root = new Scope();
  // variáveis passadas pelo Tesseract CAD substituem as do script (como "openscad -D")
  const overrides = new Set(Object.keys(vars));
  for (const [k, v] of Object.entries(vars)) root.vars.set(k, v);
  for (const [k, v] of Object.entries({ $fn: 0, $fa: 12, $fs: 2, $t: 0, PI: Math.PI })) if (!root.vars.has(k)) root.vars.set(k, v);
  let steps = 0;
  const tick = () => { if (++steps > 5e6) throw new Error('O script OpenSCAD excedeu o limite de execução (laço infinito?)'); };

  function evalE(e, sc) {
    tick();
    switch (e.k) {
      case 'num': case 'str': return e.v;
      case 'var': return sc.get(e.name);
      case 'vec': { const out = []; for (const it of e.items) gen(it, sc, out); return out; }
      case 'range': { const a = evalE(e.a, sc), b = evalE(e.b, sc), s = e.s ? evalE(e.s, sc) : 1; return { range: e.s ? [a, s, b] : [a, 1, b] }; }
      case 'un': { const v = evalE(e.e, sc); return e.op === '!' ? !v : e.op === '-' ? (Array.isArray(v) ? binop('*', v, -1) : -v) : v; }
      case 'bin': {
        if (e.op === '&&') return !!evalE(e.l, sc) && !!evalE(e.r, sc);
        if (e.op === '||') return !!evalE(e.l, sc) || !!evalE(e.r, sc);
        return binop(e.op, evalE(e.l, sc), evalE(e.r, sc));
      }
      case 'tern': return evalE(e.c, sc) ? evalE(e.a, sc) : evalE(e.b, sc);
      case 'index': { const v = evalE(e.e, sc), i = evalE(e.i, sc); if (Array.isArray(v) || typeof v === 'string') return v[Math.floor(i)]; return undefined; }
      case 'member': { const v = evalE(e.e, sc); const i = { x: 0, y: 1, z: 2 }[e.m]; return Array.isArray(v) ? v[i] : undefined; }
      case 'let': { const s2 = new Scope(sc); for (const a of e.vars) s2.vars.set(a.name, a.e ? evalE(a.e, s2) : undefined); return evalE(e.e, s2); }
      case 'lambda': return makeFn(e.params, e.e, sc);
      case 'fcall': {
        let f = null;
        if (e.f.k === 'var') {
          const user = sc.fun(e.f.name);
          if (user) f = user;
          else if (typeof sc.get(e.f.name) === 'function') f = sc.get(e.f.name);
          else if (BUILTIN_FN[e.f.name]) { const a = e.args.map((x) => evalE(x.e, sc)); return BUILTIN_FN[e.f.name](...a); }
          else { warn(`função desconhecida: ${e.f.name}()`); return undefined; }
        } else f = evalE(e.f, sc);
        if (typeof f !== 'function') return undefined;
        return f(e.args.map((a) => ({ name: a.name, v: evalE(a.e, sc) })));
      }
      default: return undefined;
    }
  }
  function gen(g, sc, out) {
    switch (g.k) {
      case 'gfor': forEach(g.vars, sc, (s2) => gen(g.body, s2, out)); break;
      case 'gif': if (evalE(g.c, sc)) gen(g.a, sc, out); else if (g.b) gen(g.b, sc, out); break;
      case 'glet': { const s2 = new Scope(sc); for (const a of g.vars) s2.vars.set(a.name, a.e ? evalE(a.e, s2) : undefined); gen(g.body, s2, out); break; }
      case 'each': out.push(...toList(evalE(g.e, sc))); break;
      default: out.push(evalE(g, sc));
    }
  }
  function forEach(vars, sc, fn, i = 0, s = sc) {
    if (i === vars.length) return fn(s);
    const v = vars[i];
    const val = evalE(v.e, s);
    const items = Array.isArray(val) || val?.range ? toList(val) : typeof val === 'string' ? [...val] : val === undefined ? [] : [val];
    for (const x of items) { const s2 = new Scope(s); s2.vars.set(v.name, x); forEach(vars, sc, fn, i + 1, s2); }
  }
  function bind(params, args, defScope, s2) {
    let pos = 0;
    const named = new Map(args.filter((a) => a.name).map((a) => [a.name, a.v]));
    for (const p of params) {
      if (named.has(p.name)) s2.vars.set(p.name, named.get(p.name));
      else {
        while (pos < args.length && args[pos].name) pos++;
        if (pos < args.length) s2.vars.set(p.name, args[pos++].v);
        else s2.vars.set(p.name, p.def ? evalE(p.def, s2) : undefined);
      }
    }
    for (const [k, v] of named) if (k.startsWith('$')) s2.vars.set(k, v);
  }
  function makeFn(params, body, defScope) {
    return (args) => { const s2 = new Scope(defScope); bind(params, args, defScope, s2); return evalE(body, s2); };
  }

  /** Registra definições e executa as atribuições de um bloco (OpenSCAD: definições valem no bloco todo). */
  function prepare(body, sc, file) {
    const rest = [];
    for (const s of body) {
      if (s.k === 'moddef') sc.mods.set(s.name, { ...s, scope: sc });
      else if (s.k === 'fundef') sc.funs.set(s.name, makeFn(s.params, s.e, sc));
      else if (s.k === 'include' || s.k === 'use') {
        const f2 = resolveInclude(s.file, file);
        const ast = parse(fs.readFileSync(f2, 'utf8'), f2);
        if (s.k === 'use') { if (!loaded.has(f2)) { loaded.add(f2); for (const d of ast) if (d.k === 'moddef' || d.k === 'fundef') prepare([d], root, f2); } }
        else rest.push(...prepare(ast, sc, f2).map((x) => ({ ...x, file: f2 })));
      } else rest.push(s);
    }
    for (const s of rest) if (s.k === 'assign' && !(sc === root && overrides.has(s.name))) sc.vars.set(s.name, evalE(s.e, sc));
    return rest.filter((s) => s.k !== 'assign');
  }
  function resolveInclude(name, from) {
    const cands = [path.resolve(path.dirname(from), name)];
    const libs = (process.env.OPENSCADPATH || '').split(path.delimiter).filter(Boolean);
    libs.push(path.join(process.env.USERPROFILE || process.env.HOME || '', 'Documents', 'OpenSCAD', 'libraries'));
    for (const l of libs) cands.push(path.resolve(l, name));
    const hit = cands.find((c) => fs.existsSync(c));
    if (!hit) throw new Error(`include/use: arquivo não encontrado: ${name}`);
    return hit;
  }

  /** Executa instruções de geometria; devolve a lista de formas produzidas. */
  function exec(stmts, sc, children = null, file = mainFile) {
    const out = [];
    const body = prepare(stmts, sc, file);
    for (const s of body) out.push(...run(s, sc, children, s.file || file));
    return out;
  }
  function run(s, sc, children, file) {
    tick();
    switch (s.k) {
      case 'block': return exec(s.body, new Scope(sc), children, file);
      case 'if': return evalE(s.c, sc) ? execOne(s.a, sc, children, file) : s.b ? execOne(s.b, sc, children, file) : [];
      case 'for': { const out = []; forEach(s.vars, sc, (s2) => out.push(...execOne(s.body, s2, children, file))); return out; }
      case 'ifor': { const parts = []; forEach(s.vars, sc, (s2) => { const g = execOne(s.body, s2, children, file); if (g.length) parts.push(G.union(g)); }); return parts.length ? [G.intersection(parts)] : []; }
      case 'let': { const s2 = new Scope(sc); for (const a of s.vars) s2.vars.set(a.name, a.e ? evalE(a.e, s2) : undefined); return execOne(s.body, s2, children, file); }
      case 'call': return call(s, sc, children, file);
      default: return [];
    }
  }
  const execOne = (s, sc, children, file) => (s ? run(s, new Scope(sc), children, file) : []);

  function call(s, sc, children, file) {
    const where = `${path.basename(file)}:${s.line}`;
    // filhos avaliados no escopo de quem chama
    const kids = () => (s.child ? execOne(s.child, sc, children, file) : []);
    const user = sc.mod(s.name);
    if (user) {
      const s2 = new Scope(user.scope);
      for (const [k, v] of sc.vars) if (k.startsWith('$')) s2.vars.set(k, v);
      for (let p = sc.parent; p; p = p.parent) for (const [k, v] of p.vars) if (k.startsWith('$') && !s2.vars.has(k)) s2.vars.set(k, v);
      bind(user.params, s.args.map((a) => ({ name: a.name, v: evalE(a.e, sc) })), user.scope, s2);
      const childStmts = s.child ? (s.child.k === 'block' ? s.child.body : [s.child]) : [];
      s2.vars.set('$children', childStmts.length);
      const childCtx = { stmts: childStmts, scope: sc, children, file };
      return exec(user.body.k === 'block' ? user.body.body : [user.body], s2, childCtx, user.file || file);
    }
    const A = {};
    s.args.forEach((a, i) => { A[a.name ?? `#${i}`] = evalE(a.e, sc); });
    const arg = (name, pos, def) => (A[name] !== undefined ? A[name] : A[`#${pos}`] !== undefined ? A[`#${pos}`] : def);
    const fn = arg('$fn', 99, sc.get('$fn'));
    const vec3 = (v, def) => (Array.isArray(v) ? [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0] : isNum(v) ? [v, v, v] : def);
    const nonEmpty = (g) => g.filter(Boolean);
    try {
      switch (s.name) {
        case 'cube': { const sz = vec3(arg('size', 0, 1), [1, 1, 1]); return [G.cube(sz, !!arg('center', 1, false))]; }
        case 'sphere': { const d = arg('d', 99); return [G.sphere(d !== undefined ? d / 2 : arg('r', 0, 1), fn)]; }
        case 'cylinder': {
          const h = arg('h', 0, 1), d = arg('d', 99), r = d !== undefined ? d / 2 : arg('r', 99, 1);
          const d1 = arg('d1', 99), d2 = arg('d2', 99);
          const r1 = d1 !== undefined ? d1 / 2 : arg('r1', 1, r), r2 = d2 !== undefined ? d2 / 2 : arg('r2', 2, r);
          return [G.cylinder(h, r1, r2, !!arg('center', 3, false), fn)];
        }
        case 'polyhedron': return [G.polyhedron(arg('points', 0), arg('faces', 1) || arg('triangles', 1))];
        case 'square': { const sz = arg('size', 0, 1); return [G.square(Array.isArray(sz) ? sz : [sz, sz], !!arg('center', 1, false))]; }
        case 'circle': { const d = arg('d', 99); return [G.circle(d !== undefined ? d / 2 : arg('r', 0, 1), fn)]; }
        case 'polygon': return [G.polygon(arg('points', 0), arg('paths', 1))];
        case 'text': warn(`${where}: text() não é suportado (ignorado)`); return [];
        case 'translate': { const v = vec3(arg('v', 0), [0, 0, 0]); return kids().map((k) => G.transform(k, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, v[0], v[1], v[2], 1])); }
        case 'rotate': {
          const a = arg('a', 0, 0), v = arg('v', 1);
          let M;
          if (Array.isArray(a)) { const [x, y, z] = vec3(a, [0, 0, 0]); M = mul4(rotZ(z), mul4(rotY(y), rotX(x))); }
          else if (Array.isArray(v)) M = rotAxis(v, a);
          else M = rotZ(a);
          return kids().map((k) => G.transform(k, M));
        }
        case 'scale': { const v = vec3(arg('v', 0), [1, 1, 1]); return kids().map((k) => G.transform(k, [v[0], 0, 0, 0, 0, v[1], 0, 0, 0, 0, v[2], 0, 0, 0, 0, 1])); }
        case 'mirror': {
          const n = vec3(arg('v', 0), [1, 0, 0]), l = Math.hypot(...n) || 1, [x, y, z] = n.map((c) => c / l);
          const M = [1 - 2 * x * x, -2 * x * y, -2 * x * z, 0, -2 * x * y, 1 - 2 * y * y, -2 * y * z, 0, -2 * x * z, -2 * y * z, 1 - 2 * z * z, 0, 0, 0, 0, 1];
          return kids().map((k) => G.transform(k, M));
        }
        case 'multmatrix': {
          const m = arg('m', 0);
          const M = [0, 1, 2, 3].flatMap((c) => [0, 1, 2, 3].map((r) => (m[r] && m[r][c] !== undefined ? m[r][c] : r === c ? 1 : 0)));
          return kids().map((k) => G.transform(k, M));
        }
        case 'resize': { const ns = vec3(arg('newsize', 0), [0, 0, 0]); return kids().map((k) => G.resize(k, ns, arg('auto', 1, false))); }
        case 'color': { const c = arg('c', 0); return kids().map((k) => G.color(k, c, arg('alpha', 1, 1))); }
        case 'union': case 'group': case 'render': { const g = nonEmpty(kids()); return g.length ? [G.union(g)] : []; }
        case 'difference': {
          const stmts = s.child ? (s.child.k === 'block' ? s.child.body : [s.child]) : [];
          const s2 = new Scope(sc);
          const body = prepare(stmts, s2, file);
          const parts = body.map((st) => nonEmpty(run(st, s2, children, st.file || file))).filter((g) => g.length);
          if (!parts.length) return [];
          const base = G.union(parts[0]), tools = parts.slice(1).flat();
          return [tools.length ? G.difference(base, tools) : base];
        }
        case 'intersection': {
          const stmts = s.child ? (s.child.k === 'block' ? s.child.body : [s.child]) : [];
          const s2 = new Scope(sc);
          const body = prepare(stmts, s2, file);
          const parts = body.map((st) => nonEmpty(run(st, s2, children, st.file || file))).filter((g) => g.length).map((g) => G.union(g));
          return parts.length ? [G.intersection(parts)] : [];
        }
        case 'hull': { const g = nonEmpty(kids()); return g.length ? [G.hull(g)] : []; }
        case 'minkowski': { const g = nonEmpty(kids()); warn(`${where}: minkowski() não é suportado — usado só o primeiro objeto`); return g.length ? [g[0]] : []; }
        case 'linear_extrude': {
          const g = nonEmpty(kids());
          const sc2 = arg('scale', 99, 1);
          return g.length ? [G.linearExtrude(G.union(g), arg('height', 0, 100), !!arg('center', 1, false), arg('twist', 99, 0), Array.isArray(sc2) ? sc2 : [sc2, sc2])] : [];
        }
        case 'rotate_extrude': { const g = nonEmpty(kids()); return g.length ? [G.rotateExtrude(G.union(g), arg('angle', 99, 360))] : []; }
        case 'offset': { const g = nonEmpty(kids()); const r = arg('r', 0), delta = arg('delta', 99); return g.length ? [G.offset(G.union(g), r !== undefined ? r : delta ?? 1, r !== undefined ? 'round' : arg('chamfer', 99, false) ? 'chamfer' : 'miter')] : []; }
        case 'projection': warn(`${where}: projection() não é suportado (ignorado)`); return [];
        case 'import': { const f = arg('file', 0); return f ? [G.importFile(path.resolve(path.dirname(file), f))] : []; }
        case 'surface': warn(`${where}: surface() não é suportado (ignorado)`); return [];
        case 'children': {
          if (!children) return [];
          const idx = arg('index', 0);
          const sel = idx === undefined ? children.stmts : (Array.isArray(idx) || idx?.range ? toList(idx) : [idx]).map((i) => children.stmts[i]).filter(Boolean);
          return exec(sel, new Scope(children.scope), children.children, children.file);
        }
        case 'echo': warn(`ECHO: ${s.args.map((a) => (a.name ? `${a.name} = ` : '') + fmtVal(evalE(a.e, sc))).join(', ')}`); return [];
        case 'assert': if (!evalE(s.args[0].e, sc)) throw new Error(`assert falhou${s.args[1] ? `: ${evalE(s.args[1].e, sc)}` : ''}`); return kids();
        default: warn(`${where}: módulo desconhecido ${s.name}() (ignorado)`); return [];
      }
    } catch (e) {
      if (/^[^:]+\.scad:\d+/.test(e.message)) throw e;
      throw new Error(`${where}: ${s.name}(): ${e.message}`);
    }
  }

  const mainFile = path.resolve(file);
  const ast = parse(fs.readFileSync(mainFile, 'utf8'), mainFile);
  return exec(ast, root, null, mainFile).filter(Boolean);
}

// ----------------------------------------------------------------- matrizes 4×4 (coluna-major)
export function mul4(a, b) {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
const rotX = (d) => { const c = Math.cos(d * D2R), s = Math.sin(d * D2R); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; };
const rotY = (d) => { const c = Math.cos(d * D2R), s = Math.sin(d * D2R); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; };
const rotZ = (d) => { const c = Math.cos(d * D2R), s = Math.sin(d * D2R); return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; };
function rotAxis(v, d) {
  const l = Math.hypot(...v) || 1, [x, y, z] = v.map((c) => c / l), c = Math.cos(d * D2R), s = Math.sin(d * D2R), t = 1 - c;
  return [t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0, t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0, 0, 0, 0, 1];
}

/** Variáveis numéricas de nível superior do script (o "personalizador" do OpenSCAD). */
export function scadVariables(file) {
  const ast = parse(fs.readFileSync(file, 'utf8'), file);
  const out = [];
  for (const s of ast) {
    if (s.k !== 'assign' || s.name.startsWith('$')) continue;
    const e = s.e.k === 'un' && s.e.op === '-' && s.e.e.k === 'num' ? { v: -s.e.e.v } : s.e.k === 'num' ? s.e : null;
    if (e && typeof e.v === 'number') out.push({ name: s.name, value: e.v });
  }
  return out;
}
