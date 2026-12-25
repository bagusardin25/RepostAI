'use strict';
// scenes.js — the page runtime for RepostAI animated shorts. It draws window.SHORT (the normalized plan, written per
// video by backend/pipeline/anim/kit.js) with the fixed templates below and the TOON library. Nothing here changes
// per video: Claude fills in data, never code. render(t) is a pure function of t (the kit's contract).
const SH = window.SHORT, FLOOR = Math.round(H * .64);   // feet line: 1229 at 1080x1920; captions sit on the ground below it

// ---------- per-scene actors, built once from data (constant, so render stays pure) ----------
function poseKeys(poses, dur, t0 = 0) {
  const list = (poses && poses.length ? poses : ['stand']).slice(0, 3);
  const keys = [[0, 'stand']];
  list.forEach((p, i) => keys.push([t0 + .12 + i * Math.max(.9, (dur - t0) / list.length), p, { in: .45, ease: i === 0 ? 'overshoot' : 'settle' }]));
  return keys;
}
const ACT = SH.scenes.map((s) => {
  const dur = s.end - s.start, B = TOON.BODIES[s.character] || TOON.BODIES.pip;
  const a = { dur, body: B };
  if (s.template === 'hook') {
    const stop = Math.min(1.3, dur * .4), W0 = rig.walk(B, { t0: 0, t1: stop, period: .7 }), end = W0.end();
    a.stop = stop; a.dx = (u) => W0.x(u) - end;            // figure units: walks in from the left and stops on its mark
    a.track = rig.track(B, [[0, W0], [stop, s.poses[0] || 'look', { in: .4, ease: 'overshoot' }]]
      .concat(s.poses[1] ? [[stop + 1.1, s.poses[1], { in: .45, ease: 'settle' }]] : []));
  } else if (s.template === 'list') {
    a.track = rig.track(B, [[0, 'stand'], [.15, 'point', { in: .4, ease: 'overshoot' }]]);
  } else if (s.template === 'compare') {
    a.track = rig.track(B, poseKeys([s.poses[0] || 'lookDown'], dur));
    const P = TOON.BODIES[s.partner] || B;
    a.partnerBody = P;
    a.partnerTrack = rig.track(P, poseKeys([s.poses[1] || 'cheer'], dur, .5));
  } else if (s.template === 'outro') {
    a.track = rig.track(B, [[0, 'stand'], [.1, 'wave', { in: .4, ease: 'overshoot' }]]);
  } else {
    a.track = rig.track(B, poseKeys(s.poses, dur));
  }
  return a;
});

const sceneIndex = (t) => { for (let i = 0; i < SH.scenes.length; i++) if (t < SH.scenes[i].end) return i; return SH.scenes.length - 1; };
const pop = (u) => u <= 0 ? 0 : rig.EASE.overshoot(clamp(u));

