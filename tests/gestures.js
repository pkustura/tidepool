async page => {
  // Input gestures on the canvas. Stir is a toggle (off by default):
  //  - off: one finger and mouse drag pan; shift-drag stirs.
  //  - on: one finger and mouse drag stir; shift-drag pans.
  // Two fingers always pan and pinch-zoom; the wheel always zooms. Run with:
  //   playwright-cli run-code --filename=tests/gestures.js
  await page.goto('http://localhost:8934/index.html');
  await page.waitForFunction(() => window.__sim && window.__sim.camera);
  await page.evaluate(() => window.__sim.ready);   // wait for startup auto-size

  const res = await page.evaluate(() => {
    const sim = window.__sim;
    const cam = sim.camera, ptr = sim.pointer;
    sim.state.paused = true;
    const canvas = document.getElementById('canvasLayer');
    const r = canvas.getBoundingClientRect();
    const W = r.width, H = r.height;
    const out = {};
    const checks = [];
    const check = (name, ok, info) => { checks.push({ name, ok: !!ok }); if (!ok) out[name] = info; };
    const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

    const fire = (target, type, pointerType, id, sx, sy, extra = {}) => {
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerType, pointerId: id,
        clientX: r.left + sx, clientY: r.top + sy, ...extra
      }));
    };
    const worldOf = (sx, sy) => ({ x: cam.cx + (sx - W/2)/cam.zoom, y: cam.cy + (sy - H/2)/cam.zoom });
    const reset = () => {
      cam.cx = 800; cam.cy = 800; cam.zoom = 1;
      ptr.active = false;
    };

    check('stir off by default', sim.state.stirEnabled === false, { stirEnabled: sim.state.stirEnabled });

    // --- stir OFF: one finger pans ---
    reset();
    let cx0 = cam.cx, cy0 = cam.cy, z0 = cam.zoom;
    fire(canvas, 'pointerdown', 'touch', 7, 300, 250);
    check('stir off: touch no stir', !ptr.active, { active: ptr.active });
    fire(canvas, 'pointermove', 'touch', 7, 340, 280);
    check('stir off: one finger pans x', near(cam.cx, cx0 - 40/z0), { cx: cam.cx, want: cx0 - 40/z0 });
    check('stir off: one finger pans y', near(cam.cy, cy0 - 30/z0), { cy: cam.cy, want: cy0 - 30/z0 });
    fire(canvas, 'pointerup', 'touch', 7, 340, 280);

    // --- stir ON for the touch section below ---
    sim.state.stirEnabled = true;

    // --- touch: one finger stirs ---
    reset();
    let w = worldOf(300, 250);
    fire(canvas, 'pointerdown', 'touch', 1, 300, 250);
    check('stir on down', ptr.active && near(ptr.x, w.x) && near(ptr.y, w.y), { active: ptr.active, x: ptr.x, y: ptr.y, w });
    w = worldOf(340, 280);
    fire(canvas, 'pointermove', 'touch', 1, 340, 280);
    check('stir follows move', ptr.active && near(ptr.x, w.x) && near(ptr.y, w.y), { x: ptr.x, y: ptr.y, w });

    // --- second finger turns stir off ---
    fire(canvas, 'pointerdown', 'touch', 2, 440, 280);
    check('second finger stops stir', !ptr.active, { active: ptr.active });

    // --- two-finger pan ---
    cx0 = cam.cx; cy0 = cam.cy; z0 = cam.zoom;
    fire(canvas, 'pointermove', 'touch', 1, 370, 310);
    fire(canvas, 'pointermove', 'touch', 2, 470, 310);
    check('pan cx', near(cam.cx, cx0 - 30/z0), { cx: cam.cx, want: cx0 - 30/z0 });
    check('pan cy', near(cam.cy, cy0 - 30/z0), { cy: cam.cy, want: cy0 - 30/z0 });
    check('pan keeps zoom', Math.abs(cam.zoom - z0) < 1e-9, { zoom: cam.zoom, z0 });
    check('pan no stir', !ptr.active, {});

    // --- lift both fingers, then pinch ---
    fire(canvas, 'pointerup', 'touch', 1, 370, 310);
    fire(canvas, 'pointerup', 'touch', 2, 470, 310);
    reset();
    fire(canvas, 'pointerdown', 'touch', 1, 250, 300);
    fire(canvas, 'pointerdown', 'touch', 2, 350, 300);   // mid (300,300), dist 100
    const wMid = worldOf(300, 300);
    fire(canvas, 'pointermove', 'touch', 1, 200, 300);
    fire(canvas, 'pointermove', 'touch', 2, 400, 300);   // mid (300,300), dist 200
    check('pinch doubles zoom', near(cam.zoom, 2, 1e-6), { zoom: cam.zoom });
    const wAfter = worldOf(300, 300);
    check('pinch anchors midpoint', near(wAfter.x, wMid.x, 1e-4) && near(wAfter.y, wMid.y, 1e-4), { wMid, wAfter });

    // --- leftover finger does nothing ---
    fire(canvas, 'pointerup', 'touch', 2, 400, 300);
    const cxL = cam.cx, cyL = cam.cy, zL = cam.zoom;
    fire(canvas, 'pointermove', 'touch', 1, 260, 340);
    check('leftover finger no stir', !ptr.active, { active: ptr.active });
    check('leftover finger no camera move', cam.cx === cxL && cam.cy === cyL && cam.zoom === zL, {});

    // --- all fingers up, new touch stirs again ---
    fire(canvas, 'pointerup', 'touch', 1, 260, 340);
    w = worldOf(120, 130);
    fire(canvas, 'pointerdown', 'touch', 3, 120, 130);
    check('new touch stirs after release', ptr.active && near(ptr.x, w.x) && near(ptr.y, w.y), { active: ptr.active, x: ptr.x, y: ptr.y, w });

    // --- pointercancel releases ---
    fire(window, 'pointercancel', 'touch', 3, 120, 130);
    check('pointercancel releases stir', !ptr.active, { active: ptr.active });

    // --- stir ON: mouse drag stirs, shift-drag pans ---
    reset();
    fire(canvas, 'pointerdown', 'mouse', 12, 200, 200);
    w = worldOf(200, 200);
    check('stir on: mouse drag stirs', ptr.active && near(ptr.x, w.x) && near(ptr.y, w.y), { x: ptr.x, y: ptr.y, w });
    check('stir on: mouse drag does not pan', cam.cx === 800 && cam.cy === 800, { cx: cam.cx });
    fire(window, 'pointerup', 'mouse', 12, 200, 200);
    reset();
    fire(canvas, 'pointerdown', 'mouse', 13, 200, 200, { shiftKey: true });
    fire(window, 'pointermove', 'mouse', 13, 240, 230, { shiftKey: true });
    check('stir on: shift-drag pans', near(cam.cx, 800 - 40) && !ptr.active, { cx: cam.cx, active: ptr.active });
    fire(window, 'pointerup', 'mouse', 13, 240, 230);

    // --- stir OFF again for the mouse sections below ---
    sim.state.stirEnabled = false;

    // --- mouse drag pans, no stir ---
    reset();
    cx0 = cam.cx; cy0 = cam.cy; z0 = cam.zoom;
    fire(canvas, 'pointerdown', 'mouse', 10, 200, 200);
    fire(window, 'pointermove', 'mouse', 10, 240, 230);
    check('mouse drag pans x', near(cam.cx, cx0 - 40/z0), { cx: cam.cx });
    check('mouse drag pans y', near(cam.cy, cy0 - 30/z0), { cy: cam.cy });
    check('mouse drag no stir', !ptr.active, {});
    fire(window, 'pointerup', 'mouse', 10, 240, 230);

    // --- shift-drag stirs ---
    reset();
    fire(canvas, 'pointerdown', 'mouse', 11, 300, 300, { shiftKey: true });
    w = worldOf(300, 300);
    check('shift-drag stirs', ptr.active && near(ptr.x, w.x) && near(ptr.y, w.y), { x: ptr.x, y: ptr.y, w });
    fire(window, 'pointermove', 'mouse', 11, 330, 310, { shiftKey: true });
    w = worldOf(330, 310);
    check('shift-drag follows', near(ptr.x, w.x) && near(ptr.y, w.y), { x: ptr.x, y: ptr.y, w });
    check('shift-drag does not pan', cam.cx === 800 && cam.cy === 800, { cx: cam.cx });
    fire(window, 'pointerup', 'mouse', 11, 330, 310);
    check('pointerup stops stir', !ptr.active, {});

    // --- wheel zoom ---
    reset();
    canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, clientX: r.left + 300, clientY: r.top + 300 }));
    check('wheel zooms in', cam.zoom > 1, { zoom: cam.zoom });

    const failed = checks.filter(c => !c.ok).map(c => c.name);
    return { pass: failed.length === 0, checks: checks.length, failed, detail: out };
  });
  return res;
}
