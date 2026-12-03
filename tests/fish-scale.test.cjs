const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const core = require('../core.js');

const context = {
  window: {
    PondCore: core,
    PondArt: { halfWidth: () => 1, girthOf: () => .5 }
  }
};
vm.runInNewContext(fs.readFileSync(require.resolve('../scene.js'), 'utf8'), context);
const { PondScene } = context.window.PondScene;

function pond(seed = 7) {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const w = 1672, h = 941;
  const drawn = [];
  const R = {
    kind: 'webgl2', turn: 0,
    imageToScreen: (x, y) => [x / 2560 * w, y / 1440 * h],
    sprites: { fin: { w: 20, h: 20, ppu: 2, px: .5, py: .5 }, finMoto: { w: 20, h: 20, ppu: 2, px: .5, py: .5 } },
    sprite() {},
    fish(layer, cell, pose, s, cx, cy, k, color, fog, dx = 0, dy = 0) { drawn.push({ layer, k, cx, cy, dx, dy }); }
  };
  const sim = new core.PondSimulation([core.createFish(0, rnd)], w, h, rnd, [], false);
  sim.scale = Math.max(.66, Math.min(1.25, Math.min(w, h) / 720));
  const scene = new PondScene(R, sim, rnd);
  scene.layout(w, h);
  scene.setSeason('dragon');
  scene.look = { water: [.2, .5, .6, 1], shadowDir: [.7, .72] };
  scene.frameDt = 1 / 60;
  const f = sim.fish[0];
  f.amp = .3; f.phase = 0; f.depth = .5;
  return { scene, sim, f, drawn, w, h };
}

function place(scene, sim, f, x, y, w, h) {
  f.x = x / 2560; f.y = y / 1440; f.spine = null;
  core.updateSpine(f, f.size * sim.scale, w, h);
}

test('龙门鱼仍画在清晰的水下层，不做虚化', () => {
  const { scene, sim, f, drawn, w, h } = pond();
  place(scene, sim, f, 1250, 430, w, h);
  scene.koi(f, 0);
  assert.ok(drawn.length > 0, '应画出鱼体');
  assert.ok(drawn.filter(d => d.layer !== 'shadow').every(d => d.layer === 'under'), `鱼身和鱼鳍应直接画在水下层，实际 ${drawn.map(d => d.layer)}`);
  assert.ok(drawn.some(d => d.layer === 'under'), '鱼体必须真的被画出来');
});

test('脚本化抬升是整条鱼平移，不是把缩放中心抬高（那样会被 k 吃掉八成）', () => {
  const { scene, sim, f, drawn, w, h } = pond();
  place(scene, sim, f, 1250, 430, w, h);
  scene.koi(f, 0, { lift: 0 });
  const swim = drawn[drawn.length - 1], swimShadow = drawn.filter(d => d.layer === 'shadow').pop();
  scene.koi(f, 0, { lift: 32 });
  const leaping = drawn[drawn.length - 1], leapShadow = drawn.filter(d => d.layer === 'shadow').pop();
  assert.equal(leaping.cy, swim.cy, '缩放中心必须留在水面，否则抬升会被 k 压缩');
  assert.equal(leaping.cx, swim.cx, '跃起不能在水平方向缩放游动位置');
  assert.ok(-leaping.dy >= 26, `整鱼抬升应至少 26px，实际 ${(-leaping.dy).toFixed(1)}px`);
  assert.equal(leapShadow.dy, swimShadow.dy, '影子留在水面，不跟着跳起来');
});

test('同一位置的鱼即使深度抖动，画出的尺寸也连续变化', () => {
  const { scene, sim, f, drawn, w, h } = pond();
  place(scene, sim, f, 1250, 430, w, h);
  const sizes = [];
  for (let i = 0; i < 120; i++) {
    f.depth = i % 2 ? .08 : .92;  // 极端逐帧抖动，模拟遮挡/水深读数跳变
    scene.koi(f, 0);
    sizes.push(drawn[drawn.length - 1].k);
  }
  let maxStep = 0;
  for (let i = 1; i < sizes.length; i++) maxStep = Math.max(maxStep, Math.abs(sizes[i] - sizes[i - 1]));
  assert.ok(maxStep < .04, `逐帧尺寸跳变过大：${maxStep.toFixed(3)}`);
  assert.ok(Math.max(...sizes) - Math.min(...sizes) < .1, `同一位置尺寸范围过宽：${Math.min(...sizes).toFixed(2)}~${Math.max(...sizes).toFixed(2)}`);
});

test('龙门上下潭按实时透视近大远小，但不过分夸张', () => {
  const { scene, sim, f, drawn, w, h } = pond();
  f.depth = .5;
  place(scene, sim, f, 1250, 430, w, h);
  for (let i = 0; i < 200; i++) scene.koi(f, 0);
  const upper = drawn[drawn.length - 1].k;
  place(scene, sim, f, 700, 1200, w, h);
  for (let i = 0; i < 200; i++) scene.koi(f, 0);
  const lower = drawn[drawn.length - 1].k;
  const ratio = lower / upper;
  assert.ok(ratio > 1.25 && ratio < 1.8, `上下潭透视比 ${ratio.toFixed(2)} 应明显但不过分`);
});

