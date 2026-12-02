// 投喂后"炸开"的根源是同一帧内几个控制量同时从吃食状态切回巡游：油门、分离权重、深度。
// 整群鱼挤在一个点上，这些量一起跳变，人就看见一团鱼"砰"地散开。
// 这里量的是过渡本身：食物没了以后，吃食兴趣必须逐帧衰减，而且每条鱼按自己的时间常数衰减，
// 不能一帧跳回、也不能整群同时归零。
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../core.js');
const { PondSimulation, PondHabitat, createFish } = core;

const W = 1672, H = 941, DW = core.DESIGN_SPACE.width, DH = core.DESIGN_SPACE.height;
const dt = 1 / 60, FX = 900, FY = 800;

function pond(seed = 11, count = 10) {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const sim = new PondSimulation(
    Array.from({ length: count }, (_, i) => createFish(i, rnd)), W, H, rnd, [], false);
  sim.scale = Math.max(.66, Math.min(1.25, Math.min(W, H) / 720));
  sim.setHabitat(new PondHabitat(W, H, (x, y) => [x / DW * W, y / DH * H], core.POND_MAPS.dragon));
  return { sim, rnd };
}

// 把鱼压到投食点周围，连续给食，让它们真的凑在一起吃
function feedUp(seed = 11) {
  const { sim, rnd } = pond(seed);
  for (let i = 0; i < 120; i++) sim.step(dt);
  sim.fish.forEach(f => {
    const a = rnd() * Math.PI * 2, r = 20 + rnd() * 44;
    f.x = (FX + Math.cos(a) * r) / W; f.y = (FY + Math.sin(a) * r) / H;
    f.depth = .5; f.depthGoal = .5; f.angle = a + Math.PI + (rnd() - .5); f.v = 24;
    f.goal = null; f.navPath = null; f.patrol = 0; f.rest = 0; f.idle = 0; f.foodNav = null;
  });
  for (let i = 0; i < 60; i++) { if (sim.food.length < 5) sim.feed(FX, FY, 9); sim.step(dt); }
  return sim;
}

test('食物吃光：吃食兴趣逐帧衰减，不会一帧跳回，也不会整群同时归零', () => {
  const sim = feedUp();
  const eating = sim.fish.filter(f => (f.foodT || 0) > .6);
  assert.ok(eating.length >= 3, `至少 3 条鱼凑到了食点（实际 ${eating.length}）`);

  sim.food.length = 0;
  sim.step(dt);
  for (const f of eating) {
    assert.ok((f.foodT || 0) > .7, `吃食兴趣还留着（${f.id} = ${f.foodT.toFixed(2)}）`);
  }

  // 兴趣按各自的时间常数衰减，所以不是同时归零：1.5s 后这群鱼的状态已经明显分散开
  for (let i = 0; i < 90; i++) sim.step(dt);
  const t = eating.map(f => f.foodT || 0);
  assert.ok(Math.max(...t) - Math.min(...t) > .05, '各条鱼脱离食物的时刻错开');

  for (let i = 0; i < 120; i++) sim.step(dt);
  assert.ok(eating.every(f => (f.foodT || 0) < .1), '兴趣最终散干净，不会一直挂在空食点上');
});

test('没有投喂时不会有残留的吃食状态', () => {
  const { sim } = pond(23, 8);
  for (let i = 0; i < 240; i++) sim.step(dt);
  for (const f of sim.fish) {
    assert.ok((f.foodT || 0) < 1e-6, 'foodT 从 0 开始');
  }
});
