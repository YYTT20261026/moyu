const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../core.js');
const { PondSimulation, createFish, PondHabitat } = core;

// Build the Dragon Gate pond at a typical on-screen size with the real design->screen mapping.
function dragonPond(seed = 11, count = 24) {
  let s = seed; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const w = 1672, h = 941;
  const DW = core.DESIGN_SPACE.width, DH = core.DESIGN_SPACE.height;
  const map = core.POND_MAPS.dragon;
  const sim = new PondSimulation(
    Array.from({ length: count }, (_, i) => createFish(i, rnd)), w, h, rnd, [], false);
  sim.scale = Math.max(.66, Math.min(1.25, Math.min(w, h) / 720));
  sim.setHabitat(new PondHabitat(w, h, (x, y) => [x / DW * w, y / DH * h], map));
  return { sim, rnd, map };
}

// Flood-fill the swimmable water at a koi's full body margin; every pool must belong to ONE component.
// cell 必须细于通道本身：龙门上潭沿瀑布下沿有一条一步之宽的 ledge，实测水道约 56 设计像素宽，
// 扣掉最大鱼的两侧身距后只剩 ~4.6 屏幕像素可游。16px 的格子把整条通道漏掉，8px 也只勉强碰到，
// 于是把连通的水体误判成两块孤岛。格子取 4px 才真正量到"这条缝到底通不通"。
function waterComponents(hab, w, h, margin, cell = 4) {
  const W = Math.ceil(w / cell) + 1, H = Math.ceil(h / cell) + 1;
  const grid = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++)
    grid[j * W + i] = hab.contains(i * cell, j * cell, margin) ? 1 : 0;
  const seen = new Uint8Array(W * H), comps = [];
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i; if (!grid[k] || seen[k]) continue;
    let stack = [k], n = 0; seen[k] = 1;
    while (stack.length) {
      const q = stack.pop(), qi = q % W, qj = (q / W) | 0; n++;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ni = qi + di, nj = qj + dj;
        if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
        const nk = nj * W + ni; if (grid[nk] && !seen[nk]) { seen[nk] = 1; stack.push(nk); }
      }
    }
    comps.push(n);
  }
  return comps;
}

// Mirror the scene's patrol scheduler; no renderer/DOM needed.
function scheduler(sim, rnd) {
  const state = { patrolGoal: 0, patrolWant: 0, recent: [] };
  const tick = dt => {
    state.patrolGoal -= dt;
    if (state.patrolGoal <= 0) { state.patrolGoal = 18 + rnd() * 16; state.patrolWant = 1 + Math.floor(rnd() * 3); }
    const fish = sim.fish, recent = state.recent, cap = Math.max(4, fish.length - 2);
    let budget = state.patrolWant - fish.filter(f => f.patrol > 0).length;
    if (budget > 0) {
      let pool = fish.filter(f => !(f.patrol > 0) && !(f.patrolCooldown > 0)
        && sim.habitat.contains(f.x * sim.width, f.y * sim.height, 12));
      const fresh = pool.filter(f => !recent.includes(f.id));
      if (fresh.length) pool = fresh;
      for (let n = 0; n < budget && pool.length; n++) {
        const f = pool.splice(Math.floor(rnd() * pool.length), 1)[0];
        f.patrol = 34 + rnd() * 20; f.patrolLeg = null; f.patrolDir = 1;
        f.cruise = Math.max(f.cruise, .62);
        recent.push(f.id);
        if (recent.length > cap) recent.splice(0, recent.length - cap);
      }
    }
  };
  return { state, tick };
}

test('龙门全池贯通：最大鱼身边距下所有水域是一个连通体，鱼不会被困在孤立水潭', () => {
  const { sim } = dragonPond(7, 24);
  const big = sim.fish.reduce((a, b) => a.size > b.size ? a : b);
  const margin = sim.fishMargin(big);
  const comps = waterComponents(sim.habitat, sim.width, sim.height, margin).filter(n => n > 20);
  assert.equal(comps.length, 1, `margin=${margin.toFixed(0)} 下应只有一个连通水域，实际 ${comps.length} 块：${comps}`);
  // The gate's upper pool and the lower main pond must be in that one component.
  const [wx, wy] = [1250 / 2560 * sim.width, 410 / 1440 * sim.height]; // gate upper pool
  const [lx, ly] = [700 / 2560 * sim.width, 1200 / 1440 * sim.height]; // lower pond
  assert.ok(sim.habitat.contains(wx, wy, margin), '龙门上潭鱼身可达');
  assert.ok(sim.habitat.contains(lx, ly, margin), '下池鱼身可达');
});