test('巡游中的锦鲤身体呈 S 形摆动，而不是一根直棍', () => {
  const { sim, f, w, h } = pond();
  f.cruise = .7;
  const scratch = new Float32Array((core.BODY.segments + 1) * 4);
  const bends = [];
  for (let frame = 0; frame < 30 * 30; frame++) {
    sim.step(1 / 30);
    if (frame % 10) continue;
    const p = core.fishPose(f, f.size * sim.scale, scratch), n = core.BODY.segments;
    const ax = p[0], ay = p[1], bx = p[n * 4], by = p[n * 4 + 1];
    const dx = bx - ax, dy = by - ay, d = Math.hypot(dx, dy) || 1;
    for (const j of [4, 8, 12]) {
      bends.push(Math.abs((p[j * 4] - ax) * dy - (p[j * 4 + 1] - ay) * dx) / d);
    }
  }
  const avg = bends.reduce((a, b) => a + b, 0) / bends.length;
  assert.ok(avg > 4, `身体横向弯曲平均仅 ${avg.toFixed(1)}px，看起来仍是直的`);
  assert.ok(Math.max(...bends) > 14, `尾段摆幅仅 ${Math.max(...bends).toFixed(1)}px，摆尾不明显`);
  assert.ok(f.amp > .4, `巡游摆幅系数 ${f.amp.toFixed(2)} 过低`);
});

// The gate's channels are barely wider than a koi, so a "pose must stay a whole half-body inside
// the shoreline" guard fired on most frames there and rebuilt a straight spine each time. The tail
// then snapped back to straight every frame, which read on screen as a stuttering tailbeat.
test('上方水域尾摆逐帧连续：不逐帧重建脊柱，尾尖不跳帧', () => {
  let s = 11;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const w = 1672, h = 941, DW = core.DESIGN_SPACE.width, DH = core.DESIGN_SPACE.height;
  const sim = new core.PondSimulation(
    Array.from({ length: 24 }, (_, i) => core.createFish(i, rnd)), w, h, rnd, [], false);
  sim.scale = Math.max(.66, Math.min(1.25, Math.min(w, h) / 720));
  sim.setHabitat(new core.PondHabitat(w, h, (x, y) => [x / DW * w, y / DH * h], core.POND_MAPS.dragon));

  const trail = new Map(), steps = [], accels = [];
  let resets = 0, upperFrames = 0;
  for (let frame = 0; frame < 60 * 20; frame++) {
    const before = sim.fish.map(f => ({ spine: f.spine, y: f.y }));
    sim.step(1 / 60);
    for (let i = 0; i < sim.fish.length; i++) {
      const f = sim.fish[i], b = before[i];
      if (b.spine && f.spine !== b.spine) resets++;
      // Only compare consecutive frames of the same koi inside the upper pool: crossing the
      // threshold would otherwise count as a teleport.
      if (!(f.y < .45 && b.y < .45)) { trail.delete(f.id); continue; }
      upperFrames++;
      const pose = core.fishPose(f, f.size * sim.scale), tip = core.BODY.segments * 4;
      // Measure the tail in the koi's own frame, not on screen: a fish that dodges a neighbour
      // moves its tail far in screen space without its shape changing at all, and counting that as
      // a jump made this test fail on perfectly smooth swimming. In body coordinates a rebuilt
      // straight spine shows up immediately (the tail snaps back onto the axis), while a dodge
      // barely registers.
      const c = Math.cos(f.angle), si = Math.sin(f.angle);
      const dx = pose[tip] - f.x * w, dy = pose[tip + 1] - f.y * h;
      const tx = dx * c + dy * si, ty = -dx * si + dy * c, prev = trail.get(f.id);
      if (prev) {
        const step = Math.hypot(tx - prev.x, ty - prev.y);
        steps.push(step);
        if (prev.step !== undefined) accels.push(Math.abs(step - prev.step));
        trail.set(f.id, { x: tx, y: ty, step });
      } else trail.set(f.id, { x: tx, y: ty });
    }
  }
  const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)];
  assert.ok(steps.length > 8000, `上方水域样本不足：${steps.length}`);
  assert.ok(resets <= 5, `20 秒内重建脊柱 ${resets} 次（${upperFrames} 鱼帧），尾摆会被打断`);
  // p90, not p99: a koi dodging a neighbour swings her tail hard for a frame or two, and that is
  // real motion. A spine reset deforms *most* frames, so it shows up in the middle of the spread.
  assert.ok(pct(steps, .9) < 6, `鱼体自身形变 p90 达 ${pct(steps, .9).toFixed(2)}px，出现跳帧`);
  assert.ok(pct(accels, .9) < 3, `鱼体形变速度突变 p90 达 ${pct(accels, .9).toFixed(2)}px，摆动不连续`);
});