// one character: idle breathing, blinks, and a talking mouth while `talk` is on
function actor(id, B, pose, x, t, o = {}) {
  const k = (TOON.SCALE[id] || 1.2) * (o.scale || 1), seed = id === 'juno' ? .37 : 0;
  const breathe = { spine: 1.6 * Math.sin(t * 2.1 + seed * 9), neck: 1.4 * Math.sin(t * 2.1 + 1 + seed * 9) };
  const bt = (t * .33 + seed) % 1, blink = bt < .035 ? Math.sin(bt / .035 * Math.PI) : 0;
  const mouth = o.talk ? .25 + .75 * Math.abs(Math.sin(t * 11.5 + seed * 5)) * (.6 + .4 * Math.sin(t * 3.1)) : 0;
  g.save(); g.translate(x, FLOOR); g.scale(k, k);
  rig.draw(B, { ...rig.add(pose, breathe), blink, mouth, face: o.face ?? 1, x: o.dx || 0 }, TOON.STYLES[id] || TOON.STYLES.pip, { name: o.name || id, enter: o.enter });
  g.restore();
}
function shadow(x, w) { g.fillStyle = 'rgba(31,26,46,0.18)'; g.beginPath(); g.ellipse(x, FLOOR + 8, w, w * .16, 0, 0, 2 * Math.PI); g.fill(); }
function prop(name, x, y, s, k, t) {
  if (!name || name === 'none' || k <= 0 || !TOON.PROPS[name]) return;
  g.save(); g.translate(x, y + 10 * Math.sin(t * 2.4)); g.scale(k, k); g.rotate(.06 * Math.sin(t * 1.7));
  TOON.PROPS[name](0, 0, s); g.restore();
  cast('prop:' + name, x - s / 2, y - s / 2, s, s);
}
function burst(x, y, r, u, col = '#FFFFFF') {
  if (u <= 0 || u >= 1) return;
  g.save(); g.globalAlpha = Math.min(1, u * 5) * (1 - u); g.strokeStyle = col; g.lineCap = 'round'; g.lineWidth = 12;
  for (let i = 0; i < 10; i++) { const a = i * Math.PI / 5; g.beginPath(); g.moveTo(x + Math.cos(a) * r * (.6 + u * .6), y + Math.sin(a) * r * (.6 + u * .6)); g.lineTo(x + Math.cos(a) * r * (.8 + u), y + Math.sin(a) * r * (.8 + u)); g.stroke(); }
  g.restore();
}
function bubble(x, y, mark, k) {
  if (k <= 0) return;
  g.save(); g.translate(x, y); g.scale(k, k);
  g.beginPath(); g.ellipse(0, 0, 70, 62, 0, 0, 2 * Math.PI); g.moveTo(-30, 50); g.lineTo(-60, 100); g.lineTo(-2, 58);
  g.fillStyle = '#FFFFFF'; g.fill(); g.lineWidth = 7; g.strokeStyle = TOON.OL; g.stroke();
  g.font = `bold 84px ${TOON.FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = mark === '!' ? '#FF4D6D' : '#5B7CFA'; g.fillText(mark, 0, 6);
  g.restore();
}
// the mouth moves while the scene's line plays: the narrator's span when there is one, else most of the scene
let TALK = null;
const talking = (u, dur) => TALK ? u >= TALK[0] && u <= TALK[1] : u > .25 && u < dur - .3;

// ---------- templates: draw(scene, actors, u = time in scene, t = video time) ----------
const TEMPLATES = {
  hook(s, a, u, t) {
    const x = W * .36, stop = a.stop, k = TOON.SCALE[s.character] || 1.2, dx = a.dx(u);
    shadow(x + dx * k, 150);
    actor(s.character, a.body, a.track(u), x, t, { dx, talk: u > stop + .2 && talking(u, a.dur), enter: u < stop });
    const pk = pop((u - stop - .1) / .5);
    burst(W * .74, H * .42, 190, (u - stop - .1) / .7, '#FFFFFF');
    prop(s.prop && s.prop !== 'none' ? s.prop : 'question', W * .74, H * .42, 260, pk, t);
    bubble(W * .54, H * .23, s.prop === 'question' ? '!' : '?', pop((u - stop - .35) / .45));
  },
  explain(s, a, u, t) {
    shadow(W * .32, 150);
    actor(s.character, a.body, a.track(u), W * .32, t, { talk: talking(u, a.dur) });
    prop(s.prop, W * .74, H * .42, 250, pop((u - .3) / .5), t);
    if (s.prop && s.prop !== 'none') burst(W * .74, H * .42, 170, (u - .3) / .6);
    TOON.pill(s.text, W / 2, H * .2, 64, pop((u - .15) / .45));
  },
  list(s, a, u, t) {
    shadow(W * .2, 120);
    actor(s.character, a.body, a.track(u), W * .2, t, { talk: talking(u, a.dur), scale: .82 });
    TOON.pill(s.text, W / 2, H * .19, 60, pop((u - .1) / .45), '#FFE45C');
    const n = s.items.length, step = Math.min(1.4, (a.dur - .6) / Math.max(1, n)), top = H * .26, gap = Math.min(200, (FLOOR - 40 - top) / Math.max(1, n));
    s.items.forEach((it, i) => {
      const k = pop((u - .35 - i * step) / .45); if (k <= 0) return;
      const cx = W * .66, cy = top + gap * (i + .5), w = 600, h = Math.min(170, gap - 24);
      g.save(); g.translate(cx, cy); g.scale(k, k);
      g.beginPath(); g.roundRect(-w / 2 + 6, -h / 2 + 10, w, h, 34); g.fillStyle = 'rgba(31,26,46,0.22)'; g.fill();
      g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, 34); g.fillStyle = '#FFFFFF'; g.fill(); g.lineWidth = 7; g.strokeStyle = TOON.OL; g.stroke();
      if (TOON.PROPS[it.icon]) TOON.PROPS[it.icon](-w / 2 + h * .55, 0, h * .7);
      const fs = TOON.fit(it.label, w - h * 1.25, 52);
      g.font = `bold ${fs}px ${TOON.FONT}`; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = TOON.OL; g.fillText(it.label, -w / 2 + h * 1.1, 3);
      g.restore();
      cast('item' + i, cx - w / 2, cy - h / 2, w, h);
    });
  },
  compare(s, a, u, t) {
    const L = s.left || {}, Rt = s.right || {};
    g.fillStyle = 'rgba(70,90,160,0.20)'; g.fillRect(0, 0, W / 2, H);
    g.fillStyle = 'rgba(255,200,90,0.20)'; g.fillRect(W / 2, 0, W / 2, H);
    g.fillStyle = TOON.OL; g.fillRect(W / 2 - 5, 0, 10, H);
    TOON.pill(L.label, W * .25, H * .2, 54, pop((u - .1) / .45), '#DDE6FF', TOON.OL, W / 2 - 30);
    TOON.pill(Rt.label, W * .75, H * .2, 54, pop((u - .55) / .45), '#FFF1C2', TOON.OL, W / 2 - 30);
    prop(L.prop, W * .25, H * .31, 190, pop((u - .25) / .45), t);
    prop(Rt.prop, W * .75, H * .31, 190, pop((u - .7) / .45), t + 1);
    shadow(W * .25, 110); shadow(W * .75, 110);
    actor(s.character, a.body, a.track(u), W * .22, t, { scale: .78, talk: talking(u, a.dur) && u < a.dur / 2, name: 'left' });
    actor(s.partner || s.character, a.partnerBody, a.partnerTrack(u), W * .78, t, { scale: .78, face: -1, talk: talking(u, a.dur) && u >= a.dur / 2, name: 'right' });
    const vk = pop((u - .4) / .4);
    if (vk > 0) { g.save(); g.translate(W / 2, H * .42); g.scale(vk, vk); TOON.disc(0, 0, 72, '#FF4D6D'); g.font = `bold 62px ${TOON.FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#FFFFFF'; g.fillText('VS', 0, 4); g.restore(); }
  },
  outro(s, a, u, t) {
    shadow(W * .5, 150);
    actor(s.character, a.body, rig.add(a.track(u), { foreN: 22 * Math.sin(u * 9) * seg(u, .4, .7) }), W * .5, t, { talk: talking(u, a.dur) });
    TOON.pill(s.text || 'Follow for more!', W / 2, H * .2, 70, pop((u - .2) / .45), '#FF4D6D', '#FFFFFF');
    for (let i = 0; i < 6; i++) {
      const v = (u * .5 + i / 6) % 1, k = pop((u - .3 - i * .12) / .4);
      if (k > 0) { g.save(); g.globalAlpha = 1 - v; g.translate(W * (.2 + .12 * i) + 30 * Math.sin(u * 2 + i), FLOOR - 200 - v * 700); g.scale(k * .6, k * .6); TOON.PROPS[i % 2 ? 'heart' : (s.prop && s.prop !== 'none' ? s.prop : 'star')](0, 0, 120); g.restore(); }
    }
  },
};

