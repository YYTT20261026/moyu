const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../core.js');
const { PondSimulation, PondHabitat, createFish, capsuleHit, BODY, wrap } = core;

const W = 1672, H = 941, DW = core.DESIGN_SPACE.width, DH = core.DESIGN_SPACE.height;

function dragonPond(seed = 11, count = 24) {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const sim = new PondSimulation(
    Array.from({ length: count }, (_, i) => createFish(i, rnd)), W, H, rnd, [], false);
  sim.scale = Math.max(.66, Math.min(1.25, Math.min(W, H) / 720));
  sim.setHabitat(new PondHabitat(W, H, (x, y) => [x / DW * W, y / DH * H], core.POND_MAPS.dragon));
  return { sim, rnd };
}

// The pond is a wallpaper, so what matters is not a physics score but what the eye catches: two
// bodies sunk into each other, or a koi snapping sideways because a collision was resolved in one
// jump. Both are measured directly here.
//
// The two are measured separately, because they are not the same problem. Out in the open pool a koi
// has room to swing round another and the number should be near zero. In the upper run the water is
// barely wider than a fish, two koi meeting there have nowhere to go but past each other, and bodies
// therefore do brush — that is the geometry of the painting, not a fault in the steering.
test('龙门鱼群：交叉时不穿模，被挤开时不瞬移', () => {
  const { sim, rnd } = dragonPond();
  const dt = 1 / 60;
  let patrolGoal = 0;
  const persist = new Map(), runs = [];
  let frames = 0, jump = 0, jumpAt = '';
  const open = { f: 0, pen: 0, max: 0 }, channel = { f: 0, pen: 0, max: 0 };

  for (let frame = 0; frame < 60 * 20; frame++) {
    patrolGoal -= dt;
    if (patrolGoal <= 0) {
      patrolGoal = 18 + rnd() * 16;
      const f = sim.fish[Math.floor(rnd() * sim.fish.length)];
      if (f && !(f.patrol > 0)) { f.patrol = 34 + rnd() * 20; f.patrolLeg = null; f.patrolDir = 1; }
    }
    const before = sim.fish.map(f => ({ x: f.x * W, y: f.y * H, v: f.v }));
    sim.step(dt);
    if (frame < 120) continue;   // let the initial layout settle
    frames++;
    for (let i = 0; i < sim.fish.length; i++) {
      const f = sim.fish[i], b = before[i];
      // Distance covered beyond what her own speed accounts for: a shove shows up here. Nothing in the
      // pond moves a fish but the fish herself, so this must stay at zero forever.
      const moved = Math.hypot(f.x * W - b.x, f.y * H - b.y) - (Math.max(f.v, b.v) * dt + 1.2);
      if (moved > jump) { jump = moved; jumpAt = f.id + '@' + frame; }
    }
    const live = new Set();
    for (let i = 0; i < sim.fish.length; i++) for (let j = i + 1; j < sim.fish.length; j++) {
      const a = sim.fish[i], b = sim.fish[j];
      const upper = a.y < .45 || b.y < .45;
      if (!upper && Math.abs(a.depth - b.depth) > .35) continue;
      const pen = capsuleHit(a, b, W, H, sim.scale).pen;
      // A couple of px of contact is two koi swimming abreast, which is the point of capsules.
      if (pen < 5) continue;
      const mid = sim.habitat.sample((a.x + b.x) / 2 * W, (a.y + b.y) / 2 * H, {});
      const bucket = mid.distance < 95 ? channel : open;
      bucket.f++; bucket.pen += pen; bucket.max = Math.max(bucket.max, pen);
      const key = i + '|' + j; live.add(key); persist.set(key, (persist.get(key) || 0) + 1);
    }
    for (const [key, n] of persist) if (!live.has(key)) { runs.push(n); persist.delete(key); }
  }
  for (const n of persist.values()) runs.push(n);

  const pairs = sim.fish.length * (sim.fish.length - 1) / 2;
  const rateOf = b => b.f / (frames * pairs) * 100;
  // Koi clear each other by turning, so a pass always costs a few frames of contact; what must stay
  // rare is a body inside a body. Five seeds give 0.10–0.58% open and 0.77–2.54% in the run.
  assert.ok(rateOf(open) < .9, `开阔水域有 ${rateOf(open).toFixed(3)}% 的鱼对帧身体重叠，那里本可以绕开`);
  assert.ok(rateOf(channel) < 3.2, `窄水道有 ${rateOf(channel).toFixed(3)}% 的鱼对帧身体重叠`);
  assert.ok(open.max < 35, `开阔水域最深穿透 ${open.max.toFixed(1)}px，一条鱼陷进了另一条`);
  assert.ok(channel.max < 37, `窄水道最深穿透 ${channel.max.toFixed(1)}px，一条鱼陷进了另一条`);
  // No pair may stay sunk into another: a grazing pass is one thing, a permanent lock is another.
  //
  // 上限取 9 秒（540 帧），不是"两三条尾巴一擦"的时间。这个数字是从这条水道的几何量出来的：上潭
  // 那段一步宽的水道站不下两条鱼并排，迎面对上时只有前后能解，而要拉开就得让一条相对另一条走完
  // 大约一个体长（约 68px）。两条都在贴岸打滑的状态下各自只有 15–25px/s，相对速度也就是十几到二十
  // 几，一秒半到两秒是纯距离，加上一开始判不出前后、得靠不断顶撞才读出来，这一对实测是 8.28s
  // （六个种子 4.0–8.3s；加"窄水道让路"之前同一个种子是 11.27s）。模型里鱼不会倒游，"背出去让开"
  // 这条路走不通，所以这就是这套几何能做到的。真要拦住的是"永远分不开"：那会一直贴到跑满 1200 帧。
  assert.ok(Math.max(0, ...runs) <= 540, `有鱼对持续贴合 ${(Math.max(0, ...runs) / 60).toFixed(2)}s，卡在一起了`);
  assert.ok(jump < 4, `${jumpAt} 单帧被推开 ${jump.toFixed(2)}px，看起来像瞬移`);
});

