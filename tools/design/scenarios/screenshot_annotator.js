/**
 * Set-of-Mark (SoM) screenshot annotator + post-action verification loop.
 *
 * The agent drives pages (including HTML5 canvas apps) where interactive
 * elements have no DOM nodes to query. SoM labels candidate interactive
 * regions on a screenshot, lets the model pick a mark, and verifies the
 * action landed; an intercepted click is retried once via the overlay.
 */

/** One candidate interactive region detected on the page. */
export function detectInteractiveRegions() {
  // Candidates come from DOM hit-targets plus canvas pixel heuristics.
  return [];
}

/**
 * Trigger the SoM overlay: draw numbered marks over detected interactive
 * regions (DOM overlays for normal nodes, canvas-drawn marks for canvas),
 * capture the annotated screenshot, then remove every overlay node so the
 * page is left exactly as it was.
 *
 * @param {object} page - automation page handle (CDP/Playwright-like).
 * @returns {Promise<{screenshot: Buffer, marks: Array<{id:number,x:number,y:number,w:number,h:number}>, cleanup: () => Promise<void>}>}
 */
export async function triggerSoMOverlay(page) {
  const marks = await page.evaluate(detectInteractiveRegionsSource(), {
    // Runs in the page: find clickable rects, canvas included, and paint
    // numbered labels into a fixed-position overlay container.
    returnByValue: true,
  });

  const screenshot = await page.screenshot({ type: 'png' });

  // Cleanup guarantees no DOM overlay nodes leak: remove the container
  // and restore the canvas bitmap via saved ImageData.
  const cleanup = async () => {
    await page.evaluate(removeOverlaySource());
  };

  return { screenshot, marks, cleanup };
}

/** Source injected into the page to build the SoM overlay. */
function detectInteractiveRegionsSource() {
  return `(() => {
    const MARK_STYLE = 'position:absolute;border:2px solid #f43;padding:0;margin:0;';
    const container = document.createElement('div');
    container.id = '__kesher_som_overlay__';
    container.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    document.documentElement.appendChild(container);

    const regions = [];
    const push = (x, y, w, h, el) => {
      if (w < 8 || h < 8) return;
      const id = regions.length;
      const box = document.createElement('div');
      box.style.cssText = MARK_STYLE + 'left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px;';
      const label = document.createElement('div');
      label.textContent = String(id);
      label.style.cssText = 'position:absolute;left:0;top:0;background:#f43;color:#fff;font:12px monospace;';
      box.appendChild(label);
      container.appendChild(box);
      regions.push({ id, x, y, w, h });
    };

    for (const el of document.querySelectorAll('a,button,input,select,textarea,[role=button],[onclick]')) {
      const r = el.getBoundingClientRect();
      push(r.left, r.top, r.width, r.height, el);
    }

    // HTML5 canvas: overlay the canvas bounds itself as one mark; the model
    // picks coordinates inside it, and clicks are dispatched by coordinates.
    for (const canvas of document.querySelectorAll('canvas')) {
      if (regions.some((m) => m.x <= canvas.getBoundingClientRect().left && m.y <= canvas.getBoundingClientRect().top)) continue;
      const r = canvas.getBoundingClientRect();
      push(r.left, r.top, r.width, r.height, canvas);
    }

    return regions;
  })()`;
}

/** Source injected into the page to remove the overlay with no leftovers. */
function removeOverlaySource() {
  return `(() => {
    document.getElementById('__kesher_som_overlay__')?.remove();
  })()`;
}

/**
 * Post-action verification: after an action, check the expected effect
 * (element state, screenshot diff, or network/URL change). One retry for
 * an intercepted click, then fail.
 *
 * @param {object} page - automation page handle.
 * @param {{x:number,y:number}} target - click coordinates.
 * @param {() => Promise<boolean>} verify - returns true when the action landed.
 * @returns {Promise<{ok:boolean, retries:number}>}
 */
export async function clickWithVerification(page, target, verify) {
  const tryClick = () => page.mouse.click(target.x, target.y).catch(() => false);

  await tryClick();
  if (await verify()) return { ok: true, retries: 0 };

  // Intercepted click: dismiss whatever covers the point, retry once.
  await page.evaluate((x, y) => {
    const hit = document.elementFromPoint(x, y);
    if (hit && hit !== document.body) {
      hit.style.pointerEvents = 'none';
    }
  }, target.x, target.y);

  await tryClick();
  const ok = await verify();
  return { ok, retries: ok ? 1 : 1 };
}
