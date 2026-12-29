import os from 'node:os';
import path from 'node:path';
import { paths } from '../config.ts';

type OcrWorker = Awaited<
  ReturnType<typeof import('tesseract.js').createWorker>
>;

let workerPromise: Promise<OcrWorker> | null = null;

async function createOcrWorker(): Promise<OcrWorker> {
  const { createWorker } = await import('tesseract.js');
  try {
    return await createWorker(['eng', 'chi_tra'], 1, {
      langPath: paths.root,
      gzip: false,
      cachePath: path.join(os.tmpdir(), 'lobster-tesseract'),
    });
  } catch {
    // Keep English working if the Chinese model cannot be loaded.
    return createWorker('eng', 1, {
      langPath: paths.root,
      gzip: false,
      cachePath: path.join(os.tmpdir(), 'lobster-tesseract'),
    });
  }
}

async function getWorker(): Promise<OcrWorker> {
  if (!workerPromise) {
    workerPromise = createOcrWorker();
  }
  return workerPromise;
}

export async function tesseractOcr(imagePath: string): Promise<string> {
  const worker = await getWorker();
  const result = await worker.recognize(imagePath);
  return result.data.text ?? '';
}

export async function closeTesseract(): Promise<void> {
  if (!workerPromise) {
    return;
  }
  const worker = await workerPromise;
  workerPromise = null;
  await worker.terminate();
}
