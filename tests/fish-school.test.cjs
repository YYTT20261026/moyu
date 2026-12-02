// 成群游的三条法则（Reynolds 的 boids）：避开身边的身体、跟着身边的方向游、别掉队。
// 前两条用隔离实验直接验：把一条"诱饵鱼"摆好位置冻住，只看主角的反应；第三条看整群。
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../core.js');
const { PondSimulation, PondHabitat, createFish, BODY } = core;

const W = 1200, H = 800, dt = 1 / 60, DW = core.DESIGN_SPACE.width, DH = core.DESIGN_SPACE.height;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const deg = a => Math.abs(wrap(a)) * 57.3;

// 先走一帧，让 wake() 建好运行时状态；之后才能直接改 v / align / cohere。
function calmPond(count = 2, seed = 7) {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const sim = new PondSimulation(Array.from({ length: count }, (_, i) => createFish(i, rnd)), W, H, rnd, [], false);
  sim.scale = Math.max(.66, Math.min(1.25, Math.min(W, H) / 720));
  sim.step(dt);
  return sim;
}

test('对齐法则：旁边的鱼朝哪游，她就跟着转过去', () => {
  const run = (withMate) => {
    const sim = calmPond(2, 7);
    const [a, b] = sim.fish;
    if (!withMate) sim.fish.length = 1;
    const L = BODY.length * a.size * sim.scale;
    a.x = .5; a.y = .5; a.angle = 0; a.v = 30; a.patrol = 0;
    a.align = withMate ? .95 : 0; a.cohere = 0;   // 只让对齐法则起作用
    b.align = 0; b.cohere = 0;
    for (let i = 0; i < 240; i++) {
      sim.step(dt);
      a.goal = { x: .95, y: .5 }; a.goalTime = 999;   // 目标咬死在正右方（0°）
      // 把诱饵鱼冻在正前方两个身长、朝正上方（+90°）
      b.x = a.x + 2.2 * L / W; b.y = a.y; b.angle = Math.PI / 2; b.v = 0; b.turn = 0;
    }
    return a.angle * 57.3;
  };
  const alone = run(false), withMate = run(true);
  assert.ok(Math.abs(alone) < 30, `没有同伴时她照自己的目标游（${alone.toFixed(0)}°）`);
  assert.ok(withMate > 45, `同伴朝 90°，她应当跟着转过去（实际 ${withMate.toFixed(0)}°）`);
  assert.ok(withMate - alone > 40, `对齐让朝向偏了 ${(withMate - alone).toFixed(0)}°，太小就是没生效`);
});

test('聚合法则：同伴在另一边，她会往群体那边靠', () => {
  const run = (follow) => {
    const sim = calmPond(2, 11);
    const [a, b] = sim.fish;
    const L = BODY.length * a.size * sim.scale;
    a.x = .5; a.y = .5; a.angle = Math.PI; a.v = 30; a.patrol = 0;
    a.align = 0; a.cohere = follow ? .92 : 0;     // 只让聚合法则起作用
    b.align = 0; b.cohere = 0;
    for (let i = 0; i < 180; i++) {
      sim.step(dt);
      a.goal = { x: .05, y: .5 }; a.goalTime = 999;  // 目标是正左方（180°），与同伴相反
      b.x = a.x + 2.8 * L / W; b.y = a.y; b.angle = 0; b.v = 0; b.turn = 0;
    }
    return deg(a.angle);
  };
  const alone = run(false), withMate = run(true);
  assert.ok(alone > 140, `没有同伴时她朝目标游（${alone.toFixed(0)}°）`);
  assert.ok(withMate < alone - 20, `同伴在右边，她应该被拉过去一些（${alone.toFixed(0)}° → ${withMate.toFixed(0)}°）`);
});

// 整群：24 条鱼游 20 秒，和把这两条法则关掉的同一群鱼比。
function schoolRun(seed, rules) {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const sim = new PondSimulation(Array.from({ length: 24 }, (_, i) => createFish(i, rnd)), W, H, rnd, [], false);
  sim.scale = Math.max(.66, Math.min(1.25, Math.min(W, H) / 720));
  sim.setHabitat(new PondHabitat(W, H, (x, y) => [x / DW * W, y / DH * H], core.POND_MAPS.dragon));
  if (!rules) for (const f of sim.fish) { f.align = 0; f.cohere = 0; }
  const L = BODY.length * sim.fish[0].size * sim.scale;
  let same = 0, pairs = 0, nnSum = 0, nnN = 0, stuck = 0, samples = 0;
  for (let frame = 0; frame < 60 * 20; frame++) {
    sim.step(dt);
    if (frame < 300) continue;
    for (let i = 0; i < sim.fish.length; i++) {
      const a = sim.fish[i];
      if (a.v < 5) stuck++;
      samples++;
      let nn = Infinity;
      for (let j = 0; j < sim.fish.length; j++) {
        if (i === j) continue;
        const b = sim.fish[j];
        const d = Math.hypot((a.x - b.x) * W, (a.y - b.y) * H);
        if (d < nn) nn = d;
        if (j > i && d < 170) { pairs++; if (deg(a.angle - b.angle) < 45) same++; }
      }
      if (nn < Infinity) { nnSum += nn; nnN++; }
    }
  }
  return { same: same / (pairs || 1) * 100, nn: nnSum / (nnN || 1) / L, stuck: stuck / samples * 100 };
}

// 单个随机种子的同向比例上下浮动很大（同一张地图，seed11 与 seed23 能差 5 个点），
// 用一条种子判"成不成群"会误杀：换成两个种子取平均，看的是效应本身。
const SEEDS = [11, 23];
function schoolRuns(rules) {
  const runs = SEEDS.map(s => schoolRun(s, rules));
  const avg = k => runs.reduce((a, r) => a + r[k], 0) / runs.length;
  return { same: avg('same'), nn: avg('nn'), stuck: avg('stuck') };
}

test('成群：邻鱼同向的比例明显高于关掉法则的同一群，但不会挤成一团', () => {
  const withRules = schoolRuns(true), without = schoolRuns(false);
  assert.ok(withRules.same > without.same * 1.3,
    `同向比例 ${withRules.same.toFixed(0)}% 对关闭法则的 ${without.same.toFixed(0)}%，看不出成群`);
  assert.ok(withRules.same > 35, `同向比例只有 ${withRules.same.toFixed(0)}%`);
  // 三条法则不能把鱼压成一个球：最近邻距离必须还有半个身长以上（身体重叠另有碰撞测试把关）。
  assert.ok(withRules.nn > .45, `最近邻只有 ${withRules.nn.toFixed(2)} 个身长，鱼群塌成一团了`);
  // 聚在一起也不能变成集体发呆。
  assert.ok(withRules.stuck < 3, `停滞占比 ${withRules.stuck.toFixed(1)}%，鱼群不游了`);
});
