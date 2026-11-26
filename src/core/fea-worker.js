// Executa a análise de elementos finitos fora da thread principal do servidor.
import { parentPort, workerData } from 'node:worker_threads';
import { solveFEA } from './fea.js';
try {
  const result = solveFEA(workerData);
  const transfer = [result.grid.solid.buffer, result.fields.vm.buffer, result.fields.u.buffer];
  parentPort.postMessage({ result }, transfer);
} catch (e) {
  parentPort.postMessage({ error: e.message || String(e) });
}
