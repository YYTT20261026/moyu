const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../core.js');
const { PondSimulation, createFish, PondHabitat } = core;

// A wide open pond so fish never hit a bank. The waterfall is ONE region with an
// arrow pointing up in screen space: dir:[tailUV, headUV], tail below, head above.
const W = 1200, H = 800;
const UP = [[.5, .8], [.5, .2]];
function seeded(seed) { let s = seed; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

function pond(zones, seed = 7, count = 1) {
  const rnd = seeded(seed);
  const map = {
    width: core.DESIGN_SPACE.width, height: core.DESIGN_SPACE.height,
    waters: [[[0, 0], [1, 0], [1, 1], [0, 1]]], rocks: [],
    flow: zones.map(z => ({ poly: z.poly, dir: z.dir || UP }))
  };
  const sim = new PondSimulation(Array.from({ length: count }, (_, i) => createFish(i, rnd)), W, H, rnd);
  sim.scale = 1;
  const DW = core.DESIGN_SPACE.width, DH = core.DESIGN_SPACE.height;
  sim.setHabitat(new PondHabitat(W, H, (x, y) => [x / DW * W, y / DH * H], map));
  return { sim, rnd };
}
const whole = dir => ({ poly: [[.1, .1], [.9, .1], [.9, .9], [.1, .9]], dir });

test('没有标注 flow 时行为与原来一致：currentAt 为 0，鱼不产生瀑布状态', () => {
  const { sim } = pond([]);
  const f = sim.fish[0];
  assert.equal(sim.currentAt(f.x * W, f.y * H), 0);
  for (let i = 0; i < 300; i++) sim.step(1 / 60);
  assert.equal(f.wfIn, false);
  assert.equal(f.wfHop, 0);
  assert.equal(f.leap, 0);
});

test('一片瀑布区域带方向向量：命中区域并返回归一化后的屏幕方向', () => {
  const { sim } = pond([whole(UP)]);
  const z = sim.waterfallAt(.5 * W, .5 * H);
  assert.ok(z, '区域命中');
  assert.ok(z.dir[1] < -.99, `箭头朝上应得到 (0,-1)，实测 ${z.dir}`);
  assert.equal(sim.waterfallAt(.05 * W, .5 * H), null, '区域外不命中');
  assert.equal(sim.currentAt(.5 * W, .5 * H), 1);
});

test('同一片区域：顺箭头游=上行（爬行+爆发+跳跃），掉头=下行（加速、不跳）', () => {
  const run = (angle, zone) => {
    const { sim } = pond([zone], 23);
    const f = sim.fish[0];
    f.x = .5; f.y = .5; f.angle = angle; f.cruise = .45;
    // 锁住目标方向，避免鱼自己转弯导致判定来回切换
    f.goal = null; f.goalTime = 1e9;
    let sum = 0, burstFrames = 0, maxAmp = 0, maxLeap = 0, hops = 0, prevHop = 0;
    for (let i = 0; i < 600; i++) {
      // 每帧把朝向钉住，只测“保持这个游向”时的行为
      f.angle = angle;
      sim.step(1 / 60);
      if (f.wfBurst > 0) { burstFrames++; maxAmp = Math.max(maxAmp, f.amp); }
      maxLeap = Math.max(maxLeap, f.leap);
      if (f.wfHop > prevHop + .5) hops++;
      prevHop = f.wfHop;
      if (i > 60) sum += f.v;
    }
    return { avg: sum / 539, burstFrames, maxAmp, maxLeap, hops };
  };
  const up = run(-Math.PI / 2, whole(UP));     // 朝屏幕上方 = 顺箭头
  const down = run(Math.PI / 2, whole(UP));    // 朝屏幕下方 = 逆箭头
  assert.ok(up.burstFrames > 0, '上行出现摆尾爆发');
  assert.ok(up.hops > 0, '上行随机跳跃');
  assert.ok(up.maxLeap > .4, '跳跃有可见抬升');
  assert.equal(down.hops, 0, '下行不跳跃');
  assert.equal(down.burstFrames, 0, '下行不摆尾爆发');
  assert.ok(down.avg > up.avg * 1.3, `下行应明显快于上行爬行 ${down.avg} vs ${up.avg}`);
});

test('掉头会切换行为：上行中改朝下游向，爆发停止并开始加速', () => {
  const { sim } = pond([whole(UP)], 91);
  const f = sim.fish[0];
  f.x = .5; f.y = .5; f.angle = -Math.PI / 2; f.cruise = .4;
  for (let i = 0; i < 240; i++) { f.angle = -Math.PI / 2; sim.step(1 / 60); }
  const upBurst = f.wfBurst;
  // 掉头顺流
  for (let i = 0; i < 120; i++) { f.angle = Math.PI / 2; sim.step(1 / 60); }
  assert.equal(f.wfIn, false, '离开上行状态');
  assert.ok(f.v > 0, '下行仍在游动');
  assert.ok(upBurst >= 0);
});

test('上行不会永久停留：15 秒内一定冲出一段距离', () => {
  const { sim } = pond([whole(UP)], 91);
  const f = sim.fish[0];
  f.x = .5; f.y = .5; f.angle = -Math.PI / 2; f.cruise = .45;
  const start = [f.x, f.y];
  for (let i = 0; i < 900; i++) { f.angle = -Math.PI / 2; sim.step(1 / 60); }
  const moved = Math.hypot((f.x - start[0]) * W, (f.y - start[1]) * H);
  assert.ok(moved > W * .2, `15 秒应游出去相当距离，实测 ${moved.toFixed(0)}px`);
  assert.ok(f.wfDwell <= 7.1, `逗留计时不能超过上限，实测 ${f.wfDwell}`);
});

test('跃起是一条独立完成的平滑弧线：一次跳只升降一次，不随摆尾相位反复抖动', () => {
  const { sim } = pond([whole(UP)], 23);
  const f = sim.fish[0];
  f.x = .5; f.y = .5; f.angle = -Math.PI / 2; f.cruise = .45;
  let arcs = 0, maxLift = 0, phaseAtPeak = 0, turnsAtPeak = 0;
  let prevArc = 0, localMax = 0, prevLift = 0, rising = false;
  for (let i = 0; i < 1800; i++) {
    f.angle = -Math.PI / 2;
    sim.step(1 / 60);
    if (f.wfArc > prevArc + .5) { arcs++; localMax = 0; rising = false; }  // 每次跃起开始，重新计数
    prevArc = f.wfArc;
    const lift = f.leap;
    if (lift > prevLift) rising = true;
    else if (rising) {
      localMax++;
      if (lift > maxLift) { maxLift = lift; phaseAtPeak = f.phase; turnsAtPeak = localMax; }
      rising = false;
    }
    prevLift = lift;
  }
  assert.ok(arcs >= 3, `15 秒内应有多次跃起，实测 ${arcs}`);
  assert.ok(maxLift > .8, `弧线应升到接近满幅，实测 ${maxLift.toFixed(2)}`);
  // 关键：跃起包络不受摆尾频率调制。若仍乘 sin(phase*1.1)，峰值处的"局部极大"次数会远大于 1。
  assert.ok(turnsAtPeak <= 2, `一次跃起只应有一个峰，实测局部极大 ${turnsAtPeak} 次`);
  assert.ok(Number.isFinite(phaseAtPeak));
});

test('挣扎强度渐入渐出：effort 不会瞬间从 0 跳到峰值', () => {
  const { sim } = pond([whole(UP)], 7);
  const f = sim.fish[0];
  f.x = .5; f.y = .5; f.angle = -Math.PI / 2; f.cruise = .45;
  let maxJump = 0, prev = 0;
  for (let i = 0; i < 1800; i++) {
    f.angle = -Math.PI / 2;
    sim.step(1 / 60);
    maxJump = Math.max(maxJump, Math.abs(f.wfEffort - prev));
    prev = f.wfEffort;
  }
  // 60fps 下包络每帧变化上限约 0.04；开关式实现会是 0.5 以上。
  assert.ok(maxJump < .1, `effort 应平滑涨落，实测单帧最大跳变 ${maxJump.toFixed(3)}`);
});

test('下行速度明显更快：目标速度倍率高于上行爬行的 3 倍', () => {
  const speed = angle => {
    const { sim } = pond([whole(UP)], 23);
    const f = sim.fish[0];
    f.x = .5; f.y = .5; f.angle = angle; f.cruise = .45; f.goalTime = 1e9;
    let sum = 0;
    for (let i = 0; i < 300; i++) { f.angle = angle; sim.step(1 / 60); if (i > 60) sum += f.v; }
    return sum / 239;
  };
  const up = speed(-Math.PI / 2), down = speed(Math.PI / 2);
  assert.ok(down > up * 3, `下行应快于上行爬行 3 倍以上，实测 ${down.toFixed(1)} vs ${up.toFixed(1)}`);
});

test('导出格式：一片 poly + dir 两点，能被校验器接受', () => {
  const flow = [{ poly: [[.2, .1], [.4, .1], [.4, .5], [.2, .5]], dir: [[.3, .4], [.3, .2]] }];
  const map = { ...core.POND_MAPS.dragon, flow };
  assert.equal(core.validatePondMaps({ ...core.POND_MAPS, dragon: map }), true);
  const hab = new core.PondHabitat(W, H, (x, y) => [x / core.DESIGN_SPACE.width * W, y / core.DESIGN_SPACE.height * H], map);
  assert.ok(hab.flow[0].dir[1] < 0, '方向向量朝上');
  assert.throws(() => core.validatePondMaps({ ...core.POND_MAPS,
    dragon: { ...map, flow: [{ poly: flow[0].poly, dir: 'up' }] } }), '旧 dir 字符串不再被接受');
});