test('龙门巡航：全池任鱼可被选中，1-3 条在岗且持续轮换', () => {
  const { sim, rnd } = dragonPond(7, 24);
  const sched = scheduler(sim, rnd);
  const dt = 1 / 30;
  const seen = new Map();
  let minDuty = 99, maxDuty = 0, emptyFrames = 0;
  // Record where each patroller has been, to prove fish travel beyond any single spot.
  const roam = new Map();
  for (let frame = 0; frame < 30 * 360; frame++) {
    const before = new Set(sim.fish.filter(f => f.patrol > 0).map(f => f.id));
    sim.step(dt);
    sched.tick(dt);
    for (const f of sim.fish) {
      if (f.patrol > 0) {
        if (!before.has(f.id) && !seen.has(f.id)) seen.set(f.id, frame * dt);
        const y = f.y * sim.height;
        const r = roam.get(f.id) || { top: 1e9, bot: -1e9 };
        r.top = Math.min(r.top, y); r.bot = Math.max(r.bot, y); roam.set(f.id, r);
      }
    }
    const duty = sim.fish.filter(f => f.patrol > 0);
    minDuty = Math.min(minDuty, duty.length); maxDuty = Math.max(maxDuty, duty.length);
    if (!duty.length) emptyFrames++;
  }
  assert.ok(maxDuty >= 1 && maxDuty <= 3, `在岗数峰值须在 1-3，实际 ${maxDuty}`);
  assert.ok(emptyFrames < 30 * 2, `不应出现长时间空岗，实际 ${emptyFrames} 帧`);
  assert.ok(seen.size >= 4, `应轮换到多条不同的鱼，实际仅 ${seen.size} 条：${[...seen.keys()].join(',')}`);
  const earliest = [...seen.entries()].sort((a, b) => a[1] - b[1])[0][0];
  const latest = [...seen.entries()].sort((a, b) => b[1] - a[1])[0][0];
  assert.notEqual(earliest, latest, '不能从头到尾都是同一条鱼');
  // Patrollers must cover real vertical ground — not orbit one point in a single basin.
  const spans = [...roam.values()].map(r => r.bot - r.top);
  assert.ok(Math.max(...spans) > 200, `巡航鱼应有大范围游动，最大纵向跨度 ${Math.max(...spans).toFixed(0)}px`);
});

test('龙门巡航鱼沿贯通水道上下游动，能从上潭一路游到下池', () => {
  const { sim, rnd } = dragonPond(23, 24);
  const sched = scheduler(sim, rnd);
  const fish = sim.fish[0];
  const dt = 1 / 30;
  sched.state.patrolWant = 1;
  // Start at the gate's upper pool and give a long patrol so it can make the full descent.
  const [wx, wy] = [1250 / 2560 * sim.width, 430 / 1440 * sim.height];
  fish.x = wx / sim.width; fish.y = wy / sim.height; fish.spine = null;
  fish.patrol = 600; fish.patrolLeg = null; fish.patrolDir = 1;
  let yMin = 1e9, yMax = -1e9, stallFrames = 0;
  for (let frame = 0; frame < 30 * 180; frame++) {
    sim.step(dt); sched.tick(dt);
    const y = fish.y * sim.height;
    yMin = Math.min(yMin, y); yMax = Math.max(yMax, y);
    if ((fish.stall || 0) > 1) stallFrames++;
  }
  assert.ok(yMax - yMin > 300, `应能从上游游到下游，实际纵向跨度 ${(yMax - yMin).toFixed(0)}px`);
  assert.ok(yMax > sim.height * 0.66, `应能到达下池 y>${(sim.height * 0.66).toFixed(0)}，实际最低 ${yMax.toFixed(0)}`);
  assert.ok(stallFrames < 30 * 10, `不应长期卡岸，实际 ${stallFrames} 帧`);
});

