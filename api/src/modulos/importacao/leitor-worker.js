// Roda num worker com memória limitada: o arquivo vem de fora.
import { parentPort, workerData } from 'node:worker_threads';
import { lerPlanilha, lerCsv } from './xlsx.js';

try {
  const buf = Buffer.from(workerData.buf);
  const ehZip = buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50;
  const linhas = ehZip ? lerPlanilha(buf, workerData.aba) : lerCsv(buf.toString('utf8'));
  parentPort.postMessage({ linhas: linhas.slice(0, 20000) });
} catch (e) {
  parentPort.postMessage({ erro: e.message });
}
