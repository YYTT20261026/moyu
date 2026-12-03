const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../core.js');
const { PondSimulation, createFish, PondHabitat } = core;

// A wide open pond so fish never hit a bank; two flow zones placed in open water.
const W = 1200, H = 800;
function seeded(seed) { let s = seed; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

function pond(zones, seed = 7, count = 1) {
  const rnd = seeded(seed);
  const map = {
    width: core.DESIGN_SPACE.width, height: core.DESIGN_SPACE.height,
    waters: [[[0, 0], [1, 0], [1, 1], [0, 1]]], rocks: [],
    flow: zones.map(z => ({ dir: z.dir, poly: z.poly }))
  };
  const sim = new PondSimulation(Array.from({ length: count }, (_, i) => createFish(i, rnd)), W, H, rnd);
  sim.scale = 1;
  const DW = core.DESIGN_SPACE.width, DH = core.DESIGN_SPACE.height;
  sim.setHabitat(new PondHabitat(W, H, (x, y) => [x / DW * W, y / DH * H], map));
  return { sim, rnd };
}

test('没有标注 flow 时行为与原来一致：currentAt 为 0，鱼不产生瀑布状态', () => {
  const { sim } = pond([]);
  const f = sim.fish[0];
  assert.equal(sim.currentAt(f.x * W, f.y * H), 0);
  for (let i = 0; i < 300; i++) sim.step(1 / 60);
  assert.equal(f.wfIn, false);
  assert.equal(f.wfHop, 0);
  assert.equal(f.leap, 0);
});

test('flow 区分上行/下行，坐标在区域内才命中', () => {
  const zone = (dir, x0, x1) => ({ dir, poly: [[x0, .2], [x1, .2], [x1, .8], [x0, .8]] });
  const { sim } = pond([zone('up', .1, .4), zone('down', .5, .9)]);
  assert.equal(sim.waterfallAt(.2 * W, .5 * H)?.dir, 'up');
  assert.equal(sim.waterfallAt(.7 * W, .5 * H)?.dir, 'down');
  assert.equal(sim.waterfallAt(.45 * W, .5 * H), null);
  assert.equal(sim.currentAt(.7 * W, .5 * H), 1);
});

test('下行：简单加速，速度高于同条件普通游动，不摆尾爆发也不跳跃',
  () => {
    const run = withFlow => {
      const { sim } = pond(withFlow ? [{ dir: 'down', poly: [[.1, .2], [.9, .2], [.9, .8], [.1, .8]] }] : []);
      const f = sim.fish[0];
      f.x = .5; f.y = .5; f.angle = 0; f.cruise = .45;
      let sum = 0, maxAmp = 0, maxLeap = 0;
      for (let i = 0; i < 240; i++) {
        sim.step(1 / 60);
        if (i > 60) { sum += f.v; maxAmp = Math.max(maxAmp, f.amp); maxLeap = Math.max(maxLeap, f.leap); }
      }
      return { avg: sum / 179, maxAmp, maxLeap };
    };
    const plain = run(false), down = run(true);
    assert.ok(down.avg > plain.avg * 1.3, `下行应明显加速 ${down.avg} vs ${plain.avg}`);
    assert.equal(down.maxLeap, 0, '不下跳跃');
    assert.ok(down.maxAmp <= 1.15, '下行不该有爆发摆尾');
  });

test('上行：爬行慢于普通游动，间歇出现剧烈摆尾，并且会跳跃', () => {
  const { sim } = pond([{ dir: 'up', poly: [[.1, .1], [.9, .1], [.9, .9], [.1, .9]] }], 23);
  const f = sim.fish[0];
  f.x = .5; f.y = .5; f.angle = 0; f.cruise = .45;
  let slow = 0, burstFrames = 0, maxAmp = 0, maxLeap = 0, hops = 0, prevHop = 0;
  for (let i = 0; i < 900; i++) {
    sim.step(1 / 60);
    if (f.wfBurst > 0) { burstFrames++; maxAmp = Math.max(maxAmp, f.amp); }
    maxLeap = Math.max(maxLeap, f.leap);
    if (f.wfHop > prevHop + .5) hops++;
    prevHop = f.wfHop;
    if (i > 60 && i < 400) slow += f.v;
  }
  assert.ok(burstFrames > 0, '上行应出现摆尾爆发');
  assert.ok(maxAmp > .9, `爆发时摆尾应明显加大，实测 ${maxAmp}`);
  assert.ok(hops > 0, '上行应随机发生跳跃');
  assert.ok(maxLeap > .4, '跳跃应有可见的抬升');
  assert.equal(f.wfIn, true);
});

test('上行不会永久停留：15 秒内一定离开区域或至少冲出一段距离', () => {
  const { sim } = pond([{ dir: 'up', poly: [[.2, .2], [.8, .2], [.8, .8], [.2, .8]] }], 91);
  const f = sim.fish[0];
  f.x = .5; f.y = .5; f.angle = 0; f.cruise = .45;
  const start = [f.x, f.y];
  for (let i = 0; i < 900; i++) sim.step(1 / 60);
  const moved = Math.hypot((f.x - start[0]) * W, (f.y - start[1]) * H);
  assert.ok(moved > W * .2, `15 秒应游出去相当距离，实测 ${moved.toFixed(0)}px`);
  assert.ok(f.wfDwell <= 7.1, `逗留计时不能超过上限，实测 ${f.wfDwell}`);
});

test('导出格式能被校验器接受，且升级后运行时保留 dir', () => {
  const flow = [
    { dir: 'up', poly: [[.2, .1], [.4, .1], [.4, .5], [.2, .5]] },
    { dir: 'down', poly: [[.6, .5], [.8, .5], [.8, .9], [.6, .9]] }
  ];
  const map = { ...core.POND_MAPS.dragon, flow };
  assert.equal(core.validatePondMaps({ ...core.POND_MAPS, dragon: map }), true);
  const hab = new core.PondHabitat(W, H, (x, y) => [x / core.DESIGN_SPACE.width * W, y / core.DESIGN_SPACE.height * H], map);
  assert.deepEqual(hab.flow.map(z => z.dir), ['up', 'down']);
  assert.throws(() => core.validatePondMaps({ ...core.POND_MAPS, dragon: { ...map, flow: [{ dir: 'sideways', poly: flow[0].poly }] } }));
});
