import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const targetDir = path.resolve(process.env.CARGO_TARGET_DIR ?? 'crates/legal-engine/target');
execFileSync('cargo', [
  'build',
  '--manifest-path', 'crates/legal-engine/Cargo.toml',
  '--target', 'wasm32-unknown-unknown',
  '--target-dir', targetDir,
  '--release',
], { stdio: 'inherit' });

const wasmPath = path.join(targetDir, 'wasm32-unknown-unknown', 'release', 'legal_engine.wasm');
const outputPath = path.resolve('public/wasm/legal_engine.wasm');
if (!fs.existsSync(wasmPath)) {
  throw new Error(`WASM build completed without producing ${wasmPath}`);
}
fs.copyFileSync(wasmPath, outputPath);
