// 投喂模式下，轻点落点就在鱼群身上时，这一下必须是投食而不是惊鱼。
// 鱼群会聚在上一次投食的地方，所以投喂会话里的第二下必然点在鱼身上——把它当成"戳鱼"，
// 整群就会在刚聚好的那一刻四散炸开。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

const source = fs.readFileSync(require.resolve('../app.js'), 'utf8');
// 去掉注释再提取，注释里也会提到这些名字。
const code = source.split('\n').filter(l => !l.trimStart().startsWith('//')).join('\n');

function extract(name) {
  const start = code.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name + ' 还在');
  let i = code.indexOf('{', start), depth = 0;
  for (; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}' && --depth === 0) break;
  }
  assert.ok(depth === 0, name + ' 的大括号是配平的');
  return code.slice(start, i + 1);
}

function feedAt(env) {
  const src = extract('feedAt');
  const fn = new Function('scene', 'simulation', 'sound', 'feedMode', 'fishAt', 'lanternAt',
    'daily', 'dayKey', 'updateMeta', 'scheduleSave', 'toast',
    'return ' + src)(env.scene, env.simulation, env.sound, env.feedMode, env.fishAt, env.lanternAt,
    env.daily, () => '2024-05-01', () => env.meta++, () => env.saved++, env.toast);
  return (x, y) => fn(x, y);
}

function pond({ feedMode = true, onFish = true } = {}) {
  const calls = { scared: 0, fed: 0, taps: 0 };
  const env = {
    feedMode, meta: 0, saved: 0, calls,
    scene: { touchSeasons: () => false, glimmer() {}, startle() {}, drop() {}, scale: 1.3 },
    simulation: {
      habitat: null,
      food: [],
      fish: [],
      isWater: () => true,
      scare: () => { calls.scared++; },
      feed: () => { calls.fed++; return true; },
    },
    sound: { active: true, tap: () => { calls.taps++; }, plop: () => { calls.taps++; } },
    fishAt: () => (onFish ? { id: 'koi-1' } : null),
    lanternAt: () => false,
    daily: { date: '2024-05-01', count: 0 },
    toast: () => {},
  };
  return { tap: feedAt(env), calls };
}

test('投喂模式：点在鱼身上照样投食，不惊鱼', () => {
  const { tap, calls } = pond({ feedMode: true, onFish: true });
  tap(500, 500);
  assert.equal(calls.fed, 1, '投下去了');
  assert.equal(calls.scared, 0, '整群不会被惊得炸开');
});

test('投喂模式：点在空水面还是投食', () => {
  const { tap, calls } = pond({ feedMode: true, onFish: false });
  tap(500, 500);
  assert.equal(calls.fed, 1);
  assert.equal(calls.scared, 0);
});

test('观鱼模式：点在鱼身上是惊鱼，不投食', () => {
  const { tap, calls } = pond({ feedMode: false, onFish: true });
  tap(500, 500);
  assert.equal(calls.scared, 1);
  assert.equal(calls.fed, 0);
});

test('观鱼模式：点在空水面是一圈涟漪，不是投食', () => {
  const { tap, calls } = pond({ feedMode: false, onFish: false });
  tap(500, 500);
  assert.equal(calls.scared, 1);
  assert.equal(calls.fed, 0);
});