test('左下投食：上潭鱼沿水道游下池取食，不会直线顶在石阶上卡住', () => {
  const { sim } = dragonPond(11, 24);
  const fish = sim.fish[0];
  sim.fish = [fish];  // isolate the route under test from other koi finishing the pellets first
  const [wx, wy] = [1250 / 2560 * sim.width, 430 / 1440 * sim.height];
  fish.x = wx / sim.width; fish.y = wy / sim.height; fish.spine = null;
  fish.cruise = .7; fish.patrol = 0;
  const feedX = 140, feedY = 850;
  assert.ok(sim.isWater(feedX, feedY, sim.feedingMargin()), '投食点应在可进食的水域');
  let routed = 0, stallFrames = 0, lowest = fish.y * sim.height;
  for (let frame = 0; frame < 30 * 70; frame++) {
    if (frame % 150 === 0) sim.feed(feedX, feedY, 3);
    sim.step(1 / 30);
    lowest = Math.max(lowest, fish.y * sim.height);
    if (fish.foodNav && !fish.foodNav.direct) routed++;
    if ((fish.stall || 0) > 1) stallFrames++;
  }
  assert.ok(routed > 20, `应借水道节点绕行，实际路由帧 ${routed}`);
  assert.ok(lowest > sim.height * .8, `应游到下池取食，实际最低 y=${lowest.toFixed(0)}`);
  assert.ok(fish.eaten >= 1, `应吃到投下的鱼食，实际 ${fish.eaten}`);
  assert.ok(stallFrames < 30 * 3, `不应在岸边反复卡住，实际 ${stallFrames} 帧`);
});

test('右侧水道有完整回路：那里投食前方的鱼沿右岸下行，不横穿中央石台', () => {
  const { sim } = dragonPond(23, 24);
  const fish = sim.fish[0];
  sim.fish = [fish];  // isolate the route under test from other koi finishing the pellets first
  // The stone shelf's right-hand run (the spot that used to trap koi).
  fish.x = 1900 / 2560; fish.y = 850 / 1440; fish.spine = null;
  fish.cruise = .7; fish.patrol = 0;
  const nav = sim.habitat.nav;
  const from = sim.nearestNav(fish.x * sim.width, fish.y * sim.height);
  const to = sim.nearestNav(140, 850);
  const path = sim.navPath(from, to);
  assert.ok(path && path.length >= 8, `右侧应有绕行下池的路径，实际 ${path}`);
  // Every leg must stay in the water at a koi's full swimming margin.
  const margin = sim.fishMargin(fish);
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = nav.points[path[i - 1]], [bx, by] = nav.points[path[i]];
    const steps = Math.ceil(Math.hypot(bx - ax, by - ay) / 8);
    for (let s = 0; s <= steps; s++) {
      const x = ax + (bx - ax) * s / steps, y = ay + (by - ay) * s / steps;
      assert.ok(sim.isWater(x, y, margin * .7), `路径段 ${path[i - 1]}→${path[i]} 在 ${x.toFixed(0)},${y.toFixed(0)} 出了水`);
    }
  }
  let stallFrames = 0;
  for (let frame = 0; frame < 30 * 70; frame++) {
    if (frame % 150 === 0) sim.feed(140, 850, 3);
    sim.step(1 / 30);
    if ((fish.stall || 0) > 1) stallFrames++;
  }
  assert.ok(fish.eaten >= 1, `右侧水道的鱼应能取食，实际 ${fish.eaten}`);
  assert.ok(stallFrames < 30 * 3, `不应在石台边卡住，实际 ${stallFrames} 帧`);
});

