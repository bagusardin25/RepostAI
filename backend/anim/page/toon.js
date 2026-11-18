'use strict';
// toon.js — RepostAI's flat-cartoon library for animated shorts (docs/animated-shorts/PLAN.md).
// Loaded in the video-kit page after core.js and rig.js. Everything here is a fixed library: the Director only picks
// names from it (characters, poses, props, backdrops), it never writes drawing code. Both characters are original.
// Every function is a pure function of its arguments (and t), as the kit requires.
const TOON = (() => {
  const OL = '#1f1a2e';                     // outline ink
  const FONT = '"Arial Rounded MT Bold","Segoe UI",Arial,sans-serif';
  const R = Math.PI / 180;

  // ---------- colour helpers ----------
  const hex = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
  const shade = (c, k) => { const [r, gg, b] = hex(c); const f = (v) => Math.round(clamp(v * k, 0, 255)); return `rgb(${f(r)},${f(gg)},${f(b)})`; };

  // ---------- characters (original designs) ----------
  // Pip: small and round, orange hoodie, messy dark hair. Juno: taller, green jacket, glasses, curly bun.
  const LOOKS = {
    pip: { legs: .56, arms: .9, spine: .95, headR: 100, headLen: 66, torsoW: 200, limbW: 52,
      skin: '#F5C6A0', top: '#FF8A3D', pants: '#3A4A8C', shoe: '#FFFFFF', hair: '#3B2A22', hood: true },
    juno: { legs: .72, arms: .9, spine: 1.08, headR: 88, headLen: 60, torsoW: 166, limbW: 44,
      skin: '#A8714F', top: '#2FAF7A', pants: '#2B2B3F', shoe: '#F2C14E', hair: '#1E1414', glasses: true, bun: true },
  };

  function body(id) {
    const L = LOOKS[id] || LOOKS.pip, S = rig.human();
    for (const b of S.bones) {
      if (/^(thigh|shin)/.test(b.name)) b.len *= L.legs;
      if (/^(arm|fore)/.test(b.name)) b.len *= L.arms;
      if (/^foot/.test(b.name)) b.len *= .85;
      if (b.name === 'spine') b.len *= L.spine;
      if (b.name === 'head') b.len = L.headLen;
    }
    S.hipH = (S.byName.thighN.len + S.byName.shinN.len) * Math.cos(2 * R);
    S.headR = L.headR; S.width = L.limbW;
    // extra named poses for explainers
    S.poses.think = { armN: -40, foreN: -112, handN: -10, head: -6, neck: -4 };
    S.poses.shrug = { armN: -28, foreN: -104, armF: -26, foreF: -100, neck: 8, head: 4 };
    S.poses.lookDown = { neck: 18, head: 14, spine: 6, armN: 6, armF: 6 };
    // big cartoon heads: raised near hands go out to the side so they never cover the face
    S.poses.wave = { armN: -110, foreN: -40, handN: -10, neck: -4 };
    S.poses.cheer = { armN: -120, foreN: -30, armF: -115, foreF: -35, neck: -8, head: -6 };
    return S;
  }

  function stroke(pts, w, col) {
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); for (const p of pts.slice(1)) g.lineTo(p[0], p[1]);
    g.lineWidth = w + 14; g.strokeStyle = OL; g.stroke();
    g.lineWidth = w; g.strokeStyle = col; g.stroke();
  }
  function disc(x, y, r, col, ol = 7) { g.beginPath(); g.arc(x, y, r, 0, 2 * Math.PI); g.fillStyle = col; g.fill(); if (ol) { g.lineWidth = ol; g.strokeStyle = OL; g.stroke(); } }

  // style(part, chain, J, S, p): far parts are drawn a little darker
  function style(id) {
    const L = LOOKS[id] || LOOKS.pip;
    return (part, C, J, S, p) => {
      const far = part.endsWith('F'), k = far ? .82 : 1;
      if (part === 'armF' || part === 'armN') {
        stroke([[C[0].x0, C[0].y0], [C[0].x1, C[0].y1], [C[1].x1, C[1].y1]], L.limbW, shade(L.top, k));
        disc(C[1].x1, C[1].y1, L.limbW * .62, shade(L.skin, k), 6);
        return;
      }
      if (part === 'legF' || part === 'legN') {
        stroke([[C[0].x0, C[0].y0], [C[0].x1, C[0].y1], [C[1].x1, C[1].y1]], L.limbW * 1.08, shade(L.pants, k));
        stroke([[C[1].x1, C[1].y1 - 4], [C[2].x1, C[2].y1]], L.limbW * 1.05, shade(L.shoe, k));
        return;
      }
      if (part === 'body') {
        const sp = C[0], len = Math.hypot(sp.x1 - sp.x0, sp.y1 - sp.y0), w = L.torsoW;
        g.save(); g.translate(sp.x0, sp.y0); g.rotate(sp.a + Math.PI / 2);
        if (L.hood) { g.beginPath(); g.ellipse(-w * .12, -len - 8, w * .62, w * .36, 0, 0, 2 * Math.PI); g.fillStyle = shade(L.top, .86); g.fill(); g.lineWidth = 7; g.strokeStyle = OL; g.stroke(); }
        g.beginPath(); g.roundRect(-w / 2, -len - 22, w, len + 52, [w * .42, w * .42, w * .22, w * .22]);
        g.fillStyle = L.top; g.fill(); g.lineWidth = 7; g.strokeStyle = OL; g.stroke();
        if (L.hood) {                                          // pocket and strings
          g.beginPath(); g.roundRect(-w * .28, -len * .42, w * .56, len * .3, 14); g.lineWidth = 5; g.stroke();
          g.beginPath(); g.moveTo(w * .1, -len - 6); g.lineTo(w * .12, -len * .72); g.moveTo(w * .28, -len - 6); g.lineTo(w * .3, -len * .76); g.stroke();
        } else {                                               // open jacket over a light shirt
          g.beginPath(); g.moveTo(-w * .05, -len - 20); g.lineTo(w * .2, -len * .45); g.lineTo(w * .4, -len - 18); g.closePath();
          g.fillStyle = '#F4F1E8'; g.fill(); g.lineWidth = 5; g.stroke();
          g.beginPath(); g.moveTo(w * .2, -len * .45); g.lineTo(w * .2, 26); g.stroke();
        }
        g.restore();
        return;
      }
      if (part === 'head') {
        const h = C[0], r = S.headR, blink = p.blink || 0, mouth = p.mouth || 0;
        g.save(); g.translate(h.x1, h.y1); g.rotate(h.a + Math.PI / 2);
        if (L.bun) disc(-r * .55, -r * .78, r * .48, L.hair);
        disc(0, 0, r, L.skin);
        // hair cap
        g.beginPath(); g.arc(0, 0, r, Math.PI * 1.02, Math.PI * 1.98); g.quadraticCurveTo(r * .3, -r * .45, -r * .2, -r * .5);
        g.quadraticCurveTo(-r * .7, -r * .3, -r, -r * .02); g.closePath(); g.fillStyle = L.hair; g.fill(); g.lineWidth = 7; g.strokeStyle = OL; g.stroke();
        if (L.hood) { g.beginPath(); g.moveTo(r * .1, -r * .95); g.quadraticCurveTo(r * .35, -r * 1.35, r * .55, -r * 1.12); g.quadraticCurveTo(r * .4, -r * 1.05, r * .38, -r * .86); g.fillStyle = L.hair; g.fill(); g.stroke(); }
        // ear
        disc(-r * .12, r * .08, r * .17, shade(L.skin, .92), 6);
        // eyes (three-quarter view: both toward the facing side)
        const eh = r * .2 * (1 - .9 * blink);
        for (const ex of [r * .3, r * .7]) {
          g.beginPath(); g.ellipse(ex, -r * .06, r * .085, Math.max(2, eh / 2), 0, 0, 2 * Math.PI); g.fillStyle = OL; g.fill();
          if (blink < .5) disc(ex + r * .03, -r * .12, r * .03, '#ffffff', 0);
        }
        if (L.glasses) {
          g.lineWidth = 6; g.strokeStyle = OL;
          for (const ex of [r * .3, r * .7]) { g.beginPath(); g.arc(ex, -r * .06, r * .17, 0, 2 * Math.PI); g.stroke(); }
          g.beginPath(); g.moveTo(r * .47, -r * .08); g.lineTo(r * .53, -r * .08); g.moveTo(r * .13, -r * .08); g.lineTo(-r * .05, -r * .02); g.stroke();
        }
        disc(r * .2, r * .26, r * .11, 'rgba(255,110,120,0.35)', 0);   // blush
        // mouth: a smile, opening while talking
        g.lineWidth = 6; g.strokeStyle = OL;
        if (mouth > .05) {
          g.beginPath(); g.ellipse(r * .55, r * .38, r * .14, r * (.04 + .13 * mouth), 0, 0, 2 * Math.PI); g.fillStyle = '#8A2E3B'; g.fill(); g.stroke();
        } else { g.beginPath(); g.arc(r * .55, r * .26, r * .16, .25 * Math.PI, .8 * Math.PI); g.stroke(); }
        g.restore();
      }
    };
  }

  const BODIES = { pip: body('pip'), juno: body('juno') };
  const STYLES = { pip: style('pip'), juno: style('juno') };
  const SCALE = { pip: 1.2, juno: 1.1 };

  // ---------- props: draw(cx, cy, s) with s the size in px (about the prop's height) ----------
  const PROPS = {
    lightbulb(x, y, s) {
      const r = s * .32; disc(x, y - s * .12, r, '#FFE45C');
      g.beginPath(); g.roundRect(x - r * .5, y + s * .14, r, s * .2, 8); g.fillStyle = '#B9B9C6'; g.fill(); g.lineWidth = 6; g.strokeStyle = OL; g.stroke();
      g.beginPath(); g.moveTo(x - r * .3, y - s * .05); g.lineTo(x, y + s * .06); g.lineTo(x + r * .3, y - s * .05); g.lineWidth = 5; g.stroke();
      disc(x - r * .4, y - s * .25, r * .14, 'rgba(255,255,255,0.8)', 0);
    },
    phone(x, y, s) {
      g.beginPath(); g.roundRect(x - s * .25, y - s * .45, s * .5, s * .9, s * .08); g.fillStyle = '#2E3352'; g.fill(); g.lineWidth = 7; g.strokeStyle = OL; g.stroke();
      g.beginPath(); g.roundRect(x - s * .2, y - s * .37, s * .4, s * .7, s * .04); g.fillStyle = '#7FD3FF'; g.fill();
      disc(x, y + s * .38, s * .03, '#ffffff', 0);
      for (let i = 0; i < 3; i++) { g.beginPath(); g.roundRect(x - s * .14, y - s * .28 + i * s * .14, s * (.28 - i * .06), s * .07, 6); g.fillStyle = '#ffffff'; g.fill(); }
    },
    coin(x, y, s) {
      disc(x, y, s * .42, '#F7C531'); disc(x, y, s * .3, '#FFD95A', 5);
      g.font = `bold ${Math.round(s * .38)}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#B07A00'; g.fillText('$', x, y + s * .02);
    },
    clock(x, y, s) {
      disc(x, y, s * .42, '#FFFFFF'); g.lineWidth = 8; g.strokeStyle = OL;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x, y - s * .28); g.moveTo(x, y); g.lineTo(x + s * .2, y + s * .05); g.stroke();
      for (let i = 0; i < 12; i++) { const a = i * 30 * R; disc(x + Math.cos(a) * s * .34, y + Math.sin(a) * s * .34, s * .015, OL, 0); }
      disc(x, y, s * .04, '#FF5A5F', 0);
    },
    heart(x, y, s) {
      const k = s / 100; g.beginPath(); g.moveTo(x, y + 38 * k);
      g.bezierCurveTo(x - 60 * k, y - 4 * k, x - 44 * k, y - 52 * k, x, y - 24 * k); g.bezierCurveTo(x + 44 * k, y - 52 * k, x + 60 * k, y - 4 * k, x, y + 38 * k);
      g.fillStyle = '#FF4D6D'; g.fill(); g.lineWidth = 7; g.strokeStyle = OL; g.stroke(); disc(x - 22 * k, y - 22 * k, 7 * k, 'rgba(255,255,255,0.7)', 0);
    },
    check(x, y, s) { disc(x, y, s * .42, '#3DDC84'); g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = s * .11; g.strokeStyle = '#ffffff'; g.beginPath(); g.moveTo(x - s * .2, y); g.lineTo(x - s * .05, y + s * .15); g.lineTo(x + s * .22, y - s * .15); g.stroke(); },
    cross(x, y, s) { disc(x, y, s * .42, '#FF5A5F'); g.lineCap = 'round'; g.lineWidth = s * .11; g.strokeStyle = '#ffffff'; g.beginPath(); g.moveTo(x - s * .16, y - s * .16); g.lineTo(x + s * .16, y + s * .16); g.moveTo(x + s * .16, y - s * .16); g.lineTo(x - s * .16, y + s * .16); g.stroke(); },
    rocket(x, y, s) {
      g.save(); g.translate(x, y); g.rotate(35 * R);
      g.beginPath(); g.moveTo(0, -s * .5); g.quadraticCurveTo(s * .24, -s * .2, s * .18, s * .25); g.lineTo(-s * .18, s * .25); g.quadraticCurveTo(-s * .24, -s * .2, 0, -s * .5);
      g.fillStyle = '#F4F1E8'; g.fill(); g.lineWidth = 7; g.strokeStyle = OL; g.stroke();
      disc(0, -s * .1, s * .09, '#7FD3FF', 6);
      for (const sx of [-1, 1]) { g.beginPath(); g.moveTo(sx * s * .17, s * .05); g.lineTo(sx * s * .32, s * .32); g.lineTo(sx * s * .14, s * .25); g.closePath(); g.fillStyle = '#FF5A5F'; g.fill(); g.stroke(); }
      g.beginPath(); g.moveTo(-s * .1, s * .27); g.lineTo(0, s * .5); g.lineTo(s * .1, s * .27); g.fillStyle = '#FFB13D'; g.fill(); g.stroke();
      g.restore();
    },
    book(x, y, s) {
      g.beginPath(); g.roundRect(x - s * .38, y - s * .3, s * .76, s * .6, 10); g.fillStyle = '#5B7CFA'; g.fill(); g.lineWidth = 7; g.strokeStyle = OL; g.stroke();
      g.beginPath(); g.moveTo(x, y - s * .3); g.lineTo(x, y + s * .3); g.stroke();
      g.lineWidth = 5; g.strokeStyle = 'rgba(255,255,255,0.8)';
      for (let i = 0; i < 3; i++) { g.beginPath(); g.moveTo(x - s * .3, y - s * .15 + i * s * .12); g.lineTo(x - s * .08, y - s * .15 + i * s * .12); g.moveTo(x + s * .08, y - s * .15 + i * s * .12); g.lineTo(x + s * .3, y - s * .15 + i * s * .12); g.stroke(); }
    },
    cup(x, y, s) {
      g.beginPath(); g.arc(x + s * .26, y, s * .13, -Math.PI / 2, Math.PI / 2); g.lineWidth = s * .07; g.strokeStyle = OL; g.stroke();
      g.beginPath(); g.moveTo(x - s * .28, y - s * .22); g.lineTo(x + s * .28, y - s * .22); g.lineTo(x + s * .22, y + s * .28); g.lineTo(x - s * .22, y + s * .28); g.closePath();
      g.fillStyle = '#FFFFFF'; g.fill(); g.lineWidth = 7; g.stroke();
      g.beginPath(); g.ellipse(x, y - s * .22, s * .28, s * .06, 0, 0, 2 * Math.PI); g.fillStyle = '#7A4B2A'; g.fill(); g.stroke();
      g.lineWidth = 5; g.strokeStyle = 'rgba(31,26,46,0.45)';
      for (const dx of [-.1, .08]) { g.beginPath(); g.moveTo(x + s * dx, y - s * .34); g.quadraticCurveTo(x + s * (dx + .06), y - s * .42, x + s * dx, y - s * .5); g.stroke(); }
    },
    question(x, y, s) {
      disc(x, y, s * .42, '#9B7BFF');
      g.font = `bold ${Math.round(s * .55)}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#ffffff'; g.fillText('?', x, y + s * .03);
    },
    star(x, y, s) {
      g.beginPath();
      for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? s * .2 : s * .46; g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); }
      g.closePath(); g.fillStyle = '#FFD23F'; g.fill(); g.lineWidth = 7; g.strokeStyle = OL; g.lineJoin = 'round'; g.stroke();
    },
  };

  // ---------- backdrops: draw(t, floorY); W and H come from core.js ----------
  function sky(a, b) { const gr = g.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, a); gr.addColorStop(1, b); g.fillStyle = gr; g.fillRect(-W, -H, W * 3, H * 3); }
  function ground(y, col, line) { g.fillStyle = col; g.fillRect(-W, y, W * 3, H * 2); if (line) { g.fillStyle = line; g.fillRect(-W, y, W * 3, 14); } }
  const DOTS = (() => { const r = mulberry(5); return Array.from({ length: 40 }, () => [r(), r(), r(), r()]); })();
  const BACKDROPS = {
    studio(t, fy) {
      sky('#FFE9C9', '#FFC4A1');
      disc(W / 2, fy - 520, 480, 'rgba(255,255,255,0.35)', 0); disc(W / 2, fy - 520, 330, 'rgba(255,255,255,0.3)', 0);
      for (const [a, b, c, d] of DOTS) { const x = a * W, y = b * (fy - 200) + 20 * Math.sin(t * 1.3 + d * 6); g.globalAlpha = .5; disc(x, y, 6 + 8 * c, ['#FF8A3D', '#5B7CFA', '#3DDC84', '#FF4D6D'][Math.floor(d * 4)], 0); g.globalAlpha = 1; }
      ground(fy, '#F29E7B', '#E07F5C');
    },
    room(t, fy) {
      sky('#D7ECFF', '#BFDDF7');
      g.fillStyle = '#A9CDEB'; g.fillRect(-W, fy - 260, W * 3, 260);                       // wainscot
      const wx = W * .06, wy = fy - 820;                                               // window, left, behind the actor
      g.beginPath(); g.roundRect(wx, wy, 300, 340, 18); g.fillStyle = '#9AD9FF'; g.fill(); g.lineWidth = 14; g.strokeStyle = '#FFFFFF'; g.stroke();
      disc(wx + 70 + 12 * Math.sin(t * .2), wy + 80, 30, 'rgba(255,255,255,0.9)', 0);
      g.beginPath(); g.moveTo(wx + 150, wy); g.lineTo(wx + 150, wy + 340); g.moveTo(wx, wy + 170); g.lineTo(wx + 300, wy + 170); g.lineWidth = 10; g.strokeStyle = '#FFFFFF'; g.stroke();
      g.beginPath(); g.roundRect(W * .82, fy - 170, 110, 170, 16); g.fillStyle = '#E07F5C'; g.fill(); g.lineWidth = 7; g.strokeStyle = OL; g.stroke();   // plant pot
      for (const [dx, dy, r] of [[-30, -220, 60], [40, -250, 70], [5, -310, 60]]) disc(W * .82 + 55 + dx, fy + dy, r, '#4FAF5A', 6);
      ground(fy, '#C98B5E', '#A86D44');
      g.strokeStyle = 'rgba(120,70,40,0.35)'; g.lineWidth = 4; for (let i = 1; i < 6; i++) { g.beginPath(); g.moveTo(-W, fy + i * 110); g.lineTo(W * 2, fy + i * 110); g.stroke(); }
    },
    park(t, fy) {
      sky('#8FD3FF', '#E6F7FF');
      disc(W * .82, 260, 90, '#FFE45C', 0);
      for (const [a, b] of DOTS.slice(0, 4)) { const x = ((a * W + t * 22) % (W + 400)) - 200, y = 180 + b * 360; g.fillStyle = 'rgba(255,255,255,0.95)'; g.beginPath(); g.ellipse(x, y, 110, 40, 0, 0, 7); g.ellipse(x + 60, y - 25, 70, 40, 0, 0, 7); g.fill(); }
      g.fillStyle = '#9BDB7E'; g.beginPath(); g.ellipse(W * .2, fy + 40, 700, 260, 0, Math.PI, 2 * Math.PI); g.fill();
      g.fillStyle = '#7CCB6B'; g.beginPath(); g.ellipse(W * .95, fy + 60, 650, 330, 0, Math.PI, 2 * Math.PI); g.fill();
      g.fillStyle = '#8A5A3B'; g.fillRect(W * .82, fy - 420, 46, 420);
      for (const [dx, dy, r] of [[0, -470, 150], [-100, -380, 110], [100, -380, 110]]) disc(W * .82 + 23 + dx + 4 * Math.sin(t * 1.1 + dx), fy + dy, r, '#4FAF5A', 6);
      ground(fy, '#6CC05E', '#58A84C');
      g.fillStyle = '#E8D3A8'; g.beginPath(); g.moveTo(W * .35, fy + 14); g.lineTo(W * .65, fy + 14); g.lineTo(W * .95, H); g.lineTo(W * .05, H); g.fill();
    },
    city(t, fy) {
      sky('#FFB38A', '#FFE3BF');
      disc(W * .25, fy - 760, 110, 'rgba(255,240,200,0.9)', 0);
      const r = mulberry(17);
      for (let i = 0; i < 9; i++) {
        const w = 130 + r() * 90, h = 380 + r() * 520, x = i * 128 - 40, col = i % 2 ? '#6E5CA3' : '#5B4A8A';
        g.fillStyle = col; g.fillRect(x, fy - h, w, h);
        g.fillStyle = 'rgba(255,228,92,0.75)';
        for (let yy = fy - h + 40; yy < fy - 60; yy += 80) for (let xx = x + 22; xx < x + w - 30; xx += 46) if (r() > .45) g.fillRect(xx, yy, 24, 36);
      }
      ground(fy, '#3D3553', '#2C2640');
      g.fillStyle = '#F4F1E8'; for (let i = 0; i < 6; i++) g.fillRect(i * 220 - 60, fy + 230, 120, 16);
    },
    night(t, fy) {
      sky('#17123A', '#3E2F7F');
      for (const [a, b, c, d] of DOTS) { g.globalAlpha = .4 + .6 * Math.abs(Math.sin(t * (1 + c) + d * 6)); disc(a * W, b * (fy - 300), 3 + 4 * c, '#FFF6C9', 0); }
      g.globalAlpha = 1;
      disc(W * .78, 330, 100, '#FFF2B3', 0); disc(W * .78 + 40, 300, 90, '#2A2160', 0);
      g.fillStyle = '#2A2160'; g.beginPath(); g.ellipse(W * .3, fy + 40, 700, 240, 0, Math.PI, 2 * Math.PI); g.fill();
      ground(fy, '#231B4F', '#1A143D');
    },
  };

  // ---------- text ----------
  function fit(text, maxW, size) {
    let s = size; g.font = `bold ${s}px ${FONT}`;
    while (s > 24 && g.measureText(text).width > maxW) { s -= 2; g.font = `bold ${s}px ${FONT}`; }
    return s;
  }
  // a rounded label that pops in with scale k (0..1)
  function pill(text, x, y, size, k = 1, bg = '#FFFFFF', fg = OL, maxW = W - 120) {
    if (!text || k <= 0) return;
    const s = fit(text, maxW - 2 * size * .6, size), w = g.measureText(text).width + s * 1.2, h = s * 1.55;
    g.save(); g.translate(x, y); g.scale(k, k);
    g.beginPath(); g.roundRect(-w / 2 + 6, -h / 2 + 10, w, h, h / 2); g.fillStyle = 'rgba(31,26,46,0.25)'; g.fill();
    g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, h / 2); g.fillStyle = bg; g.fill(); g.lineWidth = 7; g.strokeStyle = OL; g.stroke();
    g.font = `bold ${s}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = fg; g.fillText(text, 0, 3);
    g.restore();
  }

  return { OL, FONT, LOOKS, BODIES, STYLES, SCALE, PROPS, BACKDROPS, disc, stroke, pill, fit, shade };
})();
