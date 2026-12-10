const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const core=require('../core.js');
const app=fs.readFileSync(require.resolve('../app.js'),'utf8');
function section(from,to){return app.slice(app.indexOf(from),app.indexOf(to,app.indexOf(from)));}
function page(mode='panel'){
  const counts={images:0,renderers:0,audio:0,fullSprites:0,previewSprites:0,layouts:0,frames:0};
  const raf=new Map(),events=new Map(),nodes=new Map();let id=0;
  const ctx=new Proxy({}, {get(o,k){return o[k]||(o[k]=()=>{});}});
  function node(key){if(nodes.has(key))return nodes.get(key);const n={style:{setProperty(){}},classList:{add(){},remove(){},toggle(){},contains(){return false;}},dataset:{},width:300,height:150,offsetTop:0,open:false,innerHTML:'',textContent:'',dateTime:'',getContext(){return ctx;},addEventListener(type,fn){this.listeners??={};this.listeners[type]=fn;},setAttribute(){},querySelectorAll(){return[];},getBoundingClientRect(){return{height:100,width:100};},show(){this.open=true;},showModal(){this.open=true;},close(){this.open=false;this.listeners?.close?.();},append(){}};nodes.set(key,n);return n;}
  const document={hidden:false,body:node('body'),querySelector:node,querySelectorAll(){return[];},addEventListener(type,fn){events.set(type,fn);},createElement(){return node(`new${++id}`);}};
  class Image{constructor(){counts.images++;this.naturalWidth=this.width=3840;this.naturalHeight=this.height=2160;}set src(v){queueMicrotask(()=>this.onload?.());}decode(){return Promise.resolve();}}
  class Audio{constructor(){this.active=false;}configure(){}async setActive(v){counts.audio++;this.active=v;return v;}tap(){}}
  const window={chrome:{webview:{postMessage(){}}},dispatchEvent(){},PondCore:core};
  const global={window,document,console:{warn(){},info(){}},Event:class{},Image,URLSearchParams,innerWidth:1280,innerHeight:720,devicePixelRatio:2,location:{search:`?mode=${mode}`,protocol:'https:'},localStorage:{getItem(){return null;},setItem(){}},matchMedia(){return{matches:false};},setTimeout(){return ++id;},clearTimeout(){},setInterval(){return ++id;},clearInterval(){},requestAnimationFrame(fn){raf.set(++id,fn);return id;},cancelAnimationFrame(n){raf.delete(n);},addEventListener(type,fn){events.set(type,fn);},performance:{now(){return 100;}},PondCore:core,PondAudio:{PondAudio:Audio,NATURE_DEFAULTS:{},MUSIC:[],WATERS:[],applyNaturePreset(){}},PondArt:{miscSprites(preview){counts[preview?'previewSprites':'fullSprites']++;return{};},fishSprite(){return{};}},PondGL:{FISH_PPU:3.5,createRenderer(canvas){counts.renderers++;return {canvas,kind:'webgl2',resize(){},imageToScreen(x,y){return[x/2,y/2];},setFish(){},prepareBackground(){},setBackground(){},render(){counts.frames++;return true;},dispose(){}};}},PondScene:{floatMask(){return{width:1920,height:1080};},moonPhase(){return{name:'新月'};},drawKoi2D(){},PondScene:class{constructor(R){this.R=R;this.chats=[];this.events=[];this.wakes=new Set();}setSeason(){}layout(){counts.layouts++;}update(){}setLook(){}draw(){}drop(){}highlight(){}shelterPoints(){return[];}}}};
  const context=vm.createContext(global);vm.runInContext(app,context);
  return{context,counts,raf,events,nodes,run(code){return vm.runInContext(code,context);}};
}
test('面板启动不解码底图、不创建渲染器或完整精灵，设置与存档同步仍可调用',async()=>{
  const p=page();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(p.counts.images,0);assert.equal(p.counts.renderers,0);assert.equal(p.counts.fullSprites,0);assert.equal(p.counts.previewSprites,1);
  p.run("pondControl=window.pondControl;pondControl.set({season:'winter',soundOn:true});");
  assert.equal(p.run('settings.season'),'winter');assert.equal(p.counts.audio,0);assert.equal(p.run('window.pondControl.state().soundOn'),true);
  const save={rev:Date.now()+100,fish:[{...core.createFish(0),name:'同步鱼',eaten:7}],settings:{season:'summer'},daily:{date:p.run('dayKey()'),count:3}};
  p.context.raw=JSON.stringify(save);p.run('window.__pondSync(raw)');assert.equal(p.run('simulation.fish[0].name'),'同步鱼');assert.equal(p.run('settings.season'),'summer');assert.equal(p.counts.renderers,0);
  assert.deepEqual([p.nodes.get('#labels').width,p.nodes.get('#labels').height],[1,1]);
});
test('跨窗口同步新鱼必须补齐运行态坐标，不能把没有 x/y 的存档对象放进池塘',async()=>{
  const p=page('corner');await new Promise(resolve=>setImmediate(resolve));
  const src=core.createFish(0);delete src.x;delete src.y;delete src.angle;delete src.phase;delete src.v;
  const save={rev:Date.now()+100,fish:[src],settings:{},daily:{date:p.run('dayKey()'),count:0}};
  p.context.raw=JSON.stringify(save);p.run('window.__pondSync(raw)');
  const f=p.run('simulation.fish[0]');
  assert.ok(Number.isFinite(f.x)&&Number.isFinite(f.y),'新鱼必须有有效的初始位置');
  assert.equal(f.id,src.id);assert.equal(f.name,src.name);
});
test('锦鲤列表卡片可视化当前体型与相对来时的成长',()=>{
  assert.match(app,/const base=f\.baseSize\|\|f\.size,maxSize=Math\.min\(KOI_SIZE\.max,base\*1\.42\)/,'须按来时体型与实际可达上限计算成长');
  assert.match(app,/sizeNote\.textContent=`体型 \$\{f\.size\.toFixed\(2\)\} · \$\{progress>=\.999\?'已到上限':`上限 \$\{maxSize\.toFixed\(2\)\}`\}`/,'卡片须显示当前体型与该鱼自身的上限');
  assert.match(app,/tile\.append\(thumb,grow,sizeNote,foot\)/,'体型标签须进入列表卡片');
  const css=fs.readFileSync(require.resolve('../style.css'),'utf8');
  assert.match(css,/\.size-note\{[^}]*text-overflow:ellipsis/,'体型标签须有紧凑样式');
  assert.match(app,/const progress=maxSize>base\+\.001\?clamp\(\(f\.size-base\)\/\(maxSize-base\),0,1\):1/,'进度条须表示已用掉的成长空间，满体型时为满格');
});
test('成长数据校正：新鱼记录选中的体型为来时体型，旧存档虚假成长在载入时归零',()=>{
  assert.match(app,/size,baseSize:size,growthBase:0,eaten:0,seed:previewFish\.seed/,'加鱼时须把滑块选中的体型记为 baseSize');
  assert.match(app,/function normalizeGrowth\(f\)\{[\s\S]{0,300}if\(f\.size>base\*\(1\+gain\)\+\.01\)f\.baseSize=Math\.min\(f\.size,f\.size\/\(1\+gain\)\);/,'旧存档中吃食无法解释的成长须归正');
  assert.match(app,/fish\.forEach\(normalizeGrowth\)/,'启动载入时须校正存档');
  assert.match(app,/normalizeGrowth\(fresh\);simulation\.confineFish\(fresh\)/,'跨窗口同步的新鱼也须校正');
});
test('单鱼详情页支持修改体型，修改后作为新的成长起点',()=>{
  assert.match(app,/id="profile-size" type="range" min="\$\{KOI_SIZE\.min\}" max="\$\{KOI_SIZE\.max\}" step="0\.01"/,'详情页须有体型滑块');
  assert.match(app,/f\.size=next;f\.baseSize=next;f\.growthBase=f\.eaten;f\.spine=null/,'调整后须以新体型为起点并重建鱼身');
  assert.match(app,/persist\(\);renderFishDetail\(f\);toast\(`「\$\{f\.name\}」的体型已调整为/,'修改后须保存并刷新页面');
  assert.match(app,/id="profile-top-back">← 返回小伙伴/,'编辑页顶部须有返回按钮');
  assert.match(app,/\$\('#profile-top-back'\)\?\.addEventListener\('click',backToCollection\)/,'返回按钮须能回到小伙伴列表');
});
test('原生帧探针与窗口动画原生重绘可读动画时钟并强制唤醒停滞帧',async()=>{
  const p=page('corner');await new Promise(resolve=>setImmediate(resolve));
  const probe=p.run('window.__pondFrameProbe()');
  assert.equal(probe.paused,false);assert.equal(probe.ready,true);assert.ok(probe.t>=0);
  const frames=p.counts.frames;
  assert.equal(p.run('window.__pondKickFrame()'),true,'未暂停时应能强制走一帧');
  assert.ok(p.counts.frames>frames,'唤醒必须真的渲染');
  p.run('setPausedState(true)');
  assert.equal(p.run('window.__pondKickFrame()'),false,'暂停时不能被宿主唤醒');
  p.run('disposePage()');
  const mac=fs.readFileSync(require.resolve('../native/macos/main.swift'),'utf8');
  assert.match(mac,/startFrameWatch\(\)/);
  assert.match(mac,/window\.__pondKickFrame/);
  assert.match(mac,/t - last\.t < 0\.05/,'连续约一秒不推进才唤醒');
  assert.match(mac,/beginFrontAppTransition\(\)/,'前台切换时启动原生重绘脉冲');
  assert.match(mac,/setNeedsDisplay/,'原生层强制 WebView 图层提交');
  assert.match(mac,/beginActivity\(/,'阻止 App Nap 在窗口动画期间降权');
  assert.match(mac,/windowQueryQueue\.async/,'窗口枚举不能阻塞全局鼠标监听');
  assert.match(mac,/CGWindowListCopyWindowInfo/,'仍要判断点击是否落在其他 App 窗口上');
  assert.match(mac,/config\.preferences\.inactiveSchedulingPolicy = \.none/,'必须在 WebView 创建前关闭挂起策略');
  assert.match(mac,/didDeactivateApplicationNotification/,'最小化要从失活通知开始触发原生重绘');
  assert.match(mac,/startRepaintHeartbeat\(\)/,'空闲后首次切换也要用常驻低频重绘保温');
  assert.match(mac,/CGWindowLevelForKey\(\.desktopWindow\)\) \+ 1/,'层级抬升无效，保留桌面图标可见的原层级');
  assert.match(mac,/Raising this to normal-2 was tested and did not change/,'记录已排除的层级对照');
  assert.match(mac,/moyu-frame-enabled/,'可自测窗口动画期间的帧停滞');
  assert.match(mac,/pane\.window\.display\(\)/,'窗口动画期间强制提交 WebView 图层');
});
test('file:// 客户端始终用同源内嵌视频，图片探测结果不再让底图退回静帧',async()=>{
  const video={dataset:{src:'assets/dragon-scene.mp4'},_src:null,preload:'none',played:0,paused:false,
    getAttribute(k){return k==='src'?this._src:null;},set src(v){this._src=v;},get src(){return this._src;},
    pause(){this.paused=true;},play(){this.played++;return Promise.resolve();},load(){this.loaded=true;}};
  let bed=null;
  const c=vm.createContext({window:{POND_DRAGON_VIDEO:'data:video/mp4;base64,AAAA'},location:{protocol:'file:'},
    settings:{season:'dragon'},mediaReadable:true,dragonVideo:video,embeddedVideoPromise:null,
    renderer:{setVideoBed(v){bed=v;}},console:{warn(){}},document:{head:{appendChild(){}}}});
  vm.runInContext(section('function loadEmbeddedVideo(', '// 龙门这一场')+'\n'+section('function layoutDragonFalls(', 'function pondDpr('),c);
  vm.runInContext('layoutDragonFalls()',c);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(video.dataset.embedded,'1');
  assert.equal(video.src,'data:video/mp4;base64,AAAA','探测为可读时也必须挂内嵌同源源');
  assert.equal(video.played,1);assert.equal(bed,video);
  vm.runInContext("settings.season='spring';layoutDragonFalls();settings.season='dragon';layoutDragonFalls()",c);
  assert.equal(video.paused,true);assert.equal(video.played,2,'切回龙门应继续播放同一段内嵌视频');
});
test('面板鱼预览只在可见且开启时调度，使用30fps真实时间步，关闭后停止',()=>{
  const p=page();const dt=[];p.context.steps=dt;p.run("previewFish={};previewCanvas={};dialog.open=true;drawPreview=value=>steps.push(value);ensureFrame();");
  assert.equal(dt.length,1);let callback=p.raf.values().next().value;p.raf.clear();callback(110);assert.equal(dt.length,1);
  callback=p.raf.values().next().value;p.raf.clear();callback(135);assert.equal(dt.length,2);assert.ok(Math.abs(dt[1]-.035)<1e-8);
  p.run('dialog.open=false');callback=p.raf.values().next().value;p.raf.clear();callback(170);assert.equal(p.raf.size,0);assert.equal(p.run('frameStarted'),false);
});
test('帧率deadline在60/120/144/240Hz输入下不超过60或30fps，晚帧不追帧爆发',()=>{
  for(const target of [30,60])for(const hz of [60,120,144,240]){
    const c={lastFrameInterval:0,nextFrameAt:0};vm.runInNewContext(section('function frameDue(', '// Draw one frame'),c);
    let frames=0;for(let i=0;i<hz*10;i++)if(c.frameDue(i*1000/hz,1000/target))frames++;
    assert.ok(Math.abs(frames-target*10)<=1,`${hz}Hz ${target}fps: ${frames}`);
    assert.equal(c.frameDue(100000,1000/target),true);assert.equal(c.frameDue(100000,1000/target),false);
  }
});
test('标签画布按需保留原DPR，同尺寸resize不重设尺寸，关闭标签释放大画布',()=>{
  const p=page('corner');p.run('settings.names=true;syncLabelCanvas()');assert.deepEqual([p.nodes.get('#labels').width,p.nodes.get('#labels').height],[2560,1440]);
  p.run('settings.names=false;syncLabelCanvas()');assert.deepEqual([p.nodes.get('#labels').width,p.nodes.get('#labels').height],[1,1]);
});
test('Windows季节CPU预算淘汰旧季并保护当前/在途季，未启用预算的平台不受影响',()=>{
  const c={budgetBackdrops:true,BACKGROUND_BUDGET:64*1024*1024,backgroundCache:new Map(),backgroundSizes:new Map(),backgroundMasks:new Map(),backgroundSeason:'summer',pendingSeason:null};
  for(const s of ['spring','summer','autumn']){c.backgroundCache.set(s,Promise.resolve());c.backgroundSizes.set(s,3840*2160*4);c.backgroundMasks.set(s,{width:1920,height:1080});}
  vm.runInNewContext(section('function trimBackgroundCache(', 'function backgroundMask('),c);c.trimBackgroundCache();
  assert.deepEqual([...c.backgroundCache.keys()],['summer']);assert.deepEqual([...c.backgroundMasks.keys()],['summer']);
  c.backgroundCache.set('winter',Promise.resolve());c.backgroundSizes.set('winter',3840*2160*4);c.pendingSeason='winter';c.trimBackgroundCache();assert.equal(c.backgroundCache.size,2);
  c.budgetBackdrops=false;c.backgroundCache.set('spring',Promise.resolve());c.trimBackgroundCache();assert.equal(c.backgroundCache.size,3);
});
test('壁纸首帧保留，暂停停止帧调度，恢复可靠唤醒且不追补暂停时间',async()=>{
  const p=page('corner');await new Promise(resolve=>setImmediate(resolve));assert.equal(p.counts.frames,1);
  p.run('setPausedState(true)');let callback=p.raf.values().next().value;p.raf.clear();callback(140);
  assert.equal(p.counts.frames,1);assert.equal(p.raf.size,0);assert.equal(p.run('frameStarted'),false);
  p.run('setPausedState(false)');assert.equal(p.counts.frames,2);assert.equal(p.raf.size,1);
  p.run('disposePage()');
});
test('resize事件合并到一帧，相同布局不重复重置场景，销毁取消调度',async()=>{
  const p=page('corner');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(p.counts.renderers,1);const layouts=p.counts.layouts;p.run('resize();resize()');assert.equal(p.counts.layouts,layouts);
  const before=p.raf.size;p.run('requestResize();requestResize();requestResize()');assert.equal(p.raf.size,before+1);
  p.run('disposePage();disposePage()');assert.equal(p.raf.size,0);assert.equal(p.run('appDisposed'),true);
});

// 画质自适应：调度空洞（切 App、窗口动画）不能触发降级，真正持续慢才降，恢复要连续流畅且带滞回。
test('画质自适应按帧间隔中位数判定：秒级空洞不降级，持续慢才降级，恢复有滞回',()=>{
  const src=section('const perf={t:0,level:0','function syncBackdrop(');
  const c={window:{}};vm.runInNewContext(src,c);
  const target=60,dpr=2,W=5;
  const fresh=()=>({t:0,level:0,scales:[1,.72,.5],gaps:[],good:0,log:0});
  // 喂 n 个完整判定窗口（窗口累计真实帧间隔到 5s，多一帧触发判定）。
  const feedWindows=(p,elapsed,n)=>{let change=false;const N=Math.ceil(W/elapsed)+1;for(let k=0;k<n;k++)for(let i=0;i<N;i++){const r=c.perfTick(p,elapsed,target,dpr);if(r)change=r;}return change;};
  // 全速帧 + 夹一个 3 秒切 App 空洞：空洞被丢弃，中位数仍是 16ms，不降级。
  let p=fresh();
  feedWindows(p,1/60,1);
  for(let i=0;i<3;i++)c.perfTick(p,3,target,dpr);
  assert.equal(feedWindows(p,1/60,1),false,'切 App 空洞不能触发降级');
  assert.equal(p.level,0,'仍是满速帧，不该降级');
  assert.ok(p.log>55,'中位数应反映真实满速帧，实际 '+p.log);
  // 持续慢：每帧 50ms → 20fps，远低于 45fps 阈值，降级。
  p=fresh();
  assert.equal(feedWindows(p,.05,1),'down','持续慢应降级');
  assert.equal(p.level,1);
  // 恢复要连续四个窗口且 fps>58.8；50fps 不足恢复线，level 不动且连续计数清零。
  feedWindows(p,1/50,2);assert.equal(p.level,1,'50fps 不足以恢复');assert.equal(p.good,0,'低于恢复线时连续计数清零');
  feedWindows(p,1/60,3);assert.equal(p.level,1,'不足四个窗口不能恢复');
  assert.equal(feedWindows(p,1/60,1),'up','连续四个满速窗口后恢复');
  assert.equal(p.level,0);
  // 1× 屏（baseDpr=1）从不降级；降级最多两级。
  p=fresh();
  assert.equal(c.perfTick(p,.05,target,1),false,'1× 屏不该降级');
  feedWindows(p,.05,1);assert.equal(p.level,1);
  feedWindows(p,.05,1);assert.equal(p.level,2,'最多降两级');
  feedWindows(p,.05,1);assert.equal(p.level,2,'到顶后不再降');
});
test('画质自适应统计用真实帧间隔，暂停期不把墙钟空洞累加进窗口',()=>{
  const src=section('const perf={t:0,level:0','function syncBackdrop(');
  const c={window:{}};vm.runInNewContext(src,c);
  const p={t:0,level:0,scales:[1,.72,.5],gaps:[],good:0,log:0};
  // 大量空洞本身不构成一个窗口：窗口只累计有效帧间隔，空洞不推进判定。
  for(let i=0;i<50;i++)c.perfTick(p,5,60,2);
  assert.equal(p.t,0);assert.equal(p.gaps.length,0);
  assert.equal(p.log,0,'只有空洞时不应产生 fps 读数');
});

// 遮挡降帧：轮询要够快、窗口动画结束要立即补测、解除遮挡时必须把上限交还给页面设置。
test('macOS 宿主遮挡降帧：快速轮询、动画结束补测、解除时交还帧率设置',()=>{
  const mac=fs.readFileSync(require.resolve('../native/macos/main.swift'),'utf8');
  assert.match(mac,/commonTimer\(1\.2\)/,'轮询间隔须短于 2 秒，避免最小化后恢复迟缓');
  assert.match(mac,/private func pollCoverage\(\)/,'检测逻辑须可复用，供定时器与补测共同调用');
  assert.match(mac,/repaintPulse = nil[\s\S]{0,200}self\.pollCoverage\(\)/,'窗口动画结束须立即补测一次');
  assert.match(mac,/let cap = pondCovered \? 12 : 0/,'解除遮挡须传 0 把帧率交还页面');
  assert.match(mac,/window\.__pondHostFpsCap && window\.__pondHostFpsCap\(n\)/,'宿主须通过页面接口下发上限');
  const appSrc=fs.readFileSync(require.resolve('../app.js'),'utf8');
  assert.match(appSrc,/window\.__pondHostFpsCap=\(n\)=>\{hostFpsCap=clamp\(Number\(n\)\|\|0,0,144\);nextFrameAt=0;\}/,'0 表示解除限制并立即重排帧');
  assert.match(appSrc,/const targetFps=\(\)=>Math\.min\(hostFps,settings\.quality==='eco'\?30:60,hostFpsCap\|\|144\)/,'上限须与画面品质设置取较小值，不覆盖用户选择');
});

// 锁屏/休眠必须真正冻结：页面暂停之外，宿主的三个重绘/探测定时器也要停，并补上锁屏通知。
test('macOS 宿主锁屏休眠冻结渲染：停掉宿主定时器并监听分布式锁屏通知',()=>{
  const mac=fs.readFileSync(require.resolve('../native/macos/main.swift'),'utf8');
  assert.match(mac,/private var screenLocked = false/,'需要独立的锁屏状态');
  assert.match(mac,/return screensAsleep \|\| screenLocked/,'锁屏与休眠统一为冻结条件');
  assert.match(mac,/BICHI_SELFTEST_UNLOCK[\s\S]{0,160}return false/,'自检可在锁屏会话下解除冻结，正常用户仍按锁屏冻结');
  assert.match(mac,/NSNotification\.Name\("com\.apple\.screenIsLocked"\)/,'须监听分布式锁屏通知：sessionDidResignActive 不覆盖锁屏');
  assert.match(mac,/NSNotification\.Name\("com\.apple\.screenIsUnlocked"\)/,'解锁要恢复');
  assert.match(mac,/private func applyFrozen\(\)/,'冻结入口须统一处理');
  assert.match(mac,/if frozen \{[\s\S]{0,400}coverageTimer\?\.invalidate\(\)[\s\S]{0,400}frameWatch\?\.invalidate\(\)[\s\S]{0,400}repaintHeartbeat\?\.invalidate\(\)/,'冻结须停掉全部宿主定时器');
  assert.match(mac,/startCoveragePolling\(\)[\s\S]{0,100}startFrameWatch\(\)[\s\S]{0,100}startRepaintHeartbeat\(\)/,'解冻须恢复定时器');
  assert.match(mac,/let paused = userPaused \|\| frozen/,'页面暂停条件须包含冻结');
  assert.match(mac,/private var lockPollTimer: Timer\?/,'须有独立的锁屏轮询定时器');
  assert.match(mac,/startLockPolling\(\)/,'启动时须开启锁屏轮询');
  assert.match(mac,/CGSessionCopyCurrentDictionary\(\)[\s\S]{0,120}CGSSessionScreenIsLocked/,'须轮询系统会话的权威锁屏状态');
  assert.match(mac,/guard locked != screenLocked else \{ return \}/,'锁屏状态变化时才切换冻结，避免反复重启定时器');
  assert.match(mac,/pane\.rects\.contains \{ \$0\.insetBy\(dx: -24, dy: -24\)\.contains\(mouse\) \}/,'指针靠近卡片时须恢复热区刷新，避免首次点击落空');
  assert.match(mac,/pane\.rects\.contains \{ \$0\.insetBy\(dx: -6, dy: -6\)\.contains\(mouse\) \}/,'热区须有容差，卡片边缘也能点到');
});

// 自动降级开关：关闭后必须立即回到满精度，并且不再启动自适应判定。
test('自动降级开关：默认开启，关闭后强制不降级且立刻恢复清晰度',()=>{
  const appSrc=fs.readFileSync(require.resolve('../app.js'),'utf8');
  assert.match(appSrc,/quality:'high',autoDowngrade:true/,'默认开启自动降级');
  assert.match(appSrc,/'chat','autoDowngrade','autoWeather'/,'存档须读写开关状态');
  assert.match(appSrc,/if\(time>4&&settings\.autoDowngrade\)/,'关闭后不再判定帧率');
  assert.match(appSrc,/function forceNoDowngrade\(\)\{\s*perf\.level=0;perf\.t=0;perf\.gaps\.length=0;perf\.good=0;perf\.log=0;\s*if\(renderer\)resize\(\);\s*\}/,'关闭时须清空判定历史并立即重建画布');
  assert.match(appSrc,/if\(!settings\.autoDowngrade\)forceNoDowngrade\(\)/,'外部保存关闭开关时也要恢复清晰度');
  assert.match(appSrc,/\['autoDowngrade','自动降低画质','帧率不足时自动降低画面精度；关闭后始终保持清晰'\]/,'设置面板须提供开关');
  assert.match(appSrc,/input\.dataset\.setting==='autoDowngrade'&&!input\.checked\)forceNoDowngrade\(\)/,'界面关闭开关时立即恢复清晰度');
});

test('色彩配置按景色分别保存、读档过滤非法值，并可被宿主实时调整',async()=>{
  const p=page();await new Promise(resolve=>setImmediate(resolve));
  p.run("setGrade('xian','sat',1.4);setGrade('spring','contrast',.7);");
  const grade=season=>JSON.parse(p.run(`JSON.stringify(gradeFor('${season}'))`));
  assert.deepEqual(grade('xian'),{sat:1.4,bright:1,contrast:1});
  assert.deepEqual(grade('spring'),{sat:1,bright:1,contrast:.7});
  assert.deepEqual(grade('dragon'),{sat:1,bright:1,contrast:1},'未配置的景色保持原画');
  p.run("readSettings({colorGrading:{xian:{sat:0.01,bright:9},dragon:{contrast:.5},bogus:{sat:2}}})");
  assert.deepEqual(grade('xian'),{sat:.2,bright:2,contrast:1},'越界值须夹紧');
  assert.deepEqual(grade('dragon'),{sat:1,bright:1,contrast:.5});
  assert.equal(p.run("settings.colorGrading.bogus"),undefined,'未知景色不入库');
  const state=p.run("window.pondControl.set({season:'xian',grade:{sat:1.2}})");
  assert.equal(state.colorGrading.xian.sat,1.2,'宿主可只改当前景色的单项参数');
  assert.equal(state.colorGrading.spring.contrast,.7,'其它景色不受影响');
  assert.match(app,/scene\.setLook\(settings\.weather,settings\.night,dt,settings,twilightNightK\(\),gradeFor\(\)\)/,'每帧都要把当前景色的配置交给渲染');
  assert.match(app,/id="grade-season"/,'设置面板须能选择要配置的景色');
  assert.match(app,/id="grade-\$\{k\}"/,'三个滑块由同一模板生成');
  for(const [k,n] of [['sat','饱和度'],['bright','亮度'],['contrast','对比度']])assert.match(app,new RegExp(`\\['${k}','${n}'`),`须提供${n}滑块`);
  assert.match(app,/id="grade-reset"/,'须能单独还原当前景色');
  const mac=fs.readFileSync(require.resolve('../native/macos/main.swift'),'utf8');
  assert.match(mac,/\("仙 · 仙池云雾", "xian"\)/,'状态栏菜单须有仙池选项');
});