test('窄水道里鱼不逗留：取消休息、保持巡航速度并继续前进', () => {
  const { sim } = dragonPond(31, 24);
  const fish = sim.fish[0];
  // A pinch point near the right-hand cascade, only a body-width or two across.
  fish.x = 1950 / 2560; fish.y = 700 / 1440; fish.spine = null;
  fish.cruise = .7; fish.patrol = 0; fish.rest = 0;
  let restFrames = 0, idleFrames = 0, maxStall = 0, narrowFrames = 0;
  const start = [fish.x * sim.width, fish.y * sim.height];
  let travelled = 0, prev = start;
  // 只在真的还在窄道里的时候计较"休息"：她一旦游出窄口，停下来看两眼是正常行为。
  const narrowNow = () => {
    const s = fish.size * sim.scale, L = core.BODY.length * s;
    return sim.habitat.sample(fish.x * sim.width, fish.y * sim.height, {}).distance < sim.fishMargin(fish) + L * .45;
  };
  for (let frame = 0; frame < 30 * 40; frame++) {
    // 判据按"这一帧开始时是否在窄道里"算：她在一帧之内游出窄口、随后停下来，是正常行为。
    const wasNarrow = narrowNow();
    sim.step(1 / 30);
    if (wasNarrow) {
      narrowFrames++;
      if ((fish.rest || 0) > 0) restFrames++;
      // 和 rest 一样只在窄道里计较：她游进下游开阔水面之后歇一会儿是正常行为，
      // 那不是"在窄道里减速"，不该算进这一条。
      if ((fish.idle || 0) > .5) idleFrames++;
    }
    maxStall = Math.max(maxStall, fish.stall || 0);
    const now = [fish.x * sim.width, fish.y * sim.height];
    travelled += Math.hypot(now[0] - prev[0], now[1] - prev[1]);
    prev = now;
  }
  assert.ok(narrowFrames > 120, `这条鱼只在水道里待了 ${narrowFrames} 帧，测不到东西`);
  assert.equal(restFrames, 0, `窄道不应进入休息，实际 ${restFrames} 帧`);
  assert.ok(idleFrames < 30, `窄道不应长时间减速，实际 ${idleFrames} 帧`);
  assert.ok(maxStall < 2, `窄道不应卡住，实际 stall=${maxStall.toFixed(1)}s`);
  assert.ok(travelled > sim.height, `应持续游动而不是停在原地，实际 ${travelled.toFixed(0)}px`);
});

test('自由游动的鱼转大弯，不会在原地打圈', () => {
  const { sim } = dragonPond(7, 24);
  const history = new Map(sim.fish.map(f => [f.id, []]));
  for (let frame = 0; frame < 30 * 90; frame++) {
    sim.step(1 / 30);
    for (const f of sim.fish) {
      const q = history.get(f.id);
      q.push([f.angle, f.x * sim.width, f.y * sim.height]);
      if (q.length > 45) q.shift();
    }
  }
  for (const [id, q] of history) {
    let turned = 0, travelled = 0;
    for (let i = 1; i < q.length; i++) {
      turned += Math.abs(core.wrap(q[i][0] - q[i - 1][0]));
      travelled += Math.hypot(q[i][1] - q[i - 1][1], q[i][2] - q[i - 1][2]);
    }
    assert.ok(!(turned > 4.7 && travelled < 55), `${id} 在 1.5s 内转了 ${(turned * 180 / Math.PI).toFixed(0)}° 却只游了 ${travelled.toFixed(0)}px`);
  }
});

// 上潭水浅而开阔：深度在那里不是一个可以拿来错身通过的第三维，两条鱼必须真的在平面里让开。
// 最直接的判据不是"最近中心距"（没有位移解算之后，短暂擦身是正常的），而是**轨迹对深度完全不敏感**：
// 同样两条鱼、同样走位，只把初始深度从同一层改成上下两层，它们的路线上限必须一模一样。
// 反过来说，在宽水下池深度是有效的，同样的改动必须让路线不同——否则这个判据什么也没证明。
function headOn(depthA, depthB, y, x0, x1) {
  const w = 1672, h = 941, DW = core.DESIGN_SPACE.width, DH = core.DESIGN_SPACE.height;
  let seed = 5;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const sim = new PondSimulation(
    Array.from({ length: 2 }, (_, i) => createFish(i, rnd)), w, h, rnd, [], false);
  sim.scale = Math.max(.66, Math.min(1.25, Math.min(w, h) / 720));
  sim.setHabitat(new PondHabitat(w, h, (x, y2) => [x / DW * w, y2 / DH * h], core.POND_MAPS.dragon));
  const [a, b] = sim.fish;
  const place = (f, x, d, ang, gx) => {
    f.x = x / w; f.y = y / h; f.angle = ang; f.spine = null;
    f.v = 30; f.turn = 0; f.depth = d; f.depthGoal = d; f.cruise = .7; f.patrol = 0;
    f.goal = { x: gx / w, y: y / h }; f.goalTime = 99; f.navPath = null;
  };
  // 各朝对方身后的远处游，中途不会因为"到了"而改主意。
  place(a, x0, depthA, 0, 1400);
  place(b, x1, depthB, Math.PI, 700);
  const path = [];
  let closest = Infinity;
  for (let i = 0; i < 180; i++) {
    for (const f of sim.fish) f.depthGoal = f.depth;   // 不让它自作主张换水层
    sim.step(1 / 60);
    path.push(sim.fish.map(f => [f.x * w, f.y * h]));
    closest = Math.min(closest, Math.hypot((a.x - b.x) * w, (a.y - b.y) * h));
  }
  path.closest = closest;
  return path;
}

