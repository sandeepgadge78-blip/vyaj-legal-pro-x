import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolvePdfWorkerUrl } from '../.build-test/workers/pdf-ocr.worker.js';
import {
  RouteStack,
  registerModalBack,
  handleTopModalPop,
  getOpenModalCount,
} from '../.build-test/ui/nav-history.js';

test('PDF.js worker file exists and resolves same-origin URL in browser', () => {
  assert.ok(fs.existsSync('public/pdfjs/pdf.worker.min.mjs'), 'public/pdfjs/pdf.worker.min.mjs missing');
  const url = resolvePdfWorkerUrl('https://5173-cs-asia.cloudshell.dev/?authuser=0');
  assert.equal(url, 'https://5173-cs-asia.cloudshell.dev/pdfjs/pdf.worker.min.mjs');
  assert.equal(resolvePdfWorkerUrl(''), null);
});

test('RouteStack and modal back interceptor step back cleanly across full app', () => {
  const stack = new RouteStack({ kind: 'dashboard' });
  assert.equal(stack.canGoBack(), false);
  stack.push({ kind: 'case', caseId: 'c1' });
  stack.push({ kind: 'reports', caseId: 'c1' });
  assert.equal(stack.depth(), 3);
  assert.deepEqual(stack.pop(), { kind: 'case', caseId: 'c1' });
  assert.deepEqual(stack.pop(), { kind: 'dashboard' });
  assert.equal(stack.canGoBack(), false);

  let closed = false;
  registerModalBack('pdf-1', () => { closed = true; });
  assert.equal(getOpenModalCount(), 1);
  assert.equal(handleTopModalPop(), true);
  assert.equal(closed, true);
  assert.equal(getOpenModalCount(), 0);
});