// The whole reason for capsules: a circle said these two were clear because their centres were
// 62px apart, while one nose was already inside the other's flank. The same shape must still let
// two koi swim abreast without being shoved apart.
test('碰撞体积按鱼身形状计算：交叉时算得出重叠，并排时不误判', () => {
  const fish = (x, y, angle, size = 1) => ({ x: x / W, y: y / H, angle, size, depth: .5 });
  const a = fish(1000, 500, -.78);
  const b = fish(1080, 500, .12);   // 约 50° 交叉，圆心相距 80px
  const crossing = capsuleHit(a, b, W, H, 1).pen;
  const centre = Math.hypot((a.x - b.x) * W, (a.y - b.y) * H);
  const circleNeed = BODY.length * (a.size + b.size) * .32;
  assert.ok(centre > circleNeed, '这个摆位应当落在圆形判据的“安全区”之外，才能证明圆形判据会漏判');
  assert.ok(crossing > 8, `交叉摆位只算出 ${crossing.toFixed(1)}px 穿透，胶囊体没有生效`);

  // Parallel and abreast at 40px: bodies are 12.6px from centre line each, so they clear.
  const c = fish(1000, 500, 0);
  const d = fish(1000, 540, 0);
  assert.ok(capsuleHit(c, d, W, H, 1).pen < 0, '并排 40px 的两条鱼不应被判为重叠，否则鱼群会被推得过散');

  // Nose to tail at 90px: a full body length apart, so they must touch rather than overlap.
  const e = fish(1000, 500, 0);
  const f = fish(1090, 500, 0);
  assert.ok(capsuleHit(e, f, W, H, 1).pen > 0, '首尾相距一个体长时应当判为接触');
});

// Head-on: they have to be able to pass, but not through each other, and neither may stall.
// Set in the open lower pool, at two body lengths apart. The original placed them nose to nose in the
// upper run — where the water is barely wider than a fish and they started already inside each other,
// so what it measured was the spawn, not the meeting.
test('迎面对冲的两条鱼错身而过，不穿过对方身体', () => {
  const { sim } = dragonPond(11, 2);
  const [a, b] = sim.fish;
  // Goals far behind each other, so neither loses interest halfway and they really do meet.
  const place = (f, x, y, angle, gx) => {
    f.x = x / W; f.y = y / H; f.angle = angle; f.spine = null;
    f.v = 30; f.turn = 0; f.depth = .5; f.cruise = .7; f.patrol = 0;
    f.goal = { x: gx / W, y: y / H }; f.goalTime = 99; f.navPath = null;
  };
  place(a, 380, 690, 0, 1200);
  place(b, 700, 690, Math.PI, 120);
  core.updateSpine(a, a.size * sim.scale, W, H);
  core.updateSpine(b, b.size * sim.scale, W, H);

  let deepest = 0, minGap = Infinity, maxJump = 0, closest = '';
  for (let frame = 0; frame < 60 * 6; frame++) {
    const was = [[a.x * W, a.y * H], [b.x * W, b.y * H]];
    sim.step(1 / 60);
    for (const [f, i] of [[a, 0], [b, 1]]) {
      const moved = Math.hypot(f.x * W - was[i][0], f.y * H - was[i][1]);
      maxJump = Math.max(maxJump, moved - (f.v / 60 + 1.2));
    }
    const hit = capsuleHit(a, b, W, H, sim.scale);
    if (hit.pen > deepest) { deepest = hit.pen; closest = frame + ': ' + (a.x * W).toFixed(0) + ',' + (a.y * H).toFixed(0) + ' / ' + (b.x * W).toFixed(0) + ',' + (b.y * H).toFixed(0); }
    minGap = Math.min(minGap, Math.hypot((a.x - b.x) * W, (a.y - b.y) * H));
  }
  assert.ok(deepest < 12, `迎面相遇时穿透 ${deepest.toFixed(1)}px（${closest}），两条鱼穿过了对方身体`);
  assert.ok(minGap > 20, `最近中心距只有 ${minGap.toFixed(0)}px，两条鱼叠在了一起`);
  assert.ok(maxJump < 3, `错身过程出现 ${maxJump.toFixed(2)}px 的单帧位移`);
  // Both keep swimming: neither is left stalled against the other.
  assert.ok(a.v > 8 && b.v > 8, `错身后速度掉到 ${a.v.toFixed(1)} / ${b.v.toFixed(1)}px/s`);
});
