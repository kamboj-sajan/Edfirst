/**
 * Copies the pdf.js worker into `public/` so the PDF viewer loads it from this
 * origin rather than a CDN. Keeping it local means the viewer still works
 * offline and under a strict content-security policy.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

async function main() {
  // The legacy worker first: it pairs with the legacy viewer build, which is
  // what the app loads so that browsers without the newest built-ins still work.
  const candidates = [
    'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
    'pdfjs-dist/legacy/build/pdf.worker.mjs',
    'pdfjs-dist/build/pdf.worker.min.mjs',
  ];

  let source;
  for (const candidate of candidates) {
    try {
      source = require.resolve(candidate);
      break;
    } catch {
      // Try the next candidate path.
    }
  }

  if (!source) {
    console.warn('[edfirst] pdf.js worker not found; the PDF viewer will fall back to the browser viewer.');
    return;
  }

  const target = path.join(process.cwd(), 'public', 'pdf.worker.min.mjs');
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(source, target);
  console.log(`[edfirst] pdf.js worker copied from ${path.basename(source)}`);
}

main().catch((error) => {
  console.warn('[edfirst] could not copy the pdf.js worker:', error.message);
});
