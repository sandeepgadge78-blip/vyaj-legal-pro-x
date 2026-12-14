import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve('dist/assets');
if (!fs.existsSync(distDir)) {
  console.error('dist/assets missing — run npm run build first');
  process.exit(1);
}

let initialJsBytes = 0;
let lazyBytes = 0;
for (const file of fs.readdirSync(distDir)) {
  const size = fs.statSync(path.join(distDir, file)).size;
  if (file.startsWith('lazy-') || file.includes('worker')) lazyBytes += size;
  else if (file.endsWith('.js') || file.endsWith('.css')) initialJsBytes += size;
}

const wasmSize = fs.statSync(path.resolve('dist/wasm/legal_engine.wasm')).size;
const totalInitial = initialJsBytes + wasmSize;
const MAX_INITIAL = 1.5 * 1024 * 1024; // 1.5 MiB strict budget (half of 3 MiB cap)

console.log(`Initial Load Bundle (JS+CSS+WASM): ${(totalInitial / 1024).toFixed(1)} KB (Limit: 1536 KB)`);
console.log(`Lazy On-Demand Chunks (PDF/OCR Workers): ${(lazyBytes / 1024).toFixed(1)} KB`);

if (totalInitial > MAX_INITIAL) {
  console.error('PERF BUDGET FAILED: Initial bundle exceeds 1.5 MiB!');
  process.exit(1);
}
console.log('PERF BUDGET PASSED.');
