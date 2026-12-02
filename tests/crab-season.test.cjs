const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const core = require('../core.js');

const context = { window: { PondCore: core, PondArt: { halfWidth: () => 1, girthOf: () => .5 } } };
vm.runInNewContext(fs.readFileSync(require.resolve('../scene.js'), 'utf8'), context);
const { PondScene } = context.window.PondScene;

// 1672×941 的假渲染器：不真的画，只让螃蟹有地方换算屏幕坐标。
function pond(seed = 5) {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const w = 1672, h = 941;
  const R = {
    kind: 'webgl2', turn: 0, drops: [],
    imageToScreen: (x, y) => [x / 2560 * w, y / 1440 * h],
    sprites: {}, sprite() {}, fish() {}, drop(...a) { this.drops.push(a); }
  };
  const sim = new core.PondSimulation([core.createFish(0, rnd)], w, h, rnd, [], false);
  sim.scale = Math.max(.66, Math.min(1.25, Math.min(w, h) / 720));
  const scene = new PondScene(R, sim, rnd);
  scene.layout(w, h);
  scene.look = { water: [.2, .5, .6, 1], shadowDir: [.7, .72] };
  scene.frameDt = 1 / 60;
  return scene;
}

const SET = { weather: 'sunny', crabs: true, turtles: false, butterflies: false, night: false, rainAmount: .5, snowAmount: .5 };
const live = scene => scene.crabs.filter(c => c.state !== 'hidden');
// 把每只蟹都推到「下一帧就想上岸」，再看环境允不允许。
const wake = scene => { for (const c of scene.crabs) { c.state = 'hidden'; c.alpha = 0; c.timer = -.01; } };
const run = (scene, seconds, settings = SET) => {
  for (let i = 0; i < Math.round(seconds * 60); i++) scene.update(1 / 60, settings);
};

test('龙门不放螃蟹：四季池塘会露头，龙门票里一只都不出来', () => {
  for (const season of ['spring', 'summer', 'autumn', 'winter']) {
    const scene = pond();
    scene.setSeason(season);
    wake(scene);
    run(scene, .5);
    assert.ok(live(scene).length > 0, `${season} 的池塘里螃蟹会爬上石头`);
  }
  const scene = pond();
  scene.setSeason('dragon');
  wake(scene);
  run(scene, 12);
  assert.equal(live(scene).length, 0, '龙门里螃蟹一直不出来');
  assert.ok(scene.crabs.every(c => c.timer > 0 || c.state === 'hidden'));
});

test('从四季切到龙门：岸上的蟹跟着落脚点一起收回，之后不再出现', () => {
  const scene = pond();
  scene.setSeason('spring');
  wake(scene);
  run(scene, .5);
  assert.equal(live(scene).length, 3, '三只蟹都在岸上');
  // 换季会重排螃蟹的落脚点（春季用岸石，其余季节用漂石），旧坐标对新季节没意义，
  // 所以 setSeason 直接把蟹收回水里——整张底图也在同一刻换掉，看不出凭空消失。
  scene.setSeason('dragon');
  assert.equal(live(scene).length, 0);
  run(scene, 12);
  assert.equal(live(scene).length, 0, '龙门里始终不再出来');
});

test('下雪同样不放螃蟹：雪天它们本来就不该在石头上', () => {
  const scene = pond();
  scene.setSeason('spring');
  wake(scene);
  run(scene, 8, { ...SET, weather: 'snow' });
  assert.equal(live(scene).length, 0);
  // 雪停了还愿意出来。
  wake(scene);
  run(scene, .5, { ...SET, weather: 'sunny' });
  assert.ok(live(scene).length > 0, '雪停后照常上岸');
});

test('手动关掉螃蟹开关时，岸上的蟹也会退回去', () => {
  const scene = pond();
  scene.setSeason('spring');
  wake(scene);
  run(scene, .5);
  assert.equal(live(scene).length, 3);
  run(scene, 6, { ...SET, crabs: false });
  assert.equal(live(scene).length, 0, '开关关掉后不留孤儿');
});
