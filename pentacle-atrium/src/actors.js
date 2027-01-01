'use strict';

// Each actor is drawn around its feet in local coordinates.
function actors(ctx, castle) {
  const TAU = Math.PI * 2,
    { sin, cos, min, max, abs, sqrt } = Math,
    ink = '#10192e',
    steel = '#435771',
    white = '#fcfaff',
    shadow = '#8793af';
  const palette = ['#c9a1ff', '#76c6ff', '#ffb17a', '#ff95c7', '#65efd3', '#ffdc6c', '#88a3ff', '#bec7d3'];
  const clamp = (x) => min(1, max(0, x)),
    ease = (x) => clamp(x) ** 2 * (3 - 2 * clamp(x));
  function paint(fill, border, w = 2.5) {
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (border) {
      ctx.strokeStyle = border;
      ctx.lineWidth = w;
      ctx.stroke();
    }
  }
  function box(x, y, w, h, r, f, s, l) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    paint(f, s, l);
  }
  function oval(x, y, rx, ry, f, s, l) {
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    paint(f, s, l);
  }
  function stroke(x, y, X, Y, f, w) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(X, Y);
    paint(null, f, w);
  }
  function arc(x, y, r, a, b, f, w) {
    ctx.beginPath();
    ctx.arc(x, y, r, a, b);
    paint(null, f, w);
  }
  function grad(y, h, ...colors) {
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    colors.forEach((c, i) => g.addColorStop(i / (colors.length - 1), c));
    return g;
  }
  function halo(x, y, r, c, a = 0.5) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, c);
    g.addColorStop(1, c + '00');
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha *= a;
    oval(x, y, r, r, g);
    ctx.restore();
  }
  function part(x, y, X, Y, w, f) {
    stroke(x, y, X, Y, ink, w + 5);
    stroke(x, y, X, Y, f, w);
    stroke(x, y - 2, X, Y - 2, '#ffffff85', w * 0.27);
  }
  function limb(x, y, X, Y, len, bend, w, f) {
    const dx = X - x,
      dy = Y - y,
      d = max(0.1, Math.hypot(dx, dy)),
      q = (bend * sqrt(max(0, len * len - d * d * 0.25))) / d;
    const a = x + dx * 0.5 - dy * q,
      b = y + dy * 0.5 + dx * q;
    part(x, y, a, b, w, f);
    oval(a, b, w * 0.6, w * 0.6, steel, ink);
    part(a, b, X, Y, w - 1, f);
  }
  function roboFace(x, y, r, turn, nod, t, sleep) {
    const c = palette[r];
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(nod);
    // curved outer helmet, ear assembly and inset dark visor
    oval(0, -1, 49, 41, grad(-42, 80, '#ffffff', c, c, deep[r]), ink, 3.5);
    arc(0, -1, 38, 3.58, 4.6, white, 4);
    const dx = turn * 12;
    box(-34 + dx, -28, 70, 54, 25, grad(-28, 54, '#465772', '#10162a', '#090e1c'), ink, 3);
    ctx.save();
    ctx.translate(dx, 0);
    arc(-7, 1, 24, 3.76, 4.64, '#aabdd9', 2);
    const phase = (t + 3 * r) % 3.87,
      shut = sleep || phase < 0.12;
    const look = 3 + turn * 4 + sin(t * 2.1) * 1.5;
    for (const i of [-1, 1]) {
      const ex = i * 12 + look,
        ey = 3 + (sleep ? 5 : sin(t * 3.2) * 2);
      if (shut) {
        arc(ex, ey, 6, 0.27, Math.PI - 0.27, c, 3.8);
      } else {
        halo(ex, ey, 12, c, 0.48);
        oval(ex, ey, 4.2, 7.2, white);
        oval(ex, ey + 2, 3, 4.5, c);
      }
    }
    ctx.restore();
    const ear = -38 * turn;
    if (abs(turn) > 0.22) {
      ctx.save();
      ctx.globalAlpha *= ease(abs(turn) * 1.8);
      oval(ear, 1, 12, 17, grad(-17, 38, white, shadow), ink, 3);
      oval(ear, 1, 8, 12, ink);
      oval(ear, 1, 5, 8, c);
      ctx.restore();
    }
    if (r === 0 && !sleep) {
      stroke(-18, -36, -22, -55, ink, 4);
      oval(-22, -55, 6, 6, c, ink);
      halo(-22, -55, 16, c, 0.65);
    }
    if (r === 1) box(-10, -42, 21, 7, 3, c, ink, 2);
    if (r === 3) {
      box(-18, -43, 37, 8, 4, ink);
      box(-13, -41, 24, 4, 2, c);
    }
    ctx.restore();
  }
  function consoleDesk(x, y, r, t) {
    const c = palette[r];
    ctx.save();
    ctx.translate(x, y);
    oval(0, 2, 68, 8, '#02081191');
    box(-23, -61, 50, 60, 5, grad(-60, 60, steel, '#18263b'), ink, 3);
    box(-30, -9, 64, 10, 3, steel, ink);
    box(-16, -42, 36, 23, 2, ink);
    for (let n = 0; n < 5; n++) box(-12 + n * 6, -37, 3, 13, 1, n === Math.floor(t * 3) % 5 ? c : steel);
    box(-63, -67, 124, 13, 4, grad(-67, 13, '#819fb3', '#25344f'), ink, 3);
    stroke(-53, -63, 46, -63, c, 2);
    box(-55, -72, 60, 6, 3, ink);
    for (let j = 0; j < 8; j++) box(-51 + j * 6, -72, 4, 3, 1, j === Math.floor(t * 10) % 8 ? white : shadow);
    ctx.save();
    ctx.translate(19, -75);
    ctx.transform(1, 0, -0.18, 1, 0, 0);
    box(-43, -56, 88, 60, 6, grad(-56, 60, steel, '#192039'), ink, 3);
    box(-37, -50, 76, 48, 3, '#081b2d', c, 1.5);
    if (r === 1) {
      for (let j = 0; j < 10; j++) {
        const h = 14 + sin(j * 0.84 + t * 3) * 7 + j;
        box(-31 + j * 6.5, -8 - h, 4, h, 1, c);
      }
    } else if (r === 2) {
      for (let j = 0; j < 6; j++) {
        const w = 12 + ((j * 37 + Math.floor(t * 2) * 11) % 43);
        stroke(-29, -43 + 6 * j, -29 + w, -43 + 6 * j, j % 3 ? c : white, 2);
      }
      box(-30 + (Math.floor(t * 15) % 40), -11, 5, 5, 0, white);
    } else {
      arc(0, -26, 16, -Math.PI / 2, TAU * ((t * 0.52) % 1) - Math.PI / 2, c, 4);
      if ((t * 0.52) % 1 > 0.53) {
        stroke(-8, -25, -2, -20, white, 3);
        stroke(-2, -20, 9, -33, white, 3);
      }
    }
    ctx.restore();
    halo(20, -103, 62, c, 0.17);
    ctx.restore();
  }
  function rover(base, y, t, r) {
    const c = palette[r],
      k = t % 10,
      walk = k < 2.6 || (k >= 5 && k < 7.6),
      forward = k < 5;
    const step = forward ? k : k - 5,
      path = clamp(step / 2.6),
      u = path * 6,
      pace = 74 / 6;
    const x = base + (forward ? 1 : -1) * (path - 0.5) * 74;
    const turn = 1 - 2 * ease((k - 4.56) / 0.44) + 2 * ease((k - 9.56) / 0.44);
    const bounce = walk ? abs(sin(u * Math.PI)) * 5 : sin(t * 3) * 1.8;
    const hip = y - 38 - bounce;
    oval(x, y + 2, 51, 8, '#0307179c');
    for (const i of [0, 1]) {
      const stage = (u + i) % 2;
      let foot = stage < 1 ? 0.5 - stage : -0.5 + 2 * ease(stage - 1) - (stage - 1);
      const dx = walk ? foot * pace * (forward ? 1 : -1) : cos(i * Math.PI) * 15 * turn;
      const fy = y - 7 - (walk && stage > 1 ? sin((stage - 1) * Math.PI) * 14 : 0);
      limb(x + (i ? 7 : -7), hip, x + dx, fy, 20, -Math.sign(turn || 1), 12, i ? white : shadow);
      box(x + dx - 13 + 3 * turn, fy - 6, 27, 14, 6, steel, ink);
      box(x + dx - 9, fy - 5, 18, 6, 3, white);
    }
    box(x - 25, hip - 44, 50, 51, 17, grad(hip - 44, 54, c, deep[r]), ink, 3);
    box(x - 23, hip - 13, 46, 8, 4, c, ink, 2);
    const nod = walk ? 0.05 * sin(t * 7) : -0.14 + 0.14 * sin(t * 4);
    face(x, hip - 70, r, turn, turn * nod, t, false);
    const wave = walk ? 0 : sin(((step - 2.6) * Math.PI) / 2.4);
    const ax = x + turn * 47,
      ay = hip - 21 - 12 * wave;
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(turn * 0.32);
    box(-19, -21, 38, 41, 4, '#25355b', ink, 3);
    box(-14, -16, 28, 29, 3, c);
    for (let n = 0; n < 3; n++) stroke(-9, -9 + n * 7, 8 - n * 3, -9 + n * 7, '#362856', 2);
    ctx.restore();
    limb(x - turn * 14, hip - 30, ax - turn * 14, ay + 6, 25, turn > 0 ? 1 : -1, 13, white);
    oval(ax - turn * 14, ay + 6, 9, 8, c, ink);
    if (!walk) {
      const px = x + turn * (58 + 8 * cos(t * 5)),
        py = hip - 34 - 27 * wave;
      limb(x + turn * 18, hip - 30, px, py, 27, turn > 0 ? 1 : -1, 12, white);
      oval(px, py, 8, 8, c, ink);
      for (let n = 0; n < 3; n++) {
        const f = (t * 1.3 + n * 0.32) % 1;
        ctx.save();
        ctx.globalAlpha *= 1 - f;
        arc(px + turn * 7, py, 8 + 28 * f, turn > 0 ? -0.7 : 2.44, turn > 0 ? 0.7 : 3.84, c, 3);
        ctx.restore();
      }
    }
  }
  function technician(x, y, t, r) {
    const c = palette[r],
      typing = sin(t * 3 + r) > -0.6;
    const roll = sin(t * 2.6) * 0.11,
      breath = sin(t * 3.3) * 2;
    const look = 0.72 + 0.22 * sin(t * 2),
      lean = 7 * sin(t * 2.4) + 5;
    oval(x, y + 2, 48, 8, '#050a1988');
    for (const side of [-1, 1]) {
      const fx = x + side * 16,
        fy = y - 7;
      limb(x + side * 9, y - 37, fx, fy, 17, -1, 13, white);
      box(fx - 11, fy - 6, 28, 14, 6, steel, ink);
      box(fx - 8, fy - 5, 20, 6, 3, white);
    }
    const sy = y - 69 + breath;
    box(x - 26, sy - 15, 54, 52, 14, grad(sy - 15, 50, c, deep[r]), ink, 3);
    box(x - 25, sy + 19, 50, 9, 4, c, ink, 2);
    box(x - 37, sy - 9, 18, 34, 6, steel, ink, 3);
    stroke(x - 32, sy - 2, x - 32, sy + 16, c, 4);
    const farX = x + 52,
      farY = sy - (10 + 6 * sin(t * 13));
    limb(x + 18, sy + 2, farX, farY, 23, 1, 12, shadow);
    oval(farX, farY, 9, 9, c, ink);
    face(x + lean, sy - 40, r, look, 0.11 + roll + (typing ? 0.05 * sin(t * 8) : 0), t, false);
    consoleDesk(x + 92, y, r, t);
    let hx = x + 44 + 7 * sin(6 * t),
      hy = y - 79 - (typing ? 7 + 7 * sin(17 * t + r) : 4);

    if (r === 3) {
      hx = x + 46 + 7 * cos(t * 2.7);
      hy = y - 81 - 33 * (0.5 + 0.5 * sin(t * 3.8));
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const end = x + 140;
      ctx.beginPath();
      ctx.moveTo(hx + 5, hy);
      ctx.lineTo(end, hy - 8);
      ctx.lineTo(end, hy + 8);
      paint('#ff76ba3d');
      stroke(hx, hy, end, hy, c, 2);
      halo(end, hy, 14, c, 0.8);
      ctx.restore();
    }
    limb(x - 13, sy + 1, hx, hy, 32, 1, 14, white);
    oval(hx, hy, 10, 9, c, ink);
    if (r === 3) {
      box(hx, hy - 9, 19, 13, 4, steel, ink);
      stroke(hx + 16, hy - 6, hx + 16, hy + 1, c, 3);
    }
  }
  function nap(x, y, r, t, sleep) {
    const c = palette[r],
      b = sin(t * 1.95) * 4;
    oval(x, y, 94, 10, '#080b1e9c');
    box(x - 89, y - 28, 178, 26, 10, steel, ink);
    box(x - 77, y - 45, 159, 29, 12, grad(y - 45, 30, shadow, steel), ink);
    oval(x + 21, y - 55 + b, 56, 27, grad(y - 84, 60, c, steel), ink);
    face(x - 24, y - 73 + b, r, 0.37, -0.24 + 0.05 * sin(t * 1.94), t, true);
    box(x - 46, y - 45, 79, 17, 8, shadow, ink);
    oval(x - 22, y - 38, 15, 10, white, ink);
    oval(x + 6, y - 38, 14, 10, white, ink);
    if (sleep)
      for (let j = 0; j < 3; j++) {
        const a = (t * 0.4 + j / 3) % 1;
        ctx.save();
        ctx.globalAlpha *= sin(Math.PI * a);
        ctx.fillStyle = '#bfdcff';
        ctx.font = '600 ' + (16 + a * 16) + 'px system-ui';
        ctx.fillText('z', x + 18 + 25 * a + sin(a * 7) * 10, y - 93 - 78 * a);
        ctx.restore();
      }
  }

  const deep = ['#773dd0', '#1963c6', '#ca4a0c', '#bc2871', '#068275', '#c27b18', '#523aab', '#465168'];
  function poly(points, c, b, w = 3) {
    ctx.beginPath();
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.closePath();
    paint(c, b, w);
  }
  function star(x, y, a, c) {
    poly(
      [
        [x, y - a],
        [x + a * 0.23, y - a * 0.2],
        [x + a * 0.76, y],
        [x + a * 0.23, y + a * 0.2],
        [x, y + a],
        [x - a * 0.23, y + a * 0.2],
        [x - a * 0.76, y],
        [x - a * 0.23, y - a * 0.2],
      ],
      c,
    );
  }
  function face(x, y, r, turn, nod, t, sleep) {
    if (!castle) return roboFace(x, y, r, turn, nod, t, sleep);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(nod);
    const c = palette[r],
      d = deep[r],
      dx = 11 * turn;
    const cloth = grad(-65, 107, '#fff6d9', c, d, '#361d48');
    ctx.beginPath();
    ctx.moveTo(-47, 28);
    ctx.quadraticCurveTo(-58, -34, -24, -59);
    ctx.quadraticCurveTo(-7, -72, 31, -53);
    ctx.quadraticCurveTo(58, -34, 47, 27);
    ctx.quadraticCurveTo(0, 52, -47, 28);
    paint(cloth, ink, 4);
    ctx.save();
    ctx.scale(turn < 0 ? -1 : 1, 1);
    ctx.beginPath();
    ctx.moveTo(-37, -31);
    ctx.quadraticCurveTo(-35, -70, -58, -59 + 4 * sin(t * 3));
    ctx.quadraticCurveTo(-20, -82, 13, -52);
    paint(cloth, ink, 3);
    oval(-57, -58 + 4 * sin(t * 3), 6, 6, '#ffdc76', ink);
    ctx.restore();
    ctx.translate(dx, 0);
    oval(0, -3, 37, 33, '#ffdd8c', ink, 3);
    oval(0, -1, 34, 31, grad(-28, 57, '#100e23', '#241636', '#472840'));
    for (const side of [-1, 1]) {
      const ex = side * 13 + turn * 6,
        ey = 2 + sin(t * 3.3) * 2;
      if (sleep || t % 3.4 < 0.12) arc(ex, ey, 6, 0.22, 2.9, '#ffd379', 4);
      else {
        halo(ex, ey, 15, '#ffc654');
        oval(ex, ey, 4.5, 8.5, '#fff7b0');
      }
    }
    star(0, -39, 12, '#fff6c5');
    ctx.restore();
  }
  function mage(x, y, t, r, i) {
    ctx.save();
    ctx.translate(x, y);
    const c = palette[r],
      d = deep[r],
      swing = sin(t * 3.77),
      rise = 3 * sin(t * 3.45);
    const forge = r === 2 && [1, 8].includes(i),
      study = r === 1 || (i === 6 && r === 2);
    oval(26, 2, 89, 12, '#08081499');
    for (const a of [-1, 1]) box(a * 17 - 13, -16, 28, 17, 8, '#503032', ink);
    poly(
      [
        [-23, -84],
        [27, -82],
        [39, -14],
        [-46 + 4 * swing, -12],
      ],
      grad(-85, 72, c, d, '#361e54'),
      ink,
      4,
    );
    stroke(-40, -18, 36, -19, '#ffd67d', 4);
    stroke(0, -70, 5, -18, '#f9cd87', 3);
    face(4 + 4 * swing, -103 + rise, r, 0.55 + 0.32 * swing, 0.13 + 0.12 * sin(t * 2.51), t, false);
    oval(3, -64 + rise, 8, 8, '#fff6a3', ink);
    const wood = grad(-62, 60, '#dda55c', '#6c3629', '#372244');
    for (const n of [54, 117]) box(n, -51, 13, 53, 3, wood, ink);
    box(39, -61, 106, 15, 4, wood, ink);
    stroke(44, -58, 139, -58, '#ffd38a', 2.8);
    let hx = 53 + 8 * sin(t * 5),
      hy = -74 + 6 * swing;
    if (study) {
      poly(
        [
          [53, -69],
          [73, -106],
          [121, -101],
          [131, -64],
        ],
        '#ffebbc',
        '#965723',
      );
      for (let n = 0; n < 4; n++) stroke(76, -96 + n * 7, 106, -94 + n * 7, '#8c4c39', 2);
      hx = 64 + 8 * sin(t * 6);
      hy = -87 + 4 * sin(t * 14);
      stroke(hx + 10, hy + 8, hx - 8, hy - 39, c, 4);
      oval(hx - 8, hy - 36, 7, 15, white, ink);
    } else if (forge) {
      const f = (t * 0.95) % 1,
        a = ease(min(f / 0.55, (1 - f) / 0.23));
      box(69, -77, 56, 15, 4, '#ffad49', ink);
      halo(95, -78, 33, '#ff6828');
      hx = 54 - 32 * a;
      hy = -78 - 46 * a;
      ctx.save();
      ctx.translate(hx, hy);
      ctx.rotate(-1.28 * a - 0.35);
      stroke(-13, 0, 44, 0, ink, 11);
      stroke(-13, 0, 44, 0, '#e69a5a', 6);
      box(32, -18, 24, 39, 4, grad(-18, 39, white, steel), ink);
      ctx.restore();
      if (f < 0.4)
        for (let j = 0; j < 6; j++)
          star(94 + f * (j - 2) * 39, -82 - f * 460 * (0.7 + 0.3 * sin(j)) + f * f * 820, 6 - 15 * f, '#ffdd65');
    } else if (r === 3) {
      box(86, -85, 35, 23, 6, d, ink);
      star(104, -75, 10, c);
      hx = 49 + sin(t * 2.51) * 7;
      hy = -82 + 13 * swing;
      stroke(hx, hy, hx + 38, hy - 29, '#f6ca75', 9);
      oval(hx + 49, hy - 37, 24, 24, '#6acfff85', '#ffdc79', 6);
      arc(hx + 49, hy - 37, 17, 3.5, 4.9, white, 3);
    } else {
      const yy = -107 + 13 * swing;
      oval(93, -67, 35, 9, '#eab267', ink);
      halo(93, yy, 64, c, 0.8);
      ctx.save();
      ctx.translate(93, yy);
      ctx.rotate(t * Math.PI * 0.6);
      poly(
        [
          [0, -24],
          [19, 0],
          [0, 24],
          [-19, 0],
        ],
        d,
        c,
        4,
      );
      star(0, 0, 15, white);
      ctx.restore();
      hx = 48;
      hy = yy + 17;
      stroke(hx, hy, 72, yy, c, 5);
      star(74, yy, 9, white);
      for (let j = 0; j < 4; j++) {
        const f = (t * 0.65 + j / 4) % 1;
        star(96 + 29 * sin(7 * f + j), -61 - 100 * f, 5 * sin(f * Math.PI), c);
      }
    }
    limb(-16, -58, hx, hy, 39, 1, 17, c);
    oval(hx, hy, 11, 10, '#ffe5a2', ink);
    ctx.restore();
  }
  const colors = {
    desk: 0,
    advisor: 5,
    lane_lead: 1,
    lead: 1,
    reader: 3,
    planner: 6,
    thread_lead: 4,
    worker: 2,
    helper: 2,
    unknown: 7,
  };
  return function actor(person, x, y, size, t, art) {
    const r = colors[person.role] ?? 7,
      working = person.state === 'working';
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size / 232, size / 232);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (!working) {
      nap(0, 0, r, person.state === 'idle' ? t : 0, person.state === 'idle');
    } else if ([0, 4, 5, 6].includes(r)) {
      rover(0, 0, t, r);
    } else if (castle) {
      mage(-46, 0, t, r, art);
    } else {
      technician(-49, 0, t, r);
    }
    if (person.role === 'helper') {
      poly(
        [
          [0, -66],
          [10, -58],
          [0, -50],
          [-10, -58],
        ],
        '#fff9af',
        ink,
      );
    }
    if (person.thread) {
      box(-90, -155, 39, 27, 9, palette[4], ink, 4);
      poly(
        [
          [-66, -130],
          [-76, -119],
          [-77, -131],
        ],
        palette[4],
      );
    }
    const sign = person.question ? '?' : { waiting: '…', limited: 'Ⅱ', stopped: '■', unknown: '–' }[person.state];
    if (sign) {
      oval(51, -127, 27, 27, person.question ? '#ffe378' : '#d6ebff', ink, 4);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold 36px system-ui';
      ctx.fillStyle = ink;
      ctx.fillText(sign, 51, -128);
    }
    ctx.restore();
  };
}
module.exports = { actors };