test('上潭不分上下层：同深度和分深度走位完全一样，宽水处深度才起作用', () => {
  // 上潭在 y=380 这条带上只有 ~160px 宽（上界是岸，下界是中央石台和 2026-12 新加的那块石头），
  // 两条鱼在这个位置必须真的擦身而过。原来摆在 y=300 的旱地上，靠岸边推力兜回水里才能相遇，
  // 新石头一加就把那条兜回来的路改了，所以直接摆到水里。
  const same = headOn(.5, .5, 380, 1310, 1470);
  const split = headOn(.15, .85, 380, 1310, 1470);
  let drift = 0;
  for (let i = 0; i < same.length; i++) for (let k = 0; k < 2; k++) {
    drift = Math.max(drift, Math.hypot(same[i][k][0] - split[i][k][0], same[i][k][1] - split[i][k][1]));
  }
  assert.ok(same.closest < 150, `两条鱼最近只到 ${same.closest.toFixed(0)}px，这个走位没有真的挤到一起`);
  assert.ok(drift < 1e-6, `上潭里换深度改变了路线 ${drift.toFixed(2)}px，说明深度被当成了错身通道`);

  // 同一对鱼放到开阔的下池：深度必须真的改变它们的相遇。
  const deepSame = headOn(.5, .5, 690, 470, 630);
  const deepSplit = headOn(.15, .85, 690, 470, 630);
  let spread = 0;
  for (let i = 0; i < deepSame.length; i++) for (let k = 0; k < 2; k++) {
    spread = Math.max(spread, Math.hypot(deepSame[i][k][0] - deepSplit[i][k][0], deepSame[i][k][1] - deepSplit[i][k][1]));
  }
  assert.ok(spread > 20, `下池里换深度只改变了 ${spread.toFixed(1)}px，说明上下层让开根本没生效`);
});

// 没有位移解算之后，"叠在一起"不再是一个瞬间判据：8 条鱼被塞进一个点上，它们必须自己游散。
// 这里量的是散开以后的状态——如果它们真的能靠转向分开，10s 之后就不该还挤在一起。
test('塞在一起的上潭鱼群会自己游散，不需要外力把它们推开', () => {
  let seed = 31;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const w = 1672, h = 941, DW = 2560, DH = 1440;
  const sim = new PondSimulation(Array.from({ length: 8 }, (_, i) => createFish(i, rnd)), w, h, rnd, [], false);
  sim.scale = Math.max(.66, Math.min(1.25, Math.min(w, h) / 720));
  sim.setHabitat(new PondHabitat(w, h, (x, y) => [x / DW * w, y / DH * h], core.POND_MAPS.dragon));
  sim.fish.forEach((f, i) => {
    // 摆位从上潭中线往左让开 2026-12 新加的那块石头（x≈1307-1586, y≈412-528）。
    f.x = (1250 + i * 8) / DW; f.y = (400 + i * 4) / DH;
    f.depth = i % 2 ? .15 : .85; f.spine = null;
  });
  let jump = 0;
  for (let frame = 0; frame < 30 * 20; frame++) {
    const before = sim.fish.map(f => [f.x * w, f.y * h]);
    sim.step(1 / 30);
    if (frame < 300) continue;   // let them unpack
    sim.fish.forEach((f, i) => {
      const moved = Math.hypot(f.x * w - before[i][0], f.y * h - before[i][1]);
      jump = Math.max(jump, moved - (f.v / 30 + 1.5));
    });
  }
  let worst = Infinity;
  sim.fish.forEach((a, i) => sim.fish.forEach((b, j) => {
    if (i < j) worst = Math.min(worst, Math.hypot((a.x - b.x) * w, (a.y - b.y) * h));
  }));
  assert.ok(worst > 35, `散开 10s 之后仍有两条鱼只隔 ${worst.toFixed(0)}px，它们没能靠游动分开`);
  assert.ok(jump < 4, `散开过程中出现 ${jump.toFixed(2)}px 的单帧位移，有鱼被别的鱼推开了`);
});
