'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const bindingBase = require('@surea11y/binding-base');
const { buildDriver } = require('./driver');
const { A11yCoreBuilder } = require('../src/index.js');

const SLOT = '__surea11yEngine';
const PAGE = '<html lang="en"><head><title>t</title></head><body><main><img src="x.png"><button></button></main></body></html>';
const dataUrl = (html) => 'data:text/html,' + encodeURIComponent(html);
const failIds = (results) => results.checksResults.filter((r) => r.outcome === 'fail').map((r) => r.ruleId).sort();
const skip = typeof bindingBase.createEngineDelivery === 'function' ? false : 'needs @surea11y/binding-base 1.9 or later';

// A local page served with a CSP that forbids eval.
function serveWithCsp() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "default-src 'self'; script-src 'self'" });
    res.end(PAGE);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function withSession(fn) {
  const driver = await buildDriver();
  try {
    await fn({
      go: (url) => driver.get(url),
      run: (f, arg) => driver.executeScript(f, arg),
      scan: (configure = (b) => b) => configure(new A11yCoreBuilder({ driver })).analyze()
    });
  } finally {
    await driver.quit();
  }
}

test('a second scan in the same document reuses the engine the first one left', { skip }, async () => {
  await withSession(async (s) => {
    await s.go(dataUrl(PAGE));
    const first = await s.scan();
    await s.run((slot) => { window[slot].mark = 'kept'; }, SLOT);
    const second = await s.scan();
    assert.strictEqual(await s.run((slot) => window[slot].mark, SLOT), 'kept');
    assert.deepStrictEqual(failIds(second), failIds(first));
    assert.ok(failIds(first).includes('img-alt-present'));
  });
});

test('a navigation loads the engine again', { skip }, async () => {
  await withSession(async (s) => {
    await s.go(dataUrl(PAGE));
    await s.scan();
    await s.go(dataUrl(PAGE.replace('<button></button>', '')));
    assert.strictEqual(await s.run((slot) => slot in window, SLOT), false);
    const results = await s.scan();
    assert.ok(!failIds(results).includes('button-name-present'));
    assert.ok(failIds(results).includes('img-alt-present'));
  });
});

test('an engine error keeps its code once the engine is cached', { skip }, async () => {
  await withSession(async (s) => {
    await s.go(dataUrl(PAGE));
    await s.scan();
    await assert.rejects(s.scan((b) => b.withRules(['img-alt-presnet'])), (err) => err.code === 'INVALID_RUN_ONLY');
  });
});

test('a page whose CSP forbids eval is scanned', async () => {
  const server = await serveWithCsp();
  try {
    await withSession(async (s) => {
      await s.go('http://127.0.0.1:' + server.address().port + '/');
      const first = await s.scan();
      const second = await s.scan();
      assert.ok(failIds(first).includes('img-alt-present'));
      assert.deepStrictEqual(failIds(second), failIds(first));
    });
  } finally {
    server.close();
  }
});


let ruleOutcomes = null;
try {
  ruleOutcomes = require('@surea11y/core/rule-outcomes');
} catch (e) {
  ruleOutcomes = null;
}
const skipGate = ruleOutcomes && typeof require('@surea11y/binding-base').A11yCoreBuilderBase.prototype.failGate === 'function'
  ? false
  : 'needs @surea11y/core 1.19 and @surea11y/binding-base 1.9 or later';
const GATE_PAGE = '<html lang="en"><head><title>t</title></head><body><main><img src="x.png"><button></button><input type="text"><a href="#"></a><div role="button">x</div><table><tr><td>1</td></tr></table><h3>h</h3><p style="color:#aaa;background:#fff">grey</p></main></body></html>';
const gateFails = (results) => results.checksResults.filter((r) => r.outcome === 'fail').map((r) => [r.ruleId, r.occurrences.length]).sort();

test('failGate(): the same fails as a full scan, with fewer rules run', { skip: skipGate }, async () => {
  await withSession(async (s) => {
    await s.go(dataUrl(GATE_PAGE));
    const full = await s.scan();
    const gated = await s.scan((b) => b.failGate());
    assert.deepStrictEqual(gateFails(gated), gateFails(full));
    assert.ok(gateFails(full).length > 0);
    assert.ok(gated.checksResults.length < full.checksResults.length);
  });
});