function render(t) {
  g = MAIN; g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.filter = 'none';
  const i = sceneIndex(t), s = SH.scenes[i], a = ACT[i], u = t - s.start;
  TALK = s.talk ? [s.talk[0] - s.start, s.talk[1] - s.start] : null;   // set from data every frame: render stays pure
  const z = 1 + .035 * sstep(u / a.dur);                   // a slow push-in on every scene
  g.save(); g.translate(W / 2, FLOOR); g.scale(z, z); g.translate(-W / 2, -FLOOR);
  (TOON.BACKDROPS[s.backdrop] || TOON.BACKDROPS.studio)(t, FLOOR);
  (TEMPLATES[s.template] || TEMPLATES.explain)(s, a, u, t);
  g.restore();
  // a quick white flash into every scene after the first, and a fade at the very end
  const f = i > 0 ? 1 - seg(u, 0, .16) : 0, e = seg(t, TL.duration - .4, TL.duration - .03);
  if (f > 0) { g.fillStyle = `rgba(255,255,255,${f * .7})`; g.fillRect(0, 0, W, H); }
  if (e > 0) { g.fillStyle = `rgba(20,16,36,${e})`; g.fillRect(0, 0, W, H); }
}

window.READY = (async () => {
  await document.fonts.load(`bold 64px ${TOON.FONT}`, 'Aa');
  return [document.fonts.check('bold 20px Arial')];
})();
