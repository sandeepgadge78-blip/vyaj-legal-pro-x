import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('PWA manifest, 192/512 PNG icons & offline Service Worker meet Chrome installability criteria', () => {
  const manifest = JSON.parse(fs.readFileSync('public/manifest.json', 'utf8'));
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');

  const has192 = manifest.icons.some((i) => i.sizes === '192x192' && i.type === 'image/png');
  const has512 = manifest.icons.some((i) => i.sizes === '512x512' && i.type === 'image/png');
  assert.ok(has192, 'Missing 192x192 PNG icon in manifest.json');
  assert.ok(has512, 'Missing 512x512 PNG icon in manifest.json');

  for (const rel of ['public/icons/icon-192.png', 'public/icons/icon-512.png', 'public/icons/icon-maskable-512.png']) {
    const buf = fs.readFileSync(rel);
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${rel} is not a valid PNG`);
  }

  const sw = fs.readFileSync('public/sw.js', 'utf8');
  assert.ok(sw.includes("addEventListener('fetch'"), 'sw.js missing fetch handler');
});
