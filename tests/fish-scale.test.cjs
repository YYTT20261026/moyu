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

test('透视线让鱼身真正形变：头端收短、尾端拉长，而不是整条等比缩放', () => {
  const { warpSpineForPerspective } = context.window.PondScene;
  const n = core.BODY.segments;
  // 鱼中心在消失点正下方 300px，脊骨从朝消失点的头（y 小）延伸到远离的尾（y 大）。
  const cx = 800, cy = 600, vx = 800, vy = 300;
  const pose = new Float32Array((n + 1) * 4);
  for (let i = 0; i <= n; i++) { pose[i * 4] = cx; pose[i * 4 + 1] = cy - 60 + i * 120 / n; }
  const seg = (p, i) => Math.hypot(p[(i + 1) * 4] - p[i * 4], p[(i + 1) * 4 + 1] - p[i * 4 + 1]);
  const headBefore = seg(pose, 0), tailBefore = seg(pose, n - 1), before = seg(pose, 0);
  warpSpineForPerspective(pose, cx, cy, vx, vy);
  const headAfter = seg(pose, 0), tailAfter = seg(pose, n - 1);
  assert.ok(headAfter < headBefore, `头段应收短：${headBefore} → ${headAfter}`);
  assert.ok(tailAfter > tailBefore, `尾段应拉长：${tailBefore} → ${tailAfter}`);
  assert.ok(tailAfter / headAfter > 1.15, `头尾比例应看得出来：${(tailAfter / headAfter).toFixed(2)}`);
  assert.ok(seg(pose, Math.floor(n / 2)) > 0 && seg(pose, Math.floor(n / 2)) < before * 1.4, '形变不应把中段拉爆');
});

test('默认透视线（消失点在画面上沿）不触发形变，四季鱼身保持原样', () => {
  const source = fs.readFileSync(require.resolve('../scene.js'), 'utf8');
  assert.match(source, /persp\.vanish\[1\]\) > \.01/, '消失点贴近上沿时跳过形变');
});

test('横着游的鱼也按透视收窄：靠近消失点那半边变细，远离那半边变宽', () => {
  const { warpSpineForPerspective } = context.window.PondScene;
  const n = core.BODY.segments;
  const cx = 800, cy = 600, vx = 400, vy = 600;   // 消失点在鱼的正左侧
  const pose = new Float32Array((n + 1) * 4);
  for (let i = 0; i <= n; i++) {
    // 鱼头在左（靠近消失点），尾在右（远离）；法线初始为单位向量。
    pose[i * 4] = cx - 60 + i * 120 / n; pose[i * 4 + 1] = cy;
    pose[i * 4 + 2] = 0; pose[i * 4 + 3] = 1;
  }
  warpSpineForPerspective(pose, cx, cy, vx, vy);
  const widthAt = i => Math.hypot(pose[i * 4 + 2], pose[i * 4 + 3]);
  assert.ok(widthAt(0) < 1, `鱼头应收窄：${widthAt(0).toFixed(3)}`);
  assert.ok(widthAt(n) > 1, `鱼尾应放宽：${widthAt(n).toFixed(3)}`);
  assert.ok(widthAt(n) / widthAt(0) > 1.3, `头尾宽度差应看得出来：${(widthAt(n) / widthAt(0)).toFixed(2)}`);
});

test('近端增益可调：仙池收窄近处放大，远端与其他场景保持一致', () => {
  const far = core.creatureView(0), near = core.creatureView(1);
  const source = fs.readFileSync(require.resolve('../scene.js'), 'utf8');
  const m = source.match(/XIAN_NEAR_GAIN\s*=\s*(\.\d+)/);
  assert.ok(m, '仙池近端增益是单一可调常量');
  const gain = Number(m[1]);
  const nearSoft = core.creatureView(1, gain);
  assert.equal(far.k, .70, '远端仍是最小的 .70');
  assert.equal(near.k, 1.22, '默认近端保持 1.22，其他场景不受影响');
  assert.ok(nearSoft.k < near.k, `收窄后近处更小：${nearSoft.k.toFixed(2)} < ${near.k.toFixed(2)}`);
  assert.ok(nearSoft.k > far.k, '近处仍比远处大，远近差还在');
  assert.ok(gain >= .2 && gain <= .52, `增益须落在标注器滑块范围内：${gain}`);
  // 近端增益是场景实例属性，标注器可覆盖；默认值按场景取（仙池可调、其它 .52）。
  assert.match(source, /NEAR_GAIN\s*=\s*\{\s*xian:\s*XIAN_NEAR_GAIN\s*\}/, '默认增益按场景映射');
  assert.match(source, /this\.nearGain = NEAR_GAIN\[this\.season\] \|\| \.52/, '切场景时重置为该场景默认增益');
  assert.match(source, /creatureView\(this\.surfaceDepth\(cx, cy\), this\.nearGain, this\.farScale\)/, '锦鲤用实例上的近端增益和远端基准');

  // 标注器：滑块 → 状态 → 实时预览消息；导出时给出写回值。
  const editor = fs.readFileSync(require.resolve('../occluder-editor.html'), 'utf8');
  assert.match(editor, /id="near-gain"[^>]*type="range"/, '透视面板要有近端增益滑块');
  assert.match(editor, /nearGain: S\.nearGain/, '实时预览消息须带上近端增益');
  assert.match(editor, /document\.getElementById\('near-gain'\)\.oninput/, '滑块调整要触发更新');

  // 运行时：消息里的 nearGain 落到场景实例，下一帧生效。
  const app = fs.readFileSync(require.resolve('../app.js'), 'utf8');
  assert.match(app, /scene\.nearGain = clamp\(d\.nearGain, \.2, \.52\)/, '预览消息要覆盖场景的近端增益');
});

