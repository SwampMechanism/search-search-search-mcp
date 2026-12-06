import { parentPort, workerData } from 'node:worker_threads';
import { analyzeGraphProjection } from './graphSidecar.js';
const input = workerData;
parentPort?.postMessage(analyzeGraphProjection(input.projection, input.options));
