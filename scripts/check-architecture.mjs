import fs from 'node:fs';
import path from 'node:path';

const SRC_ROOT = path.resolve('src-ts');
const LAYER_RANK = {
  types: 0,
  core: 1,
  workers: 2,
  data: 3,
  ui: 4,
  features: 5,
  main: 6,
};

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

function getLayer(filePath) {
  const rel = path.relative(SRC_ROOT, filePath).replace(/\\/g, '/');
  const first = rel.split('/')[0];
  if (first === 'main.ts') return 'main';
  return first in LAYER_RANK ? first : 'main';
}

const files = walk(SRC_ROOT);
const graph = new Map();
const violations = [];

for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  const fromLayer = getLayer(file);
  const deps = [];
  const importRe = /from\s+['"](\.[^'"]+)['"]/g;
  let m;
  while ((m = importRe.exec(src)) !== null) {
    let target = path.resolve(path.dirname(file), m[1]);
    if (target.endsWith('.js')) target = target.slice(0, -3) + '.ts';
    else if (!target.endsWith('.ts')) target += '.ts';
    if (fs.existsSync(target)) {
      deps.push(target);
      const toLayer = getLayer(target);
      if (LAYER_RANK[toLayer] > LAYER_RANK[fromLayer]) {
        violations.push(
          `DAG layer violation: ${path.relative(SRC_ROOT, file)} (${fromLayer}) -> ${path.relative(SRC_ROOT, target)} (${toLayer})`,
        );
      }
    }
  }
  graph.set(file, deps);
}

// Cycle detection (DFS)
const state = new Map(); // 0=unvisited, 1=visiting, 2=done
function dfs(node, stack) {
  state.set(node, 1);
  for (const next of graph.get(node) ?? []) {
    if (state.get(next) === 1) {
      violations.push(`Circular dependency detected: ${[...stack, next].map((p) => path.relative(SRC_ROOT, p)).join(' -> ')}`);
    } else if (!state.get(next)) {
      dfs(next, [...stack, next]);
    }
  }
  state.set(node, 2);
}

for (const file of files) {
  if (!state.get(file)) dfs(file, [file]);
}

if (violations.length > 0) {
  console.error('ARCHITECTURE CHECK FAILED:\n' + violations.join('\n'));
  process.exit(1);
}
console.log(`ARCHITECTURE CHECK PASSED: ${files.length} TS modules verified, 0 layer violations, 0 cycles.`);
