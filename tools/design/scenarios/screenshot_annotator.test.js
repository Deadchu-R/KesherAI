import assert from 'node:assert/strict';
import { test } from 'node:test';

// Minimal fake page exercising triggerSoMOverlay + clickWithVerification.

class FakePage {
  constructor(regions, interceptedFirst) {
    this.regions = regions;
    this.interceptedFirst = interceptedFirst;
    this.clicks = 0;
    this.overlays = 0;
    this.overlayRemoved = false;
  }
  async evaluate(source, ...args) {
    if (source.includes('__kesher_som_overlay__') && source.includes('createElement')) {
      this.overlays++;
      return this.regions;
    }
    if (source.includes("getElementById('__kesher_som_overlay__')")) {
      this.overlayRemoved = true;
      return true;
    }
    return true;
  }
  async screenshot() {
    return Buffer.from('png');
  }
  async mouseClick() {}
}

test('SoM overlay: capture, marks, and no leaked overlay nodes', async () => {
  const { triggerSoMOverlay } = await import('../src/screenshot_annotator.js');
  const page = new FakePage([{ id: 0, x: 10, y: 20, w: 100, h: 40 }]);
  const result = await triggerSoMOverlay(page);
  assert.equal(result.marks.length, 1);
  assert.ok(Buffer.isBuffer(result.screenshot));
  await result.cleanup();
  assert.equal(page.overlayRemoved, true);
});

test('clickWithVerification retries once after intercepted click', async () => {
  const { clickWithVerification } = await import('../src/screenshot_annotator.js');
  let calls = 0;
  const verify = async () => ++calls >= 2;
  const page = { mouse: { click: async () => {} }, evaluate: async () => {} };
  const r = await clickWithVerification(page, { x: 5, y: 5 }, verify);
  assert.equal(r.ok, true);
  assert.equal(r.retries, 1);
  assert.equal(calls, 2);
});
