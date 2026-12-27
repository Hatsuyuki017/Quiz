// Interactive solar system from apps/omni/cloud/landing/lorenz.js.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const box = $('closingBox');
  const sCanvas = $('solarCanvas');
  if (!box || !sCanvas) return;
  const sCtx = sCanvas.getContext('2d');
  const hintEl = $('solarHint');

  // 8 planets on stylized Keplerian ellipses (strict monochrome, zero rainbow colors)
  const PLANETS = [
    { name: 'MERCURY', au: '0.39 AU', rx: 0.11, speed: 1.65, size: 2.1, phase: 0.9 },
    { name: 'VENUS',   au: '0.72 AU', rx: 0.165, speed: 1.18, size: 2.8, phase: 2.4 },
    { name: 'EARTH',   au: '1.00 AU', rx: 0.225, speed: 0.88, size: 3.1, phase: 4.1, moon: true },
    { name: 'MARS',    au: '1.52 AU', rx: 0.285, speed: 0.66, size: 2.5, phase: 5.5 },
    { name: 'JUPITER', au: '5.20 AU', rx: 0.375, speed: 0.38, size: 5.4, phase: 1.2 },
    { name: 'SATURN',  au: '9.54 AU', rx: 0.455, speed: 0.27, size: 4.6, phase: 3.35, ring: true },
    { name: 'URANUS',  au: '19.2 AU', rx: 0.525, speed: 0.19, size: 3.4, phase: 0.45 },
    { name: 'NEPTUNE', au: '30.1 AU', rx: 0.59,  speed: 0.14, size: 3.2, phase: 2.75 },
  ];

  // Deterministic monochrome asteroid belt particles between Mars and Jupiter
  const ASTEROIDS = Array.from({ length: 78 }, (_, i) => ({
    r: 0.315 + ((i * 37) % 100) / 100 * 0.036,
    a: (i / 78) * Math.PI * 2 + Math.sin(i * 4.7) * 0.18,
    s: 0.65 + (i % 3) * 0.35,
  }));

  let sVisible = false;
  let sFrame = 0;
  let sLast = 0;
  let sTime = 12.4;
  let warpBoost = 0;
  let sDrag = null;
  let sMoved = false;
  let sPointer = { x: 0.5, y: 0.5, active: false };
  let tilt = { x: 0, y: 0, tx: 0, ty: 0 };
  let hoveredIdx = -1;
  const ripples = [];

  function monoTone() {
    const style = getComputedStyle(document.documentElement);
    const isLight = document.documentElement.dataset.scheme === 'light';
    const raw = style.getPropertyValue(isLight ? '--ink' : '--gold').trim() || (isLight ? '#1e2428' : '#f4cc8f');
    return { color: raw, isLight };
  }

  function resizeSolar() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.round(box.clientWidth * dpr);
    const h = Math.round(box.clientHeight * dpr);
    if (!w || !h) return;
    if (sCanvas.width !== w || sCanvas.height !== h) {
      sCanvas.width = w;
      sCanvas.height = h;
    }
    paintSolar();
  }

  function planetCoords(p, t, cx, cy, span, squash, rot) {
    const ang = p.phase + t * p.speed;
    const lx = Math.cos(ang) * p.rx * span;
    const ly = Math.sin(ang) * p.rx * span * squash;
    const cosR = Math.cos(rot), sinR = Math.sin(rot);
    return {
      x: cx + lx * cosR - ly * sinR,
      y: cy + lx * sinR + ly * cosR,
      ang,
      depth: Math.sin(ang), // -1 far back, +1 near front
    };
  }

  function paintSolar() {
    const w = sCanvas.width, h = sCanvas.height;
    if (!w || !h) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const unit = Math.min(w, h) / 420;
    const { color, isLight } = monoTone();
    const alphaScale = isLight ? 0.72 : 1;

    sCtx.clearRect(0, 0, w, h);

    // Place the Sun gracefully on the lower horizon so elliptical wings sweep around the text without obstructing it
    const cx = w * 0.5 + tilt.x * w * 0.04;
    const cy = h * 0.92 + tilt.y * h * 0.04;
    const span = Math.max(w * 0.84, h * 1.45);
    const squash = Math.max(0.28, Math.min(0.56, 0.41 + tilt.y * 0.14));
    const rot = -0.065 + tilt.x * 0.09;

    sCtx.save();
    sCtx.strokeStyle = color;
    sCtx.fillStyle = color;

    // 1. Subtle monochrome Sun glow & horizon corona
    const sunR = 24 * unit;
    const sunGrad = sCtx.createRadialGradient(cx, cy, 0, cx, cy, sunR * 5.2);
    sunGrad.addColorStop(0, color);
    sunGrad.addColorStop(0.2, color);
    sunGrad.addColorStop(1, 'transparent');
    sCtx.globalAlpha = 0.2 * alphaScale;
    sCtx.fillStyle = sunGrad;
    sCtx.beginPath();
    sCtx.arc(cx, cy, sunR * 5.2, 0, Math.PI * 2);
    sCtx.fill();

    sCtx.fillStyle = color;
    sCtx.globalAlpha = 0.42 * alphaScale;
    sCtx.beginPath();
    sCtx.arc(cx, cy, sunR * 0.72, 0, Math.PI * 2);
    sCtx.fill();

    // Subtle monochrome coordinate meridian ticks around Sun
    sCtx.globalAlpha = 0.14 * alphaScale;
    sCtx.lineWidth = 1 * dpr;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + sTime * 0.03;
      sCtx.beginPath();
      sCtx.moveTo(cx + Math.cos(a) * sunR * 1.05, cy + Math.sin(a) * sunR * 1.05);
      sCtx.lineTo(cx + Math.cos(a) * sunR * 1.38, cy + Math.sin(a) * sunR * 1.38);
      sCtx.stroke();
    }

    // 2. Monochrome asteroid belt micro-dots
    const cosR = Math.cos(rot), sinR = Math.sin(rot);
    sCtx.globalAlpha = 0.14 * alphaScale;
    for (const ast of ASTEROIDS) {
      const ang = ast.a + sTime * 0.11;
      const lx = Math.cos(ang) * ast.r * span;
      const ly = Math.sin(ang) * ast.r * span * squash;
      const ax = cx + lx * cosR - ly * sinR;
      const ay = cy + lx * sinR + ly * cosR;
      sCtx.fillRect(ax, ay, ast.s * dpr, ast.s * dpr);
    }

    // 3. Detect nearest planet to pointer for interactive telemetry highlight
    hoveredIdx = -1;
    const px = sPointer.x * w, py = sPointer.y * h;
    let bestD = 34 * dpr;
    const positions = PLANETS.map((p, idx) => {
      const pos = planetCoords(p, sTime, cx, cy, span, squash, rot);
      if (sPointer.active) {
        const d = Math.hypot(pos.x - px, pos.y - py);
        if (d < bestD) { bestD = d; hoveredIdx = idx; }
      }
      return pos;
    });

    // 4. Draw elliptical orbits, trailing wakes, and planets
    for (let i = 0; i < PLANETS.length; i++) {
      const p = PLANETS[i];
      const pos = positions[i];
      const isHot = i === hoveredIdx;

      // Orbit ellipse
      sCtx.save();
      sCtx.translate(cx, cy);
      sCtx.rotate(rot);
      sCtx.strokeStyle = color;
      sCtx.globalAlpha = (isHot ? 0.36 : 0.105) * alphaScale;
      sCtx.lineWidth = (isHot ? 1.35 : 0.9) * dpr;
      sCtx.beginPath();
      sCtx.ellipse(0, 0, p.rx * span, p.rx * span * squash, 0, 0, Math.PI * 2);
      sCtx.stroke();

      // Fading orbital wake arc behind planet
      const wakeSpan = isHot ? 0.58 : 0.32;
      const steps = 16;
      for (let s = 0; s < steps; s++) {
        const a0 = pos.ang - (s / steps) * wakeSpan;
        const a1 = pos.ang - ((s + 1) / steps) * wakeSpan;
        sCtx.globalAlpha = ((1 - s / steps) * (isHot ? 0.45 : 0.22)) * alphaScale;
        sCtx.lineWidth = (isHot ? 2.0 : 1.35) * dpr;
        sCtx.beginPath();
        sCtx.moveTo(Math.cos(a0) * p.rx * span, Math.sin(a0) * p.rx * span * squash);
        sCtx.lineTo(Math.cos(a1) * p.rx * span, Math.sin(a1) * p.rx * span * squash);
        sCtx.stroke();
      }
      sCtx.restore();

      // Softly dim planets if they pass right through the central headline zone so foreground copy stays 100% legible
      const dxCenter = (pos.x - w * 0.5) / (w * 0.34);
      const dyCenter = (pos.y - h * 0.46) / (h * 0.32);
      const centerMask = Math.min(1, Math.max(0.32, Math.hypot(dxCenter, dyCenter)));
      const pAlpha = (isHot ? 0.88 : 0.48 * centerMask) * alphaScale;
      const pr = p.size * unit * (isHot ? 1.25 : 1);

      // Saturn's iconic monochrome ring
      if (p.ring) {
        sCtx.save();
        sCtx.translate(pos.x, pos.y);
        sCtx.rotate(-0.34 + rot);
        sCtx.strokeStyle = color;
        sCtx.globalAlpha = pAlpha * 0.85;
        sCtx.lineWidth = 1.25 * dpr;
        sCtx.beginPath();
        sCtx.ellipse(0, 0, pr * 2.25, pr * 0.72, 0, 0, Math.PI * 2);
        sCtx.stroke();
        sCtx.restore();
      }

      // Planet halo & body
      sCtx.globalAlpha = pAlpha * 0.28;
      sCtx.fillStyle = color;
      sCtx.beginPath();
      sCtx.arc(pos.x, pos.y, pr * 2.6, 0, Math.PI * 2);
      sCtx.fill();

      sCtx.globalAlpha = pAlpha;
      sCtx.beginPath();
      sCtx.arc(pos.x, pos.y, pr, 0, Math.PI * 2);
      sCtx.fill();

      // Earth's orbiting Moon
      if (p.moon) {
        const ma = sTime * 4.2;
        const mx = pos.x + Math.cos(ma) * pr * 3.1;
        const my = pos.y + Math.sin(ma) * pr * 1.9;
        sCtx.globalAlpha = pAlpha * 0.75;
        sCtx.beginPath();
        sCtx.arc(mx, my, 1.3 * unit, 0, Math.PI * 2);
        sCtx.fill();
      }

      // Hover reticle & crisp monochrome telemetry tag
      if (isHot) {
        sCtx.strokeStyle = color;
        sCtx.globalAlpha = 0.62 * alphaScale;
        sCtx.lineWidth = 1 * dpr;
        sCtx.beginPath();
        sCtx.arc(pos.x, pos.y, pr + 7 * dpr, 0, Math.PI * 2);
        sCtx.stroke();

        sCtx.fillStyle = color;
        sCtx.globalAlpha = 0.78 * alphaScale;
        sCtx.font = `500 ${Math.round(10.5 * dpr)}px "IBM Plex Mono", monospace`;
        sCtx.textBaseline = 'middle';
        sCtx.textAlign = pos.x > w * 0.72 ? 'right' : 'left';
        const tx = pos.x + (pos.x > w * 0.72 ? -(pr + 13 * dpr) : (pr + 13 * dpr));
        sCtx.fillText(`${p.name} · ${p.au}`, tx, pos.y);
      }
    }

    // 5. Click gravitational ripples (monochrome expanding wave rings)
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i];
      sCtx.strokeStyle = color;
      sCtx.globalAlpha = (1 - rp.t) * 0.34 * alphaScale;
      sCtx.lineWidth = 1.2 * dpr;
      sCtx.beginPath();
      sCtx.arc(rp.x * w, rp.y * h, (12 + rp.t * 140) * unit, 0, Math.PI * 2);
      sCtx.stroke();
    }

    sCtx.restore();
    if (hintEl) {
      hintEl.textContent = hoveredIdx >= 0
        ? `${PLANETS[hoveredIdx].name} · ${PLANETS[hoveredIdx].au}`
        : QL.homeText('移动或拖动探索轨道 · 点击脉冲加速');
    }
  }

  function animateSolar(now) {
    const dt = Math.min(64, now - sLast || 16);
    if (now - sLast >= 1000 / 45) {
      warpBoost *= 0.94;
      if (!sDrag) sTime += dt * 0.00055 * (1 + warpBoost * 4.5);
      tilt.x += (tilt.tx - tilt.x) * 0.08;
      tilt.y += (tilt.ty - tilt.y) * 0.08;
      for (let i = ripples.length - 1; i >= 0; i--) {
        ripples[i].t += dt * 0.0014;
        if (ripples[i].t >= 1) ripples.splice(i, 1);
      }
      paintSolar();
      sLast = now;
    }
    sFrame = requestAnimationFrame(animateSolar);
  }

  function syncSolarLoop() {
    cancelAnimationFrame(sFrame);
    if (!motion.matches && sVisible) {
      sLast = performance.now();
      sFrame = requestAnimationFrame(animateSolar);
    } else {
      paintSolar();
    }
  }

  box.addEventListener('pointermove', e => {
    const r = box.getBoundingClientRect();
    if (!r.width || !r.height) return;
    sPointer.x = (e.clientX - r.left) / r.width;
    sPointer.y = (e.clientY - r.top) / r.height;
    sPointer.active = true;
    tilt.tx = (sPointer.x - 0.5) * 1.4;
    tilt.ty = (sPointer.y - 0.5) * 1.2;
    if (sDrag) {
      const dx = e.clientX - sDrag.x;
      if (Math.abs(dx) > 4) sMoved = true;
      sTime = sDrag.t0 + (dx / r.width) * 5.2;
      paintSolar();
    } else if (motion.matches) {
      paintSolar();
    }
  });
  box.addEventListener('pointerdown', e => {
    if (e.target.closest('a, button')) return;
    sMoved = false;
    sDrag = { x: e.clientX, t0: sTime };
  });
  box.addEventListener('pointerup', e => {
    if (sDrag && !sMoved && !e.target.closest('a, button')) {
      const r = box.getBoundingClientRect();
      ripples.push({ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, t: 0 });
      warpBoost = Math.min(2.2, warpBoost + 1.35);
      if (motion.matches) {
        sTime += 0.45;
        paintSolar();
      }
    }
    sDrag = null;
  });
  box.addEventListener('pointercancel', () => { sDrag = null; });
  box.addEventListener('pointerleave', () => {
    sDrag = null;
    sPointer.active = false;
    tilt.tx = 0;
    tilt.ty = 0;
    hoveredIdx = -1;
    if (motion.matches) paintSolar();
  });

  motion.addEventListener('change', syncSolarLoop);
  resizeSolar();
  new ResizeObserver(resizeSolar).observe(box);
  new MutationObserver(paintSolar).observe(document.documentElement, { attributes: true, attributeFilter: ['data-palette', 'data-scheme'] });
  new IntersectionObserver(([entry]) => {
    sVisible = entry.isIntersecting;
    syncSolarLoop();
  }).observe(box);
})();
