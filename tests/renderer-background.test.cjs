const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const core=require('../core.js');

function renderer(kind='webgl2',bed,design){
  const calls=[],constants=new Map();let id=0;
  const faults={};
  const gl=new Proxy({}, {get(_,name){
    if(typeof name==='string'&&name===name.toUpperCase()){
      if(!constants.has(name))constants.set(name,++id);return constants.get(name);
    }
    return (...args)=>{
      calls.push([name,...args]);
      if(name.startsWith('create'))return {id:++id};
      if(name==='getExtension'||name==='getShaderParameter'||name==='getProgramParameter')return true;
      if(name==='checkFramebufferStatus')return faults.framebuffer?gl.FRAMEBUFFER_UNSUPPORTED:gl.FRAMEBUFFER_COMPLETE;
      if(name==='getError')return faults.upload?gl.OUT_OF_MEMORY:gl.NO_ERROR;
      if(name==='isContextLost')return !!faults.lost;
      if(name==='getUniformLocation')return args[1];
    };
  }});
  const canvasContext=()=>new Proxy({globalCompositeOperation:'source-over',globalAlpha:1},{get(target,name){
    if(name in target)return target[name];
    return (...args)=>{
      calls.push(['2d',name,target.globalCompositeOperation,...args]);
      if(name==='getImageData')return {data:new Uint8ClampedArray([255,0,0,255,0,255,255,255,128,0,0,128])};
    };
  }});
  const ctx=canvasContext();
  const canvas={width:1,height:1,addEventListener(){},getContext(type){return type==='webgl2'?(kind==='webgl2'?gl:null):ctx;}};
  const context={window:{PondCore:core},console,document:{createElement(){const context=canvasContext();return {width:1,height:1,getContext(){return context;}};}}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../gl.js'),'utf8'),context);
  const image=bed||{width:2560,height:1440},mask={width:image.width/2,height:image.height/2};
  const r=context.window.PondGL.createRenderer(canvas,image,{},null,mask,design);
  assert.equal(r.kind,kind);
  return {r,calls,image,mask,canvas,faults,createRenderer:context.window.PondGL.createRenderer};
}

test('WebGL 目标或贴图失败时可保留底图并切换到 Canvas，丢失上下文不算成功出帧',()=>{
  const {r,calls,faults,canvas,image,mask,createRenderer}=renderer();
  faults.framebuffer=true;
  assert.throws(()=>r.resize(390,844,2,'high'),/framebuffer unavailable/);
  assert.ok(calls.some(c=>c[0]==='deleteFramebuffer'),'失败的帧缓冲也应释放');
  faults.framebuffer=false;r.resize(390,844,2,'high');
  faults.lost=true;assert.equal(r.render(0,0,{}),false);faults.lost=false;
  const env={sun:[-.45,.45,.77],shadowDir:[.7,.72],cloudWind:[20,-7],moonDisc:[0,0,1,0]};
  faults.upload=true;assert.throws(()=>r.render(0,0,env),/WebGL frame failed/);
  calls.length=0;
  const fallback=createRenderer(canvas,image,{},null,mask,undefined,true);
  assert.equal(fallback.kind,'2d');fallback.resize(390,844,2,'high');
  assert.deepEqual(Array.from(fallback.imageToScreen(0,0)),Array.from(r.imageToScreen(0,0)));
  assert.ok(!calls.some(c=>c[0]==='texImage2D'),'降级后不再申请 WebGL 贴图');
});

test('内嵌底图解码失败后仍可读安装包里的同季 PNG，再次请求复用成功结果',async()=>{
  const app=fs.readFileSync(require.resolve('../app.js'),'utf8');
  const attempts=[];
  class Image {
    set src(src){this.url=src;attempts.push(src);queueMicrotask(()=>this.onload());}
    decode(){return this.url.startsWith('data:')?Promise.reject(Error('decode failed')):Promise.resolve();}
  }
  const context={window:{POND_IMAGES:{winter:'data:bad'}},backgroundCache:new Map(),backgroundSizes:new Map(),SEASONS:core.SEASONS,Image};
  vm.runInNewContext(app.slice(app.indexOf('function loadBackground('),app.indexOf('async function syncSeason(')),context);
  const request=context.loadBackground('winter');
  assert.equal((await request).url,core.SEASONS.winter.image);
  assert.equal(context.loadBackground('winter'),request);
  assert.deepEqual(attempts,['data:bad',core.SEASONS.winter.image]);
});

test('安卓壁纸先绘制本地静图，等 WebView 画面可合成后才允许替换',()=>{
  const source=fs.readFileSync(require.resolve('../android/java/com/bichi/koipond/PondWallpaperService.java'),'utf8');
  const host=fs.readFileSync(require.resolve('../android/java/com/bichi/koipond/PondWeb.java'),'utf8');
  const app=fs.readFileSync(require.resolve('../app.js'),'utf8');
  assert.match(source,/if \(bridge\) \{\s*drawStill\(\);[^\n]*\n\s*startBridge\(/);
  assert.match(source,/if \(!pondFrameReady \|\| holder == null \|\| r != reader\) return;[\s\S]*?canvas\.drawBitmap\(bitmap/);
  assert.match(host,/pondFrameReady\(\)[\s\S]*?postVisualStateCallback[\s\S]*?onPondFrame\.accept\(owner\)/);
  assert.match(app,/rendered=renderer\.render[\s\S]*?if\(rendered!==false\)[\s\S]*?PondHost\?\.pondFrameReady/);
});

test('季节预热只上传一次纹理，反复切换不分配帧缓冲、不重传图片、不改变画布大小',()=>{
  const {r,calls,image,mask,canvas}=renderer();r.resize(1280,720,2,'high');
  const summer={width:2560,height:1440},summerMask={width:1280,height:720};
  calls.length=0;r.prepareBackground(summer,summerMask);
  assert.equal(calls.filter(c=>c[0]==='texImage2D').length,2);
  calls.length=0;
  const size=[canvas.width,canvas.height];
  for(let i=0;i<30;i++){
    r.prepareBackground(summer,summerMask);
    r.setBackground(i%2?image:summer,i%2?mask:summerMask);
    r.resize(1280,720,2,'high');
  }
  assert.equal(calls.length,0,'缓存切换与相同尺寸 resize 应不发出 GPU 分配或上传命令');
  assert.deepEqual([canvas.width,canvas.height],size);
  r.resize(390,844,2,'high');
  assert.ok(calls.some(c=>c[0]==='createFramebuffer'),'真实窗口变化仍须重建渲染尺寸');
  assert.ok(calls.some(c=>c[0]==='deleteFramebuffer'),'释放旧尺寸缓冲');
});

test('阴雨雪切回晴天清空已有云影贴图，晴天不生成云影，多云可恢复',()=>{
  const {r,calls}=renderer();r.resize(1280,720,1,'high');
  const context={window:{PondCore:core}};
  for(const file of ['art.js','scene.js'])vm.runInNewContext(fs.readFileSync(require.resolve(`../${file}`),'utf8'),context);
  const env=(weather,night=false)=>Object.assign(context.window.PondScene.lookFor(weather,night),{sun:[-.45,.45,.77],shadowDir:[.7,.72],cloudWind:[20,-7],moonDisc:[0,0,1,0],causticCell:90});
  for(const night of [false,true])for(const weather of ['cloudy','rain','snow']){
    calls.length=0;r.render(0,1/60,env(weather,night));
    const coverAt=calls.findIndex(c=>c[0]==='uniform1f'&&c[1]==='uCover'&&c[2]>0);
    assert.ok(coverAt>=0,`${weather} 生成云影`);
    const cloudTarget=calls.slice(0,coverAt).findLast(c=>c[0]==='bindFramebuffer')[2];
    for(let frame=0;frame<2;frame++){
      calls.length=0;r.render(frame+1,1/60,env('sunny',night));
      const cloudAt=calls.findIndex(c=>c[0]==='bindFramebuffer'&&c[2]===cloudTarget);
      assert.ok(cloudAt>=0,'使用同一云影缓冲');
      const end=calls.findIndex((c,i)=>i>cloudAt&&c[0]==='bindFramebuffer');
      const cloudPass=calls.slice(cloudAt+1,end);
      if(frame===0){
        assert.ok(cloudPass.some(c=>c[0]==='clearColor'&&c.slice(1).join(',')==='0,0,0,1'),'云影贴图清为全亮水面的零遮影值');
        assert.ok(cloudPass.some(c=>c[0]==='clear'));
      }else assert.ok(!cloudPass.some(c=>c[0]==='clear'),'晴天已清空后不再逐帧重复 clear');
      assert.ok(!cloudPass.some(c=>c[0]==='drawArrays'||c[0]==='drawElements'),'晴天直接清空，不运行云噪声生成');
      assert.ok(!calls.some(c=>c[0]==='uniform1f'&&c[1]==='uCover'));
    }
    calls.length=0;r.render(3,1/60,env('cloudy',night));
    assert.ok(calls.some(c=>c[0]==='uniform1f'&&c[1]==='uCover'&&c[2]>0),'切回多云恢复动态云影');
  }
});

// Virtual image dimensions only: the oversized compatibility case never loads an 8K artwork file.
for(const [width,height,label] of [[3840,2160,'4K'],[7680,4320,'超大输入兼容']])for(const kind of ['webgl2','2d'])test(`${kind}：${label} 底图仍按 2560×1440 标注尺度映射，切换底图不移动荷叶与鱼`,()=>{
  const small=renderer(kind);small.r.resize(1280,720,1,'high');
  const big=renderer(kind,{width,height},{width:2560,height:1440});big.r.resize(1280,720,1,'high');
  for(const [x,y] of [[0,0],[110,365],[690,930],[2560,1440]])assert.deepEqual(
    Array.from(big.r.imageToScreen(x,y)),Array.from(small.r.imageToScreen(x,y)),`${label} 底图与设计尺度的屏幕位置一致`
  );
  big.r.setBackground({width,height},{width:2560,height:1440});
  for(const [x,y] of [[0,0],[110,365],[2560,1440]])assert.deepEqual(
    Array.from(big.r.imageToScreen(x,y)),Array.from(small.r.imageToScreen(x,y)),'换底图后无需 resize'
  );
});

test('8K 底图切换四季：荷叶、鱼食与锦鲤都留在鱼塘水域',()=>{
  const {r}=renderer('webgl2',{width:7680,height:4320},{width:2560,height:1440});r.resize(1280,720,1,'high');
  const context={window:{PondCore:core},ImageData:class{constructor(w,h){this.width=w;this.height=h;this.data=new Uint8ClampedArray(w*h*4);}}};
  for(const file of ['art.js','scene.js'])vm.runInNewContext(fs.readFileSync(require.resolve(`../${file}`),'utf8'),context);
  const random=core.randomSeed(41),fish=Array.from({length:8},(_,i)=>core.createFish(i,random));
  const sim=new core.PondSimulation(fish,1280,720,random);
  const scene=new context.window.PondScene.PondScene(r,sim);
  for(const season of ['summer','autumn','winter','spring']){
    r.setBackground({width:7680,height:4320},{width:2560,height:1440});
    scene.setSeason(season);scene.layout(1280,720);
    assert.ok(scene.lotusPlants.length>0,`${season} 有荷叶`);
    for(const p of scene.lotusPlants)assert.ok(sim.isWater(p.x,p.y,p.r),`${season} 荷叶完整轮廓留在水面`);
    for(const f of sim.fish)assert.ok(sim.isWater(f.x*1280,f.y*720,sim.fishMargin(f)),`${season} 锦鲤留在水面`);
    const feed=sim.habitat.project(640,360,5);
    assert.ok(feed&&sim.isWater(...feed,4),`${season} 池心可投喂`);
  }
});

for(const kind of ['webgl2','2d'])test(`${kind}：更换图片后无需 resize，坐标映射立即匹配新图`,()=>{
  const {r}=renderer(kind);r.resize(390,844,1,'high');
  const image={width:1440,height:2560};r.setBackground(image,{width:720,height:1280});
  const context={window:{PondCore:core}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../gl.js'),'utf8'),context);
  const {fitBed,bedToScreen}=context.window.PondGL;
  const bed=fitBed(image.width,image.height,390,844,true);
  for(const [x,y] of [[0,0],[720,1280],[1440,2560]])assert.deepEqual(
    Array.from(r.imageToScreen(x,y)),Array.from(bedToScreen(bed,x/1440,y/2560,390,844))
  );
});

test('Canvas：前景遮挡优先级最高，所有精灵层与水纹画完后统一擦除，季节遮罩只提取一次',()=>{
  const {r,calls,image,mask}=renderer('2d');r.resize(1280,720,1,'high');
  calls.length=0;r.prepareBackground(image,mask);
  const pixels=calls.find(c=>c[0]==='2d'&&c[1]==='putImageData')[3].data;
  assert.deepEqual([pixels[3],pixels[7],pixels[11]],[255,0,64],'阴影与湿边不是前景，边缘 alpha 保留');
  const sprite=(name)=>({canvas:{name,width:10,height:10},ppu:1,px:.5,py:.5});
  const under=sprite('under'),lotus=sprite('lotus'),air=sprite('air');
  calls.length=0;
  for(let frame=0;frame<2;frame++){
    r.sprite('under',under,500,100,0,1,1);
    r.plant('plants',lotus,500,100,0,1,1,0,true,1);
    r.sprite('air',air,500,100,0,1,1);
    r.render(frame/60,1/60);
  }
  const draws=calls.filter(c=>c[0]==='2d'&&c[1]==='drawImage');
  const cut=draws.findIndex(c=>c[2]==='destination-out');
  assert.ok(cut>0,'画完所有层后统一擦除前景区域');
  assert.ok(draws.slice(0,cut).some(c=>c[3]===under.canvas),'水下鱼在擦除之前绘制');
  assert.ok(draws.slice(0,cut).some(c=>c[3]===lotus.canvas),'荷花同样受前景遮挡');
  assert.ok(draws.slice(0,cut).some(c=>c[3]===air.canvas&&c[2]==='source-over'),'空中层也受前景遮挡');
  assert.equal(calls.filter(c=>c[1]==='getImageData').length,0,'连续渲染复用遮罩');
  const nextMask={width:1280,height:720};r.setBackground(image,nextMask);r.render(1,1/60);
  assert.equal(calls.filter(c=>c[1]==='getImageData').length,1,'换季更新遮挡');
});

for(const [w,h,mode] of [[1280,720,'auto'],[390,844,'auto'],[2560,720,'dual']])test(`Canvas 前景遮罩与底图坐标一致：${w}×${h} ${mode}`,()=>{
  const {r,calls,mask}=renderer('2d',{width:7680,height:4320},{width:2560,height:1440});
  r.resize(w,h,2,'high',mode);calls.length=0;r.render(0,1/60);
  const matrix=calls.find(c=>c[0]==='2d'&&c[1]==='transform').slice(3);
  const [a,b,c,d,e,f]=matrix;
  for(const [u,v] of [[0,0],[.8,.2],[1,1]]){
    const actual=[a*u*mask.width+c*v*mask.height+e,b*u*mask.width+d*v*mask.height+f];
    const expected=r.imageToScreen(u*2560,v*1440);
    actual.forEach((value,i)=>assert.ok(Math.abs(value-expected[i])<1e-8));
  }
});

test('CSS 底图同步 Canvas 和待出帧 WebGL 的旋转裁切，无渲染器时清除临时样式',()=>{
  const source=fs.readFileSync(require.resolve('../app.js'),'utf8');
  const sync=source.slice(source.indexOf('function syncBackdrop(){'),source.indexOf('function resize(){'));
  for(const [w,h,mode] of [[1280,720,'auto'],[390,844,'auto'],[2560,720,'dual']]){
    const {r}=renderer('2d',{width:7680,height:4320},{width:2560,height:1440});r.resize(w,h,1,'high',mode);
    const bed={style:{}},context={renderer:r,POND_MAP:core.POND_MAP,$(){return bed;}};
    vm.runInNewContext(`${sync}\nsyncBackdrop();`,context);
    assert.equal(bed.style.backgroundSize,'100% 100%');
    const [a,b,c,d,e,f]=bed.style.transform.slice(7,-1).split(',').map(Number);
    for(const [x,y] of [[0,0],[2100,300],[2560,1440]]){
      const expected=r.imageToScreen(x,y),actual=[a*x+c*y+e,b*x+d*y+f];
      actual.forEach((value,i)=>assert.ok(Math.abs(value-expected[i])<1e-8,'CSS 底图与鱼、前景遮罩一致'));
    }
    const transform=bed.style.transform;
    context.renderer={kind:'webgl2',imageToScreen:r.imageToScreen};vm.runInNewContext('syncBackdrop();',context);
    assert.equal(bed.style.transform,transform,'WebGL 首帧到来前 CSS 底图也要对齐');
    context.renderer=null;vm.runInNewContext('syncBackdrop();',context);
    for(const key of ['width','height','transform','transformOrigin','backgroundSize'])assert.equal(bed.style[key],'');
  }
});

test('石头天气绘制绑定共用岸线遮罩，最终折射检测岸线避免拖入岸石',()=>{
  const {r,calls}=renderer();r.resize(1280,720,1,'high');
  const shaders=calls.filter(c=>c[0]==='shaderSource').map(c=>c[2]);
  const final=shaders.find(s=>s.includes('float crossed ='));
  assert.ok(final&&final.includes('bedUv(clamp(vUv + offset * .5'),'折射同时检测终点和半程');
  assert.ok(final.includes('offset *= 1. - smoothstep'),'进入岸石的折射位移平滑回到本像素');
  const stone=shaders.find(s=>s.includes('if (vWet < .05)'));
  assert.ok(stone&&stone.includes('a *= texture(uFloat, vUv).r'),'石头后绘制不能越过共用水岸遮罩');
  const context={window:{PondCore:core}};
  for(const file of ['art.js','scene.js'])vm.runInNewContext(fs.readFileSync(require.resolve(`../${file}`),'utf8'),context);
  const env=Object.assign(context.window.PondScene.lookFor('sunny',false),{sun:[-.45,.45,.77],shadowDir:[.7,.72],cloudWind:[20,-7],moonDisc:[0,0,1,0],causticCell:90});
  calls.length=0;r.floater(1200,800,100,70,0,0,0,0,0,1,0);r.render(0,1/60,env);
  assert.ok(calls.some(c=>c[0]==='uniform1i'&&c[1]==='uFloat'&&c[2]===4),'天气层实际绑定岸线纹理，不能默认采样底图');
});

test('植物网格弯曲保留根部，绑定水面斜率且连续动画不重新上传贴图',()=>{
  const {r,calls}=renderer();r.resize(1280,720,1,'high');
  const context={window:{PondCore:core}};
  for(const file of ['art.js','scene.js'])vm.runInNewContext(fs.readFileSync(require.resolve(`../${file}`),'utf8'),context);
  const env=context.window.PondScene.lookFor('sunny',false);
  Object.assign(env,{sun:[-.45,.45,.77],shadowDir:[.7,.72],cloudWind:[20,-7],moonDisc:[0,0,1,0],causticCell:90});
  const def={w:120,h:172,ppu:2,px:.5,py:1,u0:.1,v0:.2,u1:.2,v1:.3};
  calls.length=0;
  for(let frame=0;frame<3;frame++){
    r.plant('plants',def,400,600,0,1,1,5,false,1);
    r.render(frame/60,1/60,env);
    const mesh=calls.filter(c=>c[0]==='bufferData'&&c[2]?.length===63*16).at(-1)[2];
    assert.ok(Array.from(mesh).every(Number.isFinite));
    assert.equal(mesh[0],375,'顶端向风弯曲 5 像素');
    assert.equal(mesh[54*16],370,'底端保留原来的根部位置');
    assert.equal(mesh[15],-2,'植物标记与锦鲤的光泽数据分开');
  }
  assert.ok(calls.some(c=>c[0]==='uniform1i'&&c[1]==='uPlantSurface'&&c[2]===3));
  assert.equal(calls.filter(c=>c[0]==='texImage2D'||c[0]==='texSubImage2D'||c[0]==='createTexture').length,0);
});

test('手机与动态壁纸：换季只保留当前一季的底图纹理，切回时按需重新上传',()=>{
  const {r,calls,image,mask}=renderer();r.resize(1280,720,2,'high');
  const summer={width:2560,height:1440},summerMask={width:1280,height:720};
  r.prepareBackground(summer,summerMask);
  calls.length=0;
  r.setBackground(summer,summerMask,true);
  assert.equal(calls.filter(c=>c[0]==='texImage2D').length,0,'已上传的一季直接复用');
  assert.equal(calls.filter(c=>c[0]==='deleteTexture').length,2,'上一季的底图与遮罩纹理被释放');
  calls.length=0;
  r.prepareBackground(image,mask);
  assert.equal(calls.filter(c=>c[0]==='texImage2D').length,2,'切回上一季时重新上传');
  // 桌面浏览器不受影响：不带 keepOnly 的切换仍保留四季纹理，秒切不重传。
  calls.length=0;r.setBackground(image,mask);
  assert.equal(calls.filter(c=>c[0]==='deleteTexture').length,0);
});

test('四季底图不再预热：只有切过去的那一季才取，默认场景是龙门视频；画布的触摸不落到页面手势',()=>{
  const app=fs.readFileSync(require.resolve('../app.js'),'utf8');
  assert.match(app,/const lightBackdrops=wallpaperMode\|\|cornerMode\|\|matchMedia\('\(pointer: coarse\)'\)\.matches/);
  // 曾经在空闲里把剩下四个季节挨个取下、解码、建遮罩：单张 4K 十兆上下，全砸在首屏那几秒里。
  // 现在没有预热路径了，底图只在 syncSeason 真正切到那一季时才取。
  assert.ok(!/warmBackgrounds/.test(app),'不应再有预热函数');
  assert.equal((app.match(/loadBackground\(/g)||[]).length,2,'loadBackground 只应有定义与 syncSeason 里那一次调用');
  assert.match(app,/const image=await loadBackground\(season\)/);
  assert.match(app,/const defaults=\{season:'xian'/);
  assert.match(app,/setBackground\(image,backgroundMask\(season,image\),lightBackdrops\)/);
  const css=fs.readFileSync(require.resolve('../style.css'),'utf8');
  assert.match(css,/#world\{touch-action:none(;|\})/);
  // 首帧之前那块占位也不能再指着 4K 底图，否则每次打开都要白下一张十兆的图。
  const bed=css.match(/\.pond-bed\{background:([^;}]*)/);
  assert.ok(bed&&!/url\(/.test(bed[1]),'占位底图不应再引用 4K 底图');
});

test('单路循环视频回卷时用尾帧淡入，接缝不再硬切',()=>{
  const source=fs.readFileSync(require.resolve('../gl.js'),'utf8');
  const section=source.slice(source.indexOf('function bedFrame('),source.indexOf('function render('));
  const video={readyState:2,videoWidth:1280,duration:12,currentTime:11.9};
  const state={videoBed:video,xf:null};
  const c=vm.createContext({state,twinFor:()=>null});
  vm.runInContext(section,c);
  c.bedFrame();
  assert.equal(state.xf.seam,undefined,'还没回卷时不淡出');
  video.currentTime=.02;
  c.bedFrame();
  assert.ok(state.xf.seam>.5,`回卷应开启约半秒尾帧淡入，实际 ${state.xf.seam}`);
  assert.equal(state.xf.seamTotal,state.xf.seam);
  video.currentTime=.2;
  c.bedFrame();
  assert.equal(state.xf.seam,state.xf.seamTotal,'正常前进不再重置淡入');
});

test('视频底图只分配一次纹理，晴天云影不再逐帧清空',()=>{
  const {r,calls}=renderer();r.resize(1280,720,1,'high');
  const env={sun:[-.45,.45,.77],shadowDir:[.7,.72],cloudWind:[20,-7],moonDisc:[0,0,1,0],
    cloudCover:0,cloudShade:0,caustic:.2,causticCell:80,causticTint:[1,1,1],shadow:.8,
    water:[.3,.4,.4],refract:14,glint:1,glintColor:[1,1,1],sky:[.8,.8,.8],skyK:.02,
    vignette:.3,moon:0,bright:1,sat:1,shade:.1,tint:[1,1,1],mist:0,flash:0,wave:.6,ripple:9};
  calls.length=0;r.render(1,1/60,env);const firstClear=calls.filter(c=>c[0]==='clear').length;
  calls.length=0;r.render(2,1/60,env);const secondClear=calls.filter(c=>c[0]==='clear').length;
  assert.ok(secondClear<firstClear,`晴天第二帧应少一次云影 clear：${firstClear} -> ${secondClear}`);

  const video={readyState:2,videoWidth:1280,videoHeight:720,duration:12,currentTime:1,
    src:'assets/dragon.mp4',currentSrc:'assets/dragon.mp4',cloneNode:()=>null,
    play:()=>Promise.resolve(),pause(){},load(){},dataset:{}};
  r.setVideoBed(video);
  calls.length=0;r.render(3,1/60,env);
  assert.equal(calls.filter(c=>c[0]==='texImage2D').length,1,'首帧分配一次 1280×720 纹理');
  assert.ok(calls.some(c=>c[0]==='texSubImage2D'),'首帧内容用增量上传');
  video.currentTime=1.2;
  calls.length=0;r.render(4,1/60,env);
  assert.equal(calls.filter(c=>c[0]==='texImage2D').length,0,'后续帧不再重新分配纹理');
  assert.ok(calls.some(c=>c[0]==='texSubImage2D'),'后续帧继续增量上传');
});

test('高清视频底图开关：默认 1280 流畅，打开后按 4K 原生直传',()=>{
  const {r,calls}=renderer();r.resize(1280,720,1,'high');
  const env={sun:[-.45,.45,.77],shadowDir:[.7,.72],cloudWind:[20,-7],moonDisc:[0,0,1,0],
    cloudCover:0,cloudShade:0,caustic:.2,causticCell:80,causticTint:[1,1,1],shadow:.8,
    water:[.3,.4,.4],refract:14,glint:1,glintColor:[1,1,1],sky:[.8,.8,.8],skyK:.02,
    vignette:.3,moon:0,bright:1,sat:1,shade:.1,tint:[1,1,1],mist:0,flash:0,wave:.6,ripple:9};
  const video={readyState:2,videoWidth:3840,videoHeight:2160,duration:15,currentTime:1,
    src:'assets/xian-scene.mp4',currentSrc:'assets/xian-scene.mp4',cloneNode:()=>null,
    play:()=>Promise.resolve(),pause(){},load(){},dataset:{seamSeconds:.9}};
  r.setVideoBed(video);
  calls.length=0;r.render(3,1/60,env);
  let alloc=calls.find(c=>c[0]==='texImage2D');
  assert.equal(alloc[4],1280,'默认仍按 1280 宽上传，保证帧率');
  assert.equal(alloc[5],720);

  r.setBedHiRes(true);video.currentTime=2;
  calls.length=0;r.render(4,1/60,env);
  alloc=calls.find(c=>c[0]==='texImage2D');
  assert.ok(alloc,'切换分辨率后重新分配纹理');
  assert.equal(alloc[4],3840);assert.equal(alloc[5],2160);
  const sub=calls.find(c=>c[0]==='texSubImage2D');
  assert.equal(sub[7],video,'高清档直接上传 video，避免 4K drawImage 吃 CPU');

  r.setBedHiRes(false);video.currentTime=3;
  calls.length=0;r.render(5,1/60,env);
  alloc=calls.find(c=>c[0]==='texImage2D');
  assert.equal(alloc[4],1280,'关掉开关后回到流畅档');
});

test('色彩配置的对比度作为 uniform 送到最终水面与漂浮物着色器',()=>{
  const {r,calls}=renderer();r.resize(1280,720,2,'high');
  const env={sun:[-.45,.45,.77],shadowDir:[.7,.72],cloudWind:[20,-7],moonDisc:[0,0,1,0],bright:1.1,sat:1.2,contrast:1.3,
    tint:[1,1,1],sky:[.6,.7,.8],glintColor:[1,1,1],refract:15,glint:.2,skyK:.05,vignette:.5,moon:0,shade:.3,cloudShade:.1};
  calls.length=0;r.render(1,1/60,env);
  const uploads=calls.filter(c=>c[0]==='uniform1f'&&c[1]==='uContrast');
  assert.ok(uploads.length>=1,'最终水面着色器要应用对比度');
  assert.ok(uploads.every(c=>c[2]===1.3));
  const source=fs.readFileSync(require.resolve('../gl.js'),'utf8');
  assert.equal((source.match(/gl\.uniform1f\(p\.u\('uContrast'\)/g)||[]).length,2,'最终层与漂浮层都要上传对比度');
  calls.length=0;r.render(2,1/60,{...env,contrast:undefined});
  assert.ok(calls.filter(c=>c[0]==='uniform1f'&&c[1]==='uContrast').every(c=>c[2]===1),'缺省对比度保持中性');
});