test('远端缩放独立可调：压小远处鱼，近端增益与近处大小不受影响', () => {
  // 核心公式 farScale + nearGain * t：默认与老公式一致，单独改 farScale 只动远端。
  assert.equal(core.creatureView(0).k, .70, '默认远端基准 .70');
  assert.equal(core.creatureView(1).k, 1.22, '默认近端仍是 1.22');
  const oldNear = core.creatureView(1, .22).k;
  const farSmall = core.creatureView(0, .22, .50);
  const nearSame = core.creatureView(1, .22, .50);
  assert.equal(farSmall.k, .50, '远端缩到 .50');
  assert.equal(nearSame.k, oldNear, '近端大小不随远端缩放改变');
  assert.ok(farSmall.k < core.creatureView(0, .22).k, '远处鱼确实变小');
  assert.ok(nearSame.k > farSmall.k, '远近差拉大');

  const source = fs.readFileSync(require.resolve('../scene.js'), 'utf8');
  assert.match(source, /XIAN_FAR_SCALE\s*=\s*\.\d+/, '仙池远端基准是单一可调常量');
  assert.match(source, /FAR_SCALE\s*=\s*\{\s*xian:\s*XIAN_FAR_SCALE\s*\}/, '默认远端基准按场景映射');
  assert.match(source, /this\.farScale = FAR_SCALE\[this\.season\] \|\| \.70/, '切场景时重置远端基准');

  const editor = fs.readFileSync(require.resolve('../occluder-editor.html'), 'utf8');
  assert.match(editor, /id="far-scale"[^>]*type="range"/, '透视面板要有远端缩放滑块');
  assert.match(editor, /farScale: S\.farScale/, '实时预览消息须带上远端缩放');
  assert.match(editor, /document\.getElementById\('far-scale'\)\.oninput/, '滑块调整要触发更新');
  assert.match(editor, /creatureView\(t, S\.nearGain, S\.farScale\)/, '标注器示意鱼用同一套缩放');

  const app = fs.readFileSync(require.resolve('../app.js'), 'utf8');
  assert.match(app, /scene\.farScale = clamp\(d\.farScale, \.3, \.7\)/, '预览消息要覆盖场景的远端基准');
});

test('仙池无导航、避岸余量按标注边界（6px 绝对余量）', () => {
  const map = core.POND_MAPS.xian;
  assert.equal(map.nav, null, '仙池不设导航点，鱼在水域内自由巡游');
  assert.equal(map.fishMarginPx, 6, '仙池用绝对像素余量，贴着标注边界游');

  const src = fs.readFileSync(require.resolve('../core.js'), 'utf8');
  assert.match(src, /Number\.isFinite\(map\.fishMarginPx\)\?map\.fishMarginPx:null/, 'habitat 接受 0/1 这类绝对余量');
  assert.match(src, /Number\.isFinite\(this\.habitat\?\.fishMarginPx\)/, 'fishMargin 优先采用绝对余量');
  assert.doesNotMatch(src, /fishMarginScale\?\.fishMarginScale\|\|1/, '不能用 || 把 0 当假值回退成 1');

  // 运行时：造一条鱼，余量必须是 1，而不是按身长换算的几十像素。
  const habitat = new core.PondHabitat(map.width, map.height, (x, y) => [x, y], map);
  const fish = core.createFish(0, core.randomSeed(7));
  fish.size = .72;
  const sim = new core.PondSimulation([fish], map.width, map.height);
  sim.habitat = habitat;
  assert.equal(sim.fishMargin(fish), 6, '仙池鱼的避岸余量为 6px');
  // 龙门等场景没有绝对余量时仍按鱼身换算，不受影响。
  const dragon = core.POND_MAPS.dragon;
  const dHab = new core.PondHabitat(dragon.width, dragon.height, (x, y) => [x, y], dragon);
  sim.habitat = dHab;
  assert.ok(sim.fishMargin(fish) > 6, '其它场景仍按身长换算余量');
});
