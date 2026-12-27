import assert from 'node:assert/strict';
import test from 'node:test';
import { runStandardsAudit } from '../scripts/check-standards.mjs';
import { LUCIDE_ICONS } from '../public/assets/lucide-icons.js';
import { startTestServer } from './helpers.js';

test('repository passes static security and style standards audit', async () => {
  const violations = await runStandardsAudit();
  assert.deepEqual(violations, [], `Standards violations found:\n${violations.join('\n')}`);
});

test('vendored Lucide icons are arrays of [tag, attrs] tuples', () => {
  const names = Object.keys(LUCIDE_ICONS);
  assert.ok(names.length >= 30, `expected at least 30 vendored icons, got ${names.length}`);
  for (const name of names) {
    const shapes = LUCIDE_ICONS[name];
    assert.ok(Array.isArray(shapes) && shapes.length > 0, `icon ${name} must be a non-empty array`);
    for (const entry of shapes) {
      assert.ok(Array.isArray(entry), `icon ${name} entry must be an array`);
      const [tag, attrs] = entry;
      assert.equal(typeof tag, 'string', `icon ${name} tag must be a string`);
      assert.equal(typeof attrs, 'object', `icon ${name} attrs must be an object`);
      assert.notEqual(attrs, null, `icon ${name} attrs must not be null`);
      assert.ok(!Array.isArray(attrs), `icon ${name} attrs must not be an array`);
    }
  }
});

test('server serves strict CSP headers on index and API health', async () => {
  const srv = await startTestServer();
  try {
    const htmlRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get('content-security-policy') || '';
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /object-src 'none'/);
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(htmlRes.headers.get('x-frame-options'), 'DENY');
    const html = await htmlRes.text();
    assert.ok(!html.includes('__ASSET_HASH__'), 'ASSET_HASH placeholder should be replaced');
    assert.ok(html.includes('Media Local Suite'));

    const match = html.match(/\/assets\/([a-f0-9]+|dev)\/app\.js/);
    assert.ok(match, 'index.html must load app.js from versioned /assets/<hash>/ path');
    const assetHash = match[1];

    const versionedRegRes = await fetch(`${srv.baseUrl}/assets/${assetHash}/tools/registry.js`);
    assert.equal(versionedRegRes.status, 200);
    assert.match(versionedRegRes.headers.get('cache-control') || '', /immutable/);
    const versionedRegText = await versionedRegRes.text();
    assert.ok(versionedRegText.includes('export const VISIBLE_TOOLS'));

    const fallbackRegRes = await fetch(`${srv.baseUrl}/assets/tools/registry.js`);
    assert.equal(fallbackRegRes.status, 200);
    assert.match(fallbackRegRes.headers.get('cache-control') || '', /no-cache/);

    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.capabilities.ffmpeg.available, true);
    assert.equal(health.capabilities.ffprobe.available, true);
    assert.equal(health.limits.videoConcurrency, 1);
    assert.equal(health.limits.mediaConcurrency, 2);
  } finally {
    await srv.close();
  }
});
