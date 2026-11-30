// Biblioteca de materiais: densidade (g/cm³), cor padrão, preço aproximado (R$/kg) e, para a
// análise de tensão, módulo de elasticidade E (MPa), coeficiente de Poisson ν e tensão de
// escoamento (MPa; para frágeis — concreto, vidro, MDF — a resistência à tração usada no projeto).
export const MATERIALS = {
  'PLA': { density: 1.24, color: '#7A96B8', pricePerKg: 120, kind: 'polímero (impressão 3D)', E: 3500, nu: 0.36, yield: 50 },
  'PETG': { density: 1.27, color: '#9DB4D1', pricePerKg: 130, kind: 'polímero (impressão 3D)', E: 2100, nu: 0.38, yield: 50 },
  'ABS': { density: 1.04, color: '#e0e0e0', pricePerKg: 110, kind: 'polímero (impressão 3D)', E: 2200, nu: 0.35, yield: 40 },
  'ASA': { density: 1.07, color: '#d8d8d8', pricePerKg: 150, kind: 'polímero (impressão 3D)', E: 2000, nu: 0.35, yield: 45 },
  'TPU': { density: 1.21, color: '#333333', pricePerKg: 180, kind: 'elastômero (impressão 3D)', E: 26, nu: 0.48, yield: 8 },
  'Nylon PA12': { density: 1.01, color: '#f2efe6', pricePerKg: 350, kind: 'polímero', E: 1700, nu: 0.4, yield: 48 },
  'Resina': { density: 1.18, color: '#9aa5b1', pricePerKg: 250, kind: 'fotopolímero (SLA)', E: 2800, nu: 0.38, yield: 55 },
  'Aço 1020': { density: 7.87, color: '#8c9196', pricePerKg: 12, kind: 'metal', E: 205000, nu: 0.29, yield: 350 },
  'Aço Inox 304': { density: 8.0, color: '#b4b9be', pricePerKg: 35, kind: 'metal', E: 193000, nu: 0.29, yield: 215 },
  'Alumínio 6061': { density: 2.7, color: '#c3c8cd', pricePerKg: 40, kind: 'metal', E: 69000, nu: 0.33, yield: 276 },
  'Latão': { density: 8.5, color: '#c9a64a', pricePerKg: 60, kind: 'metal', E: 100000, nu: 0.34, yield: 200 },
  'Cobre': { density: 8.96, color: '#c27a4a', pricePerKg: 70, kind: 'metal', E: 117000, nu: 0.34, yield: 70 },
  'Titânio Ti6Al4V': { density: 4.43, color: '#8f8f9a', pricePerKg: 400, kind: 'metal', E: 114000, nu: 0.34, yield: 880 },
  'Madeira (Pinus)': { density: 0.5, color: '#c8a06a', pricePerKg: 8, kind: 'madeira', E: 9000, nu: 0.3, yield: 40 },
  'MDF': { density: 0.75, color: '#b08a5a', pricePerKg: 6, kind: 'madeira', E: 3500, nu: 0.25, yield: 15 },
  'Concreto': { density: 2.4, color: '#a0a0a0', pricePerKg: 0.5, kind: 'construção', E: 30000, nu: 0.2, yield: 3 },
  'Vidro': { density: 2.5, color: '#bfe3ef', pricePerKg: 15, kind: 'cerâmico', E: 70000, nu: 0.22, yield: 40 },
};

export const DEFAULT_MATERIAL = 'PLA';

// cores automáticas dos corpos: tons da paleta Dusty Blue Suede (Tesseract Studio)
const PALETTE = ['#7A96B8', '#425C7A', '#A9BCD3', '#344A64', '#9DB4D1', '#6F8AAD', '#C9D6E5', '#2E4058'];
export function paletteColor(i) { return PALETTE[i % PALETTE.length]; }
