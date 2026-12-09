(function (root) {
  'use strict';
  const PALETTES = [
    { name: '红白', base: '#f5f0e2', spot: '#cc4a2c', fin: '#f3f0e6', kind: 'kohaku' },
    { name: '大正三色', base: '#f3eee1', spot: '#c8482c', second: '#1d2526', fin: '#f0ede3', kind: 'sanke' },
    { name: '黄金', base: '#d9a23a', spot: '#d49a2e', fin: '#e2b458', kind: 'ogon' },
    { name: '白写', base: '#efeee5', spot: '#1e2727', fin: '#ecebe3', kind: 'utsuri' },
    { name: '丹顶', base: '#f6f3ea', spot: '#cf3f2b', fin: '#f2f1e9', kind: 'tancho' },
    { name: '墨鲤', base: '#2a3130', spot: '#161c1d', fin: '#444c49', kind: 'karasu' },
    { name: '纯红', base: '#cb3025', spot: '#cb3025', fin: '#c9382c', kind: 'benigoi' }
  ];
  const fishPalette = f => PALETTES[f.palette] || PALETTES[0];
  // Fish body in local units: nose at +34, tail tip at -58; sprites span x -60..36, y -14..14.
  const BODY = { nose: 34, tail: -58, length: 92, segments: 16, rigid: 5, left: -60, width: 96, half: 14 };
  // Bank-slide trials, shared by every koi instead of rebuilt per frame.
  const SLIDE_FRACTIONS = [1, .5, .25];
  // Body points tested against the stones every frame: nose, quarters, mid, tail. Five samples keep
  // a bent body from cutting a rock corner without walking the whole spine.
  const ROCK_BODY_MARKS = [0, 16];
  const TAU = Math.PI * 2;
  function randomSeed(seed) { let s = seed >>> 0; return () => { s = (1664525 * s + 1013904223) >>> 0; return s / 4294967296; }; }
  function weatherFromCode(code) { if ([71,73,75,77,85,86].includes(code)) return 'snow'; if (code >= 51) return 'rain'; if (code >= 2) return 'cloudy'; return 'sunny'; }
  const seasonFromMonth = (month, southernHemisphere = false) => {
    // JS months are 0-based; southern-hemisphere seasons are shifted by half a year.
    const local = southernHemisphere ? (month + 6) % 12 : month;
    if (local >= 2 && local <= 4) return 'spring';
    if (local >= 5 && local <= 7) return 'summer';
    if (local >= 8 && local <= 10) return 'autumn';
    return 'winter';
  };
  const clamp = (x,a,b) => Math.max(a,Math.min(b,x));
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  // Shorelines are traced against the 2048×1152 artwork guide, then stored as UVs.
  // Keep the guide size explicit: the runtime design space is 2560×1440, while the
  // authoritative 4K seasonal paintings are 3840×2160. Mixing those spaces is the easiest
  // way to make an apparently small boundary edit drift after a resize or rotation.
  const MAP_GUIDE = Object.freeze({ width: 2048, height: 1152 });
  const DESIGN_SPACE = Object.freeze({ width: 2560, height: 1440 });
  const mapPoint = ([x,y]) => [x / MAP_GUIDE.width, y / MAP_GUIDE.height];
  // The pond is not seen from straight above: the view is a slanted one, so the far bank lies further
  // from the eye than the water at the near edge. What rests on the surface — a pellet, a ripple — is
  // therefore drawn for its place in the scene. t is that place, 0 at the far edge and 1 at the near one.
  // k is how large a thing of a given size reads there (near water is closer, so bigger); squash is the
  // ratio of a circle lying flat on the water (a distant circle is foreshortened into a flat ellipse, a
  // near one is nearly round). Both climb smoothly from the far edge to the near one.
  function surfaceView(t) {
    t = clamp(t, 0, 1);
    return { k: .74 + .48 * t, squash: .46 + .26 * t * t };
  }
  // Koi and turtles are solid animals, not flat discs lying on the water, so their near/far size
  // difference is stronger than a ripple's while the vertical squash stays gentle: a turtle high up
  // the pond must plainly read as smaller than one close to the eye without looking like a cut-out.
  // .55→1.45 那版差到 2.6 倍：同一条鱼贴到画面上沿就缩成一小半，换到下沿又胀大一圈，
  // 池子里的鱼看着忽大忽小。收到 1.75 倍，远近还看得懂，但不会让人以为换了一条鱼。
  // nearGain 是近端放大增量，farScale 是远端基准。farScale 的影响按 (1-t) 衰减，
  // 到近端 t=1 时完全归零，所以压远端不会带动近处鱼——两个旋钮真正独立。
  // 默认 farScale=.70、nearGain=.52 时和老公式 .70+.52t 完全一致，其它场景不受影响。
  // 仙池近端拖到画布外后底边 t≈1，贴镜头的鱼顶到上限显得过大，因此 nearGain 收窄到 .22；
  // 若还想让远处鱼更小，单独压 farScale 即可，不必再动 nearGain。
  function creatureView(t, nearGain = .52, farScale = .70, persp) {
    t = clamp(t, 0, 1);
    return { k: .70 + nearGain * t + (farScale - .70) * (1 - t), squash: .78 + .22 * t,
      // far = 远水程度（0 近、1 远），仅透视场景给出。乌龟据此收紧/减淡阴影，
      // 和锦鲤的 farPull / farShade 是同一套读法；无透视场景为 undefined，不受影响。
      far: persp ? 1 - t : undefined };
  }
  // 透视线：两条从画面近端向远处收拢的斜线，远端交汇在同一个消失点 vanish。
  // 消失点是最远处（t=0），近端两点连线的中点最近（t=1）；画面上一点离消失点越远就越近。
  // 坐标是 0..1 的归一化画面坐标，和标注器导出的一致。
  function defaultPerspective() {
    return { vanish: [.5, 0], near: [[0, 1], [1, 1]] };
  }
  // 透视控制点允许落在画布之外——真实透视的消失点常常在画面外很远。
  // 用 UV 的宽松范围限位，既放得下画面外的点，又不至于让 depthAt 的分母失控。
  const PERSP_BOUND = { min: -2, max: 3 };
  // 画面归一化坐标 (x,y) → 远近 t（0 最远、1 最近）。
  // 兼容旧的三条水平等深线格式 {lines:[{t,y}...]}；老场景没有透视线时按 y 线性。
  function depthAt(map, x, y) {
    if (y === undefined) y = x;                 // 兼容旧的 depthAt(map, u)
    x = clamp(Number(x) || 0, 0, 1);
    y = clamp(Number(y) || 0, 0, 1);
    const p = map && map.perspective;
    if (p && Array.isArray(p.vanish) && p.vanish.length === 2 &&
        Array.isArray(p.near) && p.near.length === 2 &&
        p.near.every(q => Array.isArray(q) && q.length === 2)) {
      const [vx, vy] = p.vanish, [a, b] = p.near;
      const my = (a[1] + b[1]) / 2;
      // 远近主要看纵向（离消失点有多远）；横向只做轻微修正，
      // 否则画面两侧的鱼会比中间大出一截，看着像换了一批鱼。
      const dx = Math.abs(x - vx) * .15, dy = Math.abs(y - vy);
      return clamp(Math.hypot(dx, dy) / (Math.abs(my - vy) || 1), 0, 1);
    }
    const lines = p && p.lines;
    if (!Array.isArray(lines) || lines.length < 2) return y;
    const sorted = lines
      .map(l => ({ t: clamp(Number(l.t) || 0, 0, 1), y: clamp(Number(l.y) || 0, 0, 1) }))
      .sort((a, b) => a.y - b.y);
    if (y <= sorted[0].y) return sorted[0].t;
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1], b = sorted[i];
      if (y <= b.y) {
        const f = b.y > a.y ? (y - a.y) / (b.y - a.y) : .5;
        return clamp(a.t + (b.t - a.t) * f, 0, 1);
      }
    }
    return sorted[sorted.length - 1].t;
  }
  const POND_MAP = {
    width:DESIGN_SPACE.width,height:DESIGN_SPACE.height,
    water:[
      [0,478],[50,478],[100,475],[150,464],[192,445],[218,418],
      [231,389],[234,363],[228,335],[216,305],[224,275],
      [283,321],[329,337],[405,348],[459,331],[509,294],[535,231],[569,205],
      [620,177],[686,181],[741,160],[794,166],[848,189],[898,192],[944,216],
      [988,221],[1022,244],[1021,290],[1046,323],[1094,341],[1159,350],
      [1234,337],[1282,294],[1311,240],[1334,198],[1365,150],[1375,80],[1350,0],
      [2048,0],[2048,655],[1975,661],[1900,662],[1820,695],[1770,721],
      [1705,730],[1644,724],[1615,731],[1590,743],[1568,768],[1550,798],
      [1540,824],[1505,837],[1467,850],[1427,865],[1388,880],[1352,900],
      [1321,924],[1299,950],[1281,980],[1274,1008],[1279,1035],
      [1290,1054],[1270,1080],[1236,1070],
      [1200,1057],[1160,1049],[1120,1053],[1090,1070],[1068,1104],[1058,1152],
      [490,1152],[481,1120],[470,1090],[453,1050],[427,1033],[411,1065],
      [370,1055],[322,1019],[314,982],[279,968],[273,938],[227,921],
      [203,895],[152,887],[115,861],[82,832],[67,804],[33,770],[0,749]
    ].map(mapPoint),
    // The small moss-covered stone near the bottom is above water; pebbles seen
    // through the water elsewhere are part of the pond bed and remain swimmable.
    rocks:[[[955,1024],[965,1007],[985,998],[1004,999],[1026,1008],
      [1043,1026],[1058,1048],[1055,1067],[1037,1082],[1015,1087],
      [993,1079],[974,1066],[958,1046]] .map(mapPoint)]
  };
  // Each seasonal painting has its own shoreline and emergent stones. Trace
  // the water-contact contour (especially the protruding lower-right boulders),
  // not the leafy centre of the bank or the ellipse used for its weather effect.
  // These exact polygons also drive the renderer mask; never add rock ellipses
  // there, or swimming and the visible water surface acquire different banks.
  const seasonalMap = (water, rocks) => ({width:DESIGN_SPACE.width,height:DESIGN_SPACE.height,water:water.map(mapPoint),rocks:rocks.map(p=>p.map(mapPoint))});
  const POND_MAPS = {
    spring:POND_MAP,
    summer:seasonalMap([
      [0,498],[52,501],[104,498],[150,483],[186,460],[210,432],
      [222,402],[220,376],[211,350],[216,336],
      [260,356],[347,371],[417,362],[467,336],[500,287],[509,241],[532,226],
      [583,213],[635,233],[685,224],[723,181],[770,180],[807,168],[850,174],
      [881,197],[934,213],[978,218],[1014,252],[1011,278],[1026,316],[1080,342],
      [1157,350],[1223,340],[1270,310],[1297,246],[1327,195],[1359,163],[1384,103],[1370,0],
      [2048,0],[2048,620],[1991,612],[1943,642],[1890,687],[1830,748],[1790,812],
      [1728,829],[1670,825],[1618,817],[1580,820],[1534,813],[1485,812],
      [1440,822],[1400,838],[1365,860],[1335,884],[1310,912],[1290,943],
      [1277,973],[1270,1005],[1270,1041],[1274,1076],[1288,1110],
      [1234,1128],[1198,1152],
      [1170,1116],[1141,1091],[1110,1079],[1078,1073],[1048,1078],
      [1020,1092],[1000,1118],[985,1152],
      [488,1152],[479,1110],[449,1090],[443,1060],[411,1050],[390,1020],
      [360,1004],[351,978],[330,945],[279,929],[238,899],[210,893],[183,867],
      [148,846],[100,821],[71,790],[38,765],[0,743]
    ],[[[1550,684],[1570,654],[1605,630],[1644,624],[1680,627],
      [1717,640],[1750,662],[1770,692],[1783,728],[1778,760],
      [1758,783],[1728,801],[1695,808],[1658,803],[1623,789],
      [1590,768],[1567,740],[1552,709]]]),
    autumn:seasonalMap([
      [0,421],[52,427],[108,435],[158,432],[202,421],[237,403],
      [259,378],[271,349],[271,323],[256,300],[240,287],
      [274,303],[340,315],[421,316],[470,291],[513,246],[540,197],[601,169],
      [665,166],[715,150],[757,154],[813,162],[844,182],[909,224],[948,223],
      [980,238],[1019,242],[1042,265],[1060,307],[1105,326],[1188,338],
      [1245,319],[1287,284],[1310,235],[1335,183],[1368,147],[1385,90],[1371,0],
      [2048,0],[2048,640],[1980,640],[1935,662],[1885,685],[1845,728],
      [1815,756],[1782,768],[1740,823],[1690,830],[1655,833],[1610,851],
      [1590,886],[1552,914],[1516,921],[1479,919],[1440,910],[1404,911],
      [1368,925],[1335,942],[1302,963],[1270,982],[1237,1003],[1207,1025],
      [1184,1047],[1169,1070],[1146,1077],[1125,1073],[1095,1086],
      [1072,1107],[1052,1152],[493,1152],[478,1110],[453,1075],[421,1054],
      [398,1034],[370,1020],[350,985],[316,962],[280,945],[251,913],[200,906],
      [162,882],[113,858],[80,817],[41,784],[0,765]
    ],[[[1433,726],[1452,701],[1484,681],[1521,671],[1556,675],
      [1590,691],[1620,718],[1640,752],[1650,790],[1644,820],
      [1624,842],[1596,850],[1565,846],[1532,834],[1500,813],
      [1471,788],[1448,761],[1435,742]]]),
    winter:seasonalMap([
      [0,401],[52,409],[103,407],[148,395],[181,377],[207,353],
      [220,328],[220,303],[221,279],
      [268,305],[337,320],[415,326],[470,305],[507,265],[535,211],[574,185],
      [626,168],[680,172],[727,153],[786,160],[830,173],[885,202],[941,221],
      [980,221],[1020,244],[1026,284],[1050,316],[1104,339],[1176,346],
      [1238,329],[1284,292],[1310,237],[1331,195],[1362,148],[1375,84],[1355,0],
      [2048,0],[2048,588],[1990,595],[1944,622],[1908,647],[1890,689],
      [1845,723],[1815,765],[1771,801],[1740,848],[1675,868],[1604,881],
      [1548,872],[1510,874],[1470,868],[1432,856],[1394,846],[1356,841],
      [1322,848],[1290,862],[1265,882],[1245,908],[1230,937],[1225,969],
      [1230,999],[1245,1027],[1260,1051],[1270,1081],
      [1250,1107],[1228,1125],[1209,1090],[1187,1059],[1157,1030],
      [1127,1017],[1095,1023],[1067,1042],[1040,1071],[1018,1105],[1000,1152],
      [488,1152],[478,1111],[450,1075],
      [420,1037],[376,1012],[355,972],[318,954],[291,926],[258,912],[230,877],
      [187,868],[159,847],[127,819],[88,788],[48,769],[0,758]
    ],[[[1422,655],[1440,630],[1470,612],[1505,605],[1542,608],
      [1576,622],[1610,646],[1633,677],[1647,711],[1640,743],
      [1618,766],[1587,781],[1552,786],[1517,780],[1484,765],
      [1457,745],[1435,719],[1420,687]],
      [[1634,720],[1660,701],[1688,702],[1716,715],[1737,736],
       [1751,765],[1758,796],[1751,826],[1733,850],[1708,864],
       [1681,868],[1654,855],[1631,834],[1616,807],[1610,776],[1618,746]]]),
    // Dragon Gate: one connected waterway; white-marked stones are dry; pillars, the right
    // channel and the blue rock occlude koi (drawn smaller and hazier behind them).
    dragon: (() => {
      const map = {
      // 由标注器导出，可直接替换 core.js 中 dragon 的 map 字面量
      waters: [
        [[2321,1070],[2260,977],[2218,950],[2267,901],[2165,878],[2118,859],[2131,840],[2088,822],[2017,809],[1973,792],[1951,764],[2011,643],[2060,614],[2119,611],[2113,567],[2062,548],[2065,519],[2014,505],[1949,510],[1924,419],[1588,335],[1141,367],[1139,384],[1089,393],[1085,406],[1029,413],[1020,434],[1278,526],[1286,557],[1184,578],[1201,603],[1164,626],[1096,742],[1039,743],[954,743],[923,728],[922,713],[897,714],[844,713],[825,702],[836,686],[641,600],[490,501],[456,535],[436,563],[424,606],[421,628],[444,652],[449,708],[496,741],[499,764],[425,773],[410,785],[422,834],[414,855],[358,875],[225,886],[202,905],[116,912],[84,906],[66,925],[0,932],[0,1438],[2139,1440],[2136,1428],[2073,1412],[2052,1383],[1985,1355],[2025,1228]]
      ],
      rocks: [
        [[1718,463],[1605,515],[1602,537],[1586,543],[1578,579],[1498,610],[1407,628],[1354,641],[1325,661],[1307,699],[1316,749],[1301,752],[1265,787],[1254,826],[1312,843],[1291,868],[1310,881],[1346,886],[1400,885],[1413,887],[1414,898],[1405,928],[1384,936],[1354,949],[1332,970],[1331,988],[1370,1007],[1417,1015],[1403,1039],[1426,1059],[1479,1074],[1467,1101],[1492,1120],[1545,1125],[1587,1118],[1595,1136],[1634,1155],[1692,1156],[1688,1174],[1706,1192],[1805,1230],[1842,1259],[1933,1140],[2019,1109],[1981,990],[1979,972],[1936,957],[1915,944],[1876,941],[1870,923],[1819,905],[1746,882],[1691,856],[1633,807],[1656,795],[1654,777],[1684,775],[1709,763],[1705,750],[1729,746],[1782,740],[1857,720],[1899,632],[1925,611],[1923,594],[1904,576],[1875,575],[1868,544],[1849,513],[1779,488],[1844,465],[1787,444]],
        [[1428,539],[1363,511],[1321,495],[1333,471],[1360,453],[1394,447],[1404,438],[1426,436],[1494,428],[1564,425],[1582,410],[1607,412],[1625,423],[1583,424],[1598,437],[1605,459],[1557,465],[1555,474],[1522,479],[1523,498],[1497,497],[1486,506],[1462,534],[1442,542]]
      ],
      nav: {
        points: [
        [0.18945,0.68056],
        [0.21719,0.44236],
        [0.33750,0.57639],
        [0.45234,0.53333],
        [0.52383,0.41111],
        [0.50742,0.34236],
        [0.47383,0.30417],
        [0.56250,0.27361],
        [0.65938,0.28333],
        [0.70586,0.29792],
        [0.76445,0.37639],
        [0.79023,0.41597],
        [0.75820,0.45694],
        [0.74453,0.52153],
        [0.68242,0.58264],
        [0.75898,0.62500],
        [0.86523,0.71111],
        [0.77344,0.83333],
        [0.74180,0.93333],
        [0.57070,0.97083],
        [0.42617,0.81389],
        [0.25078,0.96806],
        [0.32109,0.69236],
        [0.04219,0.84792]
        ],
        edges: [
        [0,1],[1,2],[2,3],[3,4],[4,5],[5,6],
        [6,7],[7,8],[8,9],[9,10],[10,11],[11,12],
        [12,13],[13,14],[14,15],[15,16],[16,17],[17,18],
        [18,19],[19,20],[20,21],[21,22],[22,23],[23,0]
        ]
      },
      occluders: [
        [[1438,322],[1501,305],[1490,472],[1429,486],[1435,372]],
        [[1640,332],[1710,334],[1702,523],[1631,568],[1633,449],[1636,391]],
        [[1997,965],[2047,952],[2035,938],[2059,943],[2060,929],[2072,940],[2073,949],[2080,943],[2094,939],[2112,938],[2164,946],[2211,961],[2280,1000],[2332,1058],[2343,1133],[2150,1252],[2062,1232],[2065,1199],[2063,1167],[2051,1129],[2034,1102],[2012,1078],[1980,1058],[1933,1058],[1900,1088],[1880,1149],[1872,1201],[1830,1171],[1875,1050],[1915,1008]],
        [[1579,413],[1592,400],[1614,405],[1622,415],[1625,424]],
        [[1047,444],[1060,443],[1062,448],[1080,448],[1088,452],[1089,457],[1100,453],[1112,454],[1123,458],[1135,461],[1143,478]],
        [[1166,486],[1189,483],[1194,479],[1215,480],[1229,481],[1243,491],[1260,503],[1274,517],[1275,524]],
        [[1767,717],[1782,740],[1801,792],[1798,801],[1802,819],[1809,860],[1818,905],[1653,839],[1611,791]]
      ],
      // 由标注器导出：一片片瀑布水域 poly（UV）+ 指向上游的箭头 dir:[尾UV,头UV]。
      // 鱼顺着箭头游 = 挣扎爬行 + 随机爆发跳跃，掉头 = 加速通过。flow 已是 UV，不参与下面的 cvt。
      flow: [
        { poly: [[0.42695,0.51944],[0.45234,0.43472],[0.46836,0.42153],[0.52109,0.45139],[0.51211,0.47014],[0.51133,0.48611],[0.5125,0.50903],[0.51484,0.52014],[0.50313,0.52986],[0.49688,0.54236],[0.49023,0.56181],[0.48984,0.57431],[0.42461,0.52708]], dir: [[0.43555,0.57778],[0.48555,0.45347]] },
        { poly: [[0.49688,0.36458],[0.53125,0.35208],[0.53906,0.37083],[0.50195,0.3875]], dir: [[0.43555,0.57778],[0.48555,0.45347]] },
        { poly: [[0.56836,0.375],[0.58086,0.35694],[0.62422,0.375],[0.61641,0.40139]], dir: [[0.43555,0.57778],[0.48555,0.45347]] },
        { poly: [[0.70156,0.30625],[0.74102,0.28681],[0.76367,0.35625],[0.72773,0.37431]], dir: [[0.43555,0.57778],[0.48555,0.45347]] },
        { poly: [[0.75469,0.42361],[0.78828,0.44375],[0.76328,0.53611],[0.72188,0.50833]], dir: [[0.43555,0.57778],[0.48555,0.45347]] },
        { poly: [[0.74687,0.80069],[0.79766,0.84167],[0.76484,0.97431],[0.70273,0.93889]], dir: [[0.43555,0.57778],[0.48555,0.45347]] }
      ],
      // 龙门场景透视：消失点在画面上方 12.5% 处偏右（x=.674），近端仍在画面底边。
      perspective: {
        vanish: [0.67383, 0.125],
        near: [[0, 1], [1, 1]]
      }
      };
      const cvt = poly => poly.map(([x,y]) => mapPoint([x*0.8,y*0.8]));
      map.waters=map.waters.map(cvt); map.rocks=map.rocks.map(cvt); map.occluders=map.occluders.map(cvt);
      // The painted scene is one connected sheet of water, but the channels between its pools are
      // painted narrow: with a full-body margin the koi get split into isolated basins and each one
      // swims forever in its own puddle. Slim the swimming margin on this scene only, so the whole
      // waterway is connected at swimming size and every koi can reach every pool.
      map.fishMarginScale = .15;
      return { width: DESIGN_SPACE.width, height: DESIGN_SPACE.height, ...map };
    })(),
    // 仙：来自“仙境鱼池设计”视频的初版标注。坐标为 2560×1440 设计空间，用户可在标注器里继续细调。
    // 主 pond 是整片青绿水面；中央发光小岛、左右岸石与前景石头从水中扣掉，前景石头同时遮挡鱼。
    xian: (() => {
      // 用户用标注器细调后的仙场景标注。waters/rocks/occluders 是 2560×1440 设计空间，nav 已是 UV。
      // 导出文本里的 “dragon” 是旧版标注器的固定注释，数据与仙场景的 17 点导航 / 6 片石头吻合。
      const cvt = poly => poly.map(([x, y]) => mapPoint([x * 0.8, y * 0.8]));
      const map = {
        waters: [
          [[207,884],[239,822],[286,800],[716,732],[787,680],[1044,658],[1192,637],[1330,636],[1472,665],[1560,697],[1620,709],[1820,702],[2070,738],[2271,812],[2359,826],[2532,853],[2560,893],[2509,979],[2411,1092],[2363,1170],[2231,1311],[1738,1393],[1312,1411],[850,1440],[420,1335],[56,1161],[26,1063],[119,1044],[136,954],[52,915]]
        ],
        rocks: [
          [[1197,801],[1331,798],[1423,823],[1437,859],[1408,888],[1217,895],[1122,871],[1103,841],[1129,825]],
          [[5,784],[110,707],[173,693],[225,743],[236,815],[185,862],[89,879],[14,890]],
          [[2253,720],[2355,706],[2458,734],[2560,778],[2560,864],[2491,839],[2378,817],[2307,796]],
          [[0,1138],[88,1189],[186,1310],[404,1364],[621,1387],[797,1406],[870,1440],[0,1440]],
          [[1638,1440],[1780,1398],[2051,1390],[2237,1311],[2368,1232],[2391,1148],[2560,1238],[2560,1440]],
          [[973,1339],[1101,1310],[1254,1325],[1382,1368],[1434,1440],[922,1440]]
        ],
        // 仙池是整片开阔水面，不需要导航点：鱼在水域内自由巡游，
        // 由 fishMargin / confineFish 管住岸边余量即可。
        nav: null,
        occluders: [
          [[0,1139],[243,1166],[262,1191],[288,1220],[222,1120],[238,1092],[279,1156],[286,1103],[320,1134],[331,1084],[319,1158],[311,1178],[375,1143],[398,1171],[434,1136],[445,1164],[422,1199],[447,1195],[488,1221],[518,1242],[545,1274],[575,1319],[606,1340],[648,1356],[673,1363],[708,1368],[770,1371],[811,1385],[858,1387],[890,1431],[0,1440]],
          [[1096,1440],[1286,1362],[1329,1362],[1419,1367],[1458,1401],[1494,1345],[1526,1343],[1569,1349],[1636,1345],[1672,1374],[1748,1440]],
          [[2071,1334],[2130,1263],[2169,1245],[2205,1238],[2227,1237],[2296,1227],[2560,1252],[2560,1436],[2113,1440],[1915,1440]]
        ],
        // 用户调好的透视线：消失点在画面 42% 高处；
        // 近端两点拖到画布外（x≈-0.275 / 1.32，y≈1.10），把透视撑得更开。
        perspective: {
          vanish: [0.49921, 0.42016],
          near: [[-0.275, 1.10713], [1.32211, 1.10102]]
        }
      };
      map.waters = map.waters.map(cvt);
      map.rocks = map.rocks.map(cvt);
      map.occluders = map.occluders.map(cvt);
      // 开阔水面不需要被导航点牵着走，也几乎不留避岸余量：鱼按标注画的水域边界游，
      // 石台边缘也照标注贴着走，不向外多退一圈。6px 只留一点点贴边余量。
      // 龙门仍用自己水道里的 fishMarginScale=.15。
      map.fishMarginPx = 6;
      return { width: DESIGN_SPACE.width, height: DESIGN_SPACE.height, ...map };
    })(),
  };
  // 每张地图都有一份可编辑的等深线；默认线性，和加上这一层之前的表现完全一致。
  for (const map of Object.values(POND_MAPS)) {
    if (!map.perspective) map.perspective = defaultPerspective();
  }
  const SEASONS = {
    spring:{name:'春',title:'春暖花开',image:'assets/pond-runtime.png',thumbnail:'assets/pond-spring-thumb.jpg',weather:'sunny'},
    summer:{name:'夏',title:'绿荫盛夏',image:'assets/pond-summer-runtime.png',thumbnail:'assets/pond-summer-thumb.jpg',weather:'sunny'},
    autumn:{name:'秋',title:'枫染清池',image:'assets/pond-autumn-runtime.png',thumbnail:'assets/pond-autumn-thumb.jpg',weather:'sunny'},
    winter:{name:'冬',title:'白雪映池',image:'assets/pond-winter-runtime.png',thumbnail:'assets/pond-winter-thumb.jpg',weather:'snow'},
    dragon:{name:'龙',title:'鱼跃龙门',image:'assets/pond-dragon-runtime.png',thumbnail:'assets/pond-dragon-thumb.jpg',weather:'sunny'},
    xian:{name:'仙',title:'仙池云雾',image:'assets/pond-xian-runtime.png',thumbnail:'assets/pond-xian-thumb.jpg',weather:'sunny'}
  };
  function polygonSample(points,x,y,out) {
    let inside=false,best=Infinity,qx=0,qy=0,ex=0,ey=0;
    for(let i=0,j=points.length-1;i<points.length;j=i++) {
      const [ax,ay]=points[j],[bx,by]=points[i],dx=bx-ax,dy=by-ay;
      if((ay>y)!==(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax)inside=!inside;
      const t=clamp(((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy||1),0,1);
      const px=ax+t*dx,py=ay+t*dy,d=(x-px)**2+(y-py)**2;
      if(d<best){best=d;qx=px;qy=py;ex=dx;ey=dy;}
    }
    const d=Math.sqrt(best),sign=inside?1:-1;
    if(d>1e-7){out.distance=d*sign;out.nx=(x-qx)/d*sign;out.ny=(y-qy)/d*sign;return out;}
    // At the boundary itself, derive the inward normal using a nearby point.
    const len=Math.hypot(ex,ey)||1,nx=-ey/len,ny=ex/len;
    let side=false;
    const px=x+nx*.1,py=y+ny*.1;
    for(let i=0,j=points.length-1;i<points.length;j=i++) {
      const [ax,ay]=points[j],[bx,by]=points[i];
      if((ay>py)!==(by>py)&&px<(bx-ax)*(py-ay)/(by-ay)+ax)side=!side;
    }
    out.distance=0;out.nx=nx*(side?1:-1);out.ny=ny*(side?1:-1);return out;
  }
  class PondHabitat {
    constructor(width,height,imageToScreen,map=POND_MAP) {
      this.width=width;this.height=height;
      const transform=points=>points.map(([u,v])=>imageToScreen(u*map.width,v*map.height));
      // A pond can be one sheet of water or several pools split by stone; `waters` is the union.
      this.waters=(map.waters||[map.water]).map(transform);
      this.water=this.waters[0]; // back-compat: the primary shoreline
      this.rocks=map.rocks.map(transform);
      // Foreground objects a koi can swim behind: rendered smaller and hazier (see scene.koi).
      this.occluders=(map.occluders||[]).map(transform);
      // 0 是合法值（鱼严格按标注边界游），不能用 || 回退成 1。
      this.fishMarginScale=Number.isFinite(map.fishMarginScale)?map.fishMarginScale:1;
      // 绝对像素余量（可选）：给了就用它，不再按鱼身大小换算。仙池贴着标注边界游。
      this.fishMarginPx=Number.isFinite(map.fishMarginPx)?map.fishMarginPx:null;
      this.nav=map.nav?{points:map.nav.points.map(([u,v])=>imageToScreen(u*map.width,v*map.height)),edges:map.nav.edges}:null;
      // 瀑布是一片共用区域：poly 圈出水域，dir:[尾UV, 头UV] 指向上游。
      // 鱼进入区域后按自己的游向与 dir 的点积判定上行还是下行，不再画两片区域。
      this.flow=(map.flow||[]).map(z=>{
        const points=z.poly.map(([u,v])=>imageToScreen(u*map.width,v*map.height));
        let dir=[0,-1];
        if (Array.isArray(z.dir) && z.dir.length===2) {
          const a=imageToScreen(z.dir[0][0]*map.width,z.dir[0][1]*map.height);
          const b=imageToScreen(z.dir[1][0]*map.width,z.dir[1][1]*map.height);
          const dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy);
          if(len>1e-6)dir=[dx/len,dy/len];
        }
        return {points,dir};
      });
      this.rockSample={};this.containsSample={};this.projectSample={};this.waterSample={};
      // Stones are subtracted from the water, so a koi's *centre* can clear one while a nose or a
      // tail still hangs over the paint. Keep a bbox per stone: the body test runs every frame and
      // most body points are nowhere near a stone, so the cheap reject is what makes it affordable.
      this.rockBoxes=this.rocks.map(poly=>{
        let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
        for(const [px,py] of poly){if(px<x0)x0=px;if(px>x1)x1=px;if(py<y0)y0=py;if(py>y1)y1=py;}
        return [x0,y0,x1,y1];
      });
      this.rockOut={depth:0,nx:0,ny:0};
    }
    // How far a point sits inside a stone (0 when it is clear of every stone), plus the outward
    // normal to push a body back into open water.
    rockDepth(x,y,out=this.rockOut) {      let depth=0,nx=0,ny=0;
      for(let i=0;i<this.rocks.length;i++){
        const b=this.rockBoxes[i];
        if(x<b[0]||x>b[2]||y<b[1]||y>b[3])continue;
        const p=polygonSample(this.rocks[i],x,y,this.rockSample);
        if(p.distance>depth){depth=p.distance;nx=-p.nx;ny=-p.ny;}
      }
      out.depth=depth;out.nx=nx;out.ny=ny;
      return out;
    }
    // Cheap reject before the body test: a koi nowhere near a stone never pays for the polygon walk.
    nearRock(x,y,pad) {
      for(let i=0;i<this.rocks.length;i++){
        const b=this.rockBoxes[i];
        if(x>b[0]-pad&&x<b[2]+pad&&y>b[1]-pad&&y<b[3]+pad)return true;
      }
      return false;
    }
    // How deep a koi sits behind a foreground object (0 = clear water, 1 = fully behind).
    occlusion(x,y) {
      if(!this.occluders||!this.occluders.length)return 0;
      let best=0;
      for(const poly of this.occluders){
        const d=polygonSample(poly,x,y,this.rockSample).distance;
        if(d>0)best=Math.max(best,Math.min(1,d/(22*(this.scale||1))));
      }
      return best;
    }
    sample(x,y,out={}) {
      // Take the most favourable water body: inside any pool counts as water.
      polygonSample(this.waters[0],x,y,out);
      for(let i=1;i<this.waters.length;i++){
        const p=polygonSample(this.waters[i],x,y,this.waterSample);
        if(p.distance>out.distance){out.distance=p.distance;out.nx=p.nx;out.ny=p.ny;}
      }
      for(const rock of this.rocks){const p=polygonSample(rock,x,y,this.rockSample);p.distance=-p.distance;p.nx=-p.nx;p.ny=-p.ny;if(p.distance<out.distance){out.distance=p.distance;out.nx=p.nx;out.ny=p.ny;}}
      if(x<out.distance){out.distance=x;out.nx=1;out.ny=0;}
      if(this.width-x<out.distance){out.distance=this.width-x;out.nx=-1;out.ny=0;}
      if(y<out.distance){out.distance=y;out.nx=0;out.ny=1;}
      if(this.height-y<out.distance){out.distance=this.height-y;out.nx=0;out.ny=-1;}
      return out;
    }
    contains(x,y,margin=0) { return Number.isFinite(x)&&Number.isFinite(y)&&this.sample(x,y,this.containsSample).distance>=margin-1e-6; }
    feedingTarget(x,y,margin) {
      const target=this.project(x,y,margin);
      if(!target)return null;
      const d=Math.hypot(target[0]-x,target[1]-y),steps=Math.max(1,Math.ceil(d/4));
      let clear=true;
      for(let i=1;i<=steps;i++)if(!this.contains(x+(target[0]-x)*i/steps,y+(target[1]-y)*i/steps,4)){clear=false;break;}
      if(clear)return target;
      // In a narrow channel the nearest open water can lie across a stone.
      // Find a straight route through water so pellets can actually drift there.
      let best=null,waypoint=null,room=this.sample(x,y,this.projectSample).distance+1,reach=Math.hypot(this.width,this.height);
      for(let i=0;i<64;i++){
        const a=i*TAU/64,dx=Math.cos(a),dy=Math.sin(a);
        for(let r=4;r<reach;r+=4){
          const px=x+dx*r,py=y+dy*r,p=this.sample(px,py,this.projectSample);
          if(p.distance<4)break;
          if(p.distance>room){room=p.distance;waypoint=[px,py];}
          if(p.distance>=margin){best=[px,py];reach=r;break;}
        }
      }
      return best||waypoint;
    }
    project(x,y,margin=0) {
      const ox=x,oy=y;
      for(let i=0;i<40;i++){
        const p=this.sample(x,y,this.projectSample);if(p.distance>=margin)return [x,y];
        const push=margin-p.distance+.5;x+=p.nx*push;y+=p.ny*push;
      }
      // Concave corners can have competing normals. Choose the nearest safe
      // point in the visible water instead of ever falling back onto dry land.
      let best=null,dist=Infinity;
      const step=Math.max(12,Math.min(this.width,this.height)/24);
      for(let py=margin;py<this.height-margin;py+=step)for(let px=margin;px<this.width-margin;px+=step){
        const d=(px-ox)**2+(py-oy)**2;
        if(d<dist&&this.contains(px,py,margin)){best=[px,py];dist=d;}
      }
      return best;
    }
  }
  // Each koi has a temperament, saved with it: how far it senses food, how quickly it reacts, how hard it
  // bolts when startled, and how much company it keeps. It is what makes one fish always get there first and
  // another hang back in the reeds.
  const TEMPERS = ['greedy', 'timid', 'loner', 'tame'];
  const TEMPER_TRAITS = {
    greedy: { appetite: .95, react: .18, scatter: .85, company: 0 },
    timid: { appetite: .66, react: .95, scatter: 1.45, company: .5 },
    loner: { appetite: .78, react: .55, scatter: 1.1, company: -.7 },
    tame: { appetite: .84, react: .32, scatter: .7, company: .8 }
  };
  // How old a koi is, and which stage of life that puts her in. Fish saved before `born` existed have no age.
  function koiAge(f) {
    if (!f || !Number.isFinite(f.born)) return null;
    const days = Math.max(0, (Date.now() - f.born) / 864e5);
    return { days: Math.ceil(days), stage: days < 7 ? 'young' : days < 90 ? 'adult' : 'old' };
  }
  function createFish(index, random = Math.random) {
    const names = ['锦时','小满','丹朱','听雨','白露','金盏','青禾','望舒','知秋','浮玉','映月','点绛','云游','春水','琥珀','松墨','桃夭','长安','涟漪','拾光','朝露','小暑','如意','团团'];
    const size = Math.min(KOI_SIZE.max, .62 + random() * .4);
    // baseSize is the fish as it was made; the body grows from there with everything it eats.
    return { id: `koi-${Date.now()}-${index}`, name: names[index % names.length], palette: index % PALETTES.length, temper: TEMPERS[index % TEMPERS.length], size, baseSize: size, growthBase: 0, born: Date.now(), seed: Math.floor(random()*100000), eaten: 0, x: .17 + random()*.66, y: .18+random()*.62, angle: random()*TAU, phase: random()*10, speed: .85+random()*.3, target: null };
  }
  // Runtime-only swimming state; never persisted.
  function wake(f, random) {
    if (f.v !== undefined) return;
    f.v = 0; f.turn = 0; f.thrust = 0; f.amp = .25; f.beating = false; f.idle = 0; f.bodySway = 0;
    f.depth = .25 + random() * .55; f.depthGoal = f.depth;
    f.goal = null; f.goalTime = 0; f.navPath = null; f.foodNav = null; f.rest = 0; f.flee = 0; f.fleeAngle = 0;
    f.foodT = 0; f.yieldHold = 0; f.yieldSide = 1;
    // 瀑布上行：每条鱼自己的随机节奏（爆发间隔、持续时长、摆尾频率）。
    // 只在 wake() 里按随机数取一次，之后每次进区域沿用，避免每条鱼动作整齐一致。
    f.wfIn = false; f.wfBurst = 0; f.wfNext = 0; f.wfRate = 1; f.wfDwell = 0;
    // 挣扎强度用渐入渐出包络，频率与幅度跟着 effort 平滑涨落，不做开关式抽动。
    f.wfEffort = 0; f.wfPeak = 1;
    f.cruise = (.3 + random() * .22) * clamp(Number(f.speed) || 1, .5, 1.5);
    // Old koi keep to a gentler pace.
    const age = koiAge(f);
    if (age && age.stage === 'old') f.cruise *= .92;
    // The temperament tilts the usual range rather than replacing it: the pond keeps the same mix of slow and
    // eager fish it always had, and a koi just leans one way or the other.
    const traits = TEMPER_TRAITS[f.temper] || TEMPER_TRAITS.tame;
    f.react = clamp(.15 + random() * .9 + (traits.react - .5) * .35, .08, 1.25);
    f.appetite = clamp(.55 + random() * .45 + (traits.appetite - .8) * .3, .45, 1.05);
    f.scatter = traits.scatter; f.company = traits.company;
    // The three rules of a school — keep clear of the next body, swim the way the others swim, stay
    // with the group — apply to every koi. How hard a fish acts on the last two is temperament: a tame
    // one schools tightly, a loner barely joins, a greedy one only cares about the next pellet.
    f.align = clamp(.5 + traits.company * .55, .15, .95);
    f.cohere = clamp(.34 + traits.company * .6, 0, .92);
    f.spine = null; f.spineSeg = 0;
  }
  // Head-led chain: the front of the body is rigid, the rest follows the path the head swam.
  function updateSpine(f, s, w, h) {
    const rigid = BODY.rigid;
    const n = BODY.segments, seg = BODY.length / n * s, x = f.x * w, y = f.y * h, c = Math.cos(f.angle), si = Math.sin(f.angle);
    const nx = x + c * BODY.nose * s, ny = y + si * BODY.nose * s;
    let p = f.spine;
    // A quick turn moves the nose even when the centre barely travels. Only an actual
    // centre relocation (resize/teleport), not that nose sweep, should erase the curved trail.
    const relocated = Number.isFinite(f.spineX) && Math.hypot(x - f.spineX, y - f.spineY) > BODY.length * s * .75;
    if (!p || Math.abs(f.spineSeg - seg) > seg * .3 || relocated) {
      p = f.spine = new Float32Array((n + 1) * 2);
      for (let i = 0; i <= n; i++) { p[i*2] = nx - c * seg * i; p[i*2+1] = ny - si * seg * i; }
    }
    f.spineSeg = seg; f.spineX = x; f.spineY = y;
    for (let i = 0; i <= rigid; i++) { p[i*2] = nx - c * seg * i; p[i*2+1] = ny - si * seg * i; }
    let prev = f.angle;
    for (let i = rigid + 1; i <= n; i++) {
      const px = p[(i-1)*2], py = p[(i-1)*2+1], lim = .1 + .16 * i / n;
      const a = prev + clamp(wrap(Math.atan2(py - p[i*2+1], px - p[i*2]) - prev), -lim, lim);
      p[i*2] = px - Math.cos(a) * seg; p[i*2+1] = py - Math.sin(a) * seg; prev = a;
    }
  }
  // Spine points with the travelling tail-beat wave; out holds x, y, normalX, normalY per point.
  function fishPose(f, s, out = new Float32Array((BODY.segments + 1) * 4)) {
    const n = BODY.segments, p = f.spine, amp = (f.amp || 0) * 6.4 * s;
    // The spine already follows the path the head swam (see updateSpine), so a turn bends the body on its
    // own; only the travelling tail-beat is added here.
    for (let i = 0; i <= n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n, i + 1);
      let tx = p[a*2] - p[b*2], ty = p[a*2+1] - p[b*2+1]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
      // The wave runs down the whole body, not just the tail. A koi propels herself with an S-shape
      // that starts behind the gills; an envelope that stayed at zero until 20% of the length made
      // the front half dead straight and the fish looked like a rigid torpedo between strokes.
      const u = i / n, tail = Math.pow(Math.max(0, (u - .02) / .98), 1.35), sway = f.bodySway || 0;
      // 平时仍是头轻尾重的行波；上游把中段也卷进来，但头尾过渡做成缓坡：
      // 头只给到 .4 左右、中腹最饱满、尾部仍最强，整条鱼像柔软的 S，而不是被同一拍子硬拽。
      const env = .12 + .88 * tail + sway * (.16 + .36 * Math.sin(Math.PI * u)) * (1 - tail * .2);
      const lat = amp * env * Math.sin(f.phase - u * (5.4 + sway * 1));
      out[i*4] = p[i*2] - ty * lat; out[i*4+1] = p[i*2+1] + tx * lat;
    }
    for (let i = 0; i <= n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n, i + 1);
      let tx = out[a*4] - out[b*4], ty = out[a*4+1] - out[b*4+1]; const l = Math.hypot(tx, ty) || 1;
      out[i*4+2] = -ty / l; out[i*4+3] = tx / l;
    }
    return out;
  }
  // --- Body capsules ---------------------------------------------------------------------------
  // A koi is long and thin, so a circular footprint is the wrong shape for collisions: two fish
  // crossing at a right angle were still 62px apart by centre, well inside the old radius, yet one
  // nose was buried 20px into the other's flank. Each fish is therefore a capsule — a segment along
  // her heading, from gill to tail root, thickened by half a body — and the collision test is the
  // distance between two capsules. They may then pass flank to flank while the nose-to-tail gap
  // still holds, which is what a shoal actually does.
  const CAPSULE_A = {}, CAPSULE_B = {}, CAPSULE_HIT = { pen: 0, d: 0, nx: 0, ny: 0 };
  function capsule(a, w, h, sc, out) {
    const s = a.size * sc, c = Math.cos(a.angle), si = Math.sin(a.angle), half = BODY.length * .5 * s;
    // The body is not centred on the fish's position: nose 34 forward, tail 58 back.
    const back = (BODY.nose + BODY.tail) * .5 * s;
    out.mx = a.x * w + c * back; out.my = a.y * h + si * back;
    out.ux = c * half; out.uy = si * half;
    out.r = BODY.half * s;
    return out;
  }
  // Closest distance between two capsules, with the unit vector that pushes A off B.
  function capsuleHit(a, b, w, h, sc, out = CAPSULE_HIT) {
    const A = capsule(a, w, h, sc, CAPSULE_A), B = capsule(b, w, h, sc, CAPSULE_B);
    const ax = A.mx - A.ux, ay = A.my - A.uy, ux = A.ux * 2, uy = A.uy * 2;
    const bx = B.mx - B.ux, by = B.my - B.uy, vx = B.ux * 2, vy = B.uy * 2;
    // Closest points by alternating projection: project onto one segment, then the other, three
    // times. The closed-form segment-segment solution degenerates for parallel bodies — exactly the
    // case of two koi swimming abreast — and a wrong answer there either fused them or shoved them
    // apart. This converges in a couple of passes for every orientation, parallel included.
    let s = .5, t = .5;
    for (let k = 0; k < 3; k++) {
      let qx = bx + vx * t, qy = by + vy * t;
      s = ((qx - ax) * ux + (qy - ay) * uy) / (ux * ux + uy * uy || 1);
      s = s < 0 ? 0 : s > 1 ? 1 : s;
      const px = ax + ux * s, py = ay + uy * s;
      t = ((px - bx) * vx + (py - by) * vy) / (vx * vx + vy * vy || 1);
      t = t < 0 ? 0 : t > 1 ? 1 : t;
    }
    const px = ax + ux * s, py = ay + uy * s, qx = bx + vx * t, qy = by + vy * t;
    let dx = px - qx, dy = py - qy, d = Math.hypot(dx, dy);
    const r = A.r + B.r;
    if (d > 1e-4) { out.nx = dx / d; out.ny = dy / d; }
    else {
      // The two segments are touching: pick the push direction from the line between the fish, but
      // keep `d` — overwriting it here with the centre distance made `pen` hugely negative for any
      // pair that was genuinely in contact, which silently switched the collision off.
      const cx = (a.x - b.x) * w, cy = (a.y - b.y) * h, cd = Math.hypot(cx, cy);
      if (cd > 1e-4) { out.nx = cx / cd; out.ny = cy / cd; } else { out.nx = 1; out.ny = 0; }
    }
    out.d = d; out.r = r; out.pen = r - d;
    return out;
  }
  class PondSimulation {
    constructor(fish,width,height,random=Math.random) { this.fish=fish; this.width=width; this.height=height; this.random=random; this.food=[]; this.totalEaten=0; this.scale=1; this.time=0; this.obstacles=[]; this.events=[]; this.habitat=null;
      // Who swims beside whom: a running tally of nearby pairs, used by the collection's profiles.
      this.bonds=new Map(); this.tick=0;
      this.foodDistances=new WeakMap();this.foodSample={};this.poseScratch=new Float32Array((BODY.segments+1)*4);
      // Reused edge samples for steering, so a swimming koi does not allocate two objects a frame.
      this.edgeSample={};this.edgeSampleB={};this.narrowSample={}; }
    isWater(x,y,margin=0) { return this.habitat?this.habitat.contains(x,y,margin):x>=margin&&x<=this.width-margin&&y>=margin&&y<=this.height-margin; }
    // Lily-pad clusters are obstacles the koi steer around, not water. A collision push must respect
    // them too, or a shove from a crowded neighbour lands her inside the leaves.
    insideObstacle(x,y) {
      for(const ob of this.obstacles){const dx=x-ob.x,dy=y-ob.y;if(dx*dx+dy*dy<ob.r*ob.r)return true;}
      return false;
    }
    foodIsWater(p,margin) {
      const habitat=this.habitat;
      if(!habitat)return this.isWater(p.x,p.y,margin);
      if(!Number.isFinite(p.x)||!Number.isFinite(p.y))return false;
      let cached=this.foodDistances.get(p);
      if(!cached){cached={};this.foodDistances.set(p,cached);}
      // 食物在所有鱼的子步中保持不动；只复用当前坐标下的精确多边形距离。
      if(cached.x!==p.x||cached.y!==p.y||cached.habitat!==habitat||cached.width!==this.width||cached.height!==this.height||cached.habitatWidth!==habitat.width||cached.habitatHeight!==habitat.height){
        cached.distance=habitat.sample(p.x,p.y,this.foodSample).distance;
        cached.x=p.x;cached.y=p.y;cached.habitat=habitat;cached.width=this.width;cached.height=this.height;cached.habitatWidth=habitat.width;cached.habitatHeight=habitat.height;
      }
      return cached.distance>=margin-1e-6;
    }
    fishMargin(f) {
      if(Number.isFinite(this.habitat?.fishMarginPx))return this.habitat.fishMarginPx;
      return ((Math.abs(BODY.tail)+BODY.half+7)*f.size*this.scale+5)*(Number.isFinite(this.habitat?.fishMarginScale)?this.habitat.fishMarginScale:1);
    }
    feedingMargin() {
      // Leave room for at least one koi to line up its mouth and turn around a pellet.
      let margin=Infinity;
      for(const f of this.fish){const s=f.size*this.scale; margin=Math.min(margin,this.fishMargin(f)+BODY.nose*s*.4+8);}
      return Number.isFinite(margin)?Math.max(4,margin):4;
    }
    confineFish(f, dt = 0) {
      if(!this.habitat)return;
      const L=BODY.length*f.size*this.scale;
      // A pellet right by the shore is worth leaning over the water line for; without that, a koi could
      // never quite reach food dropped near the bank — she pressed in, got pushed back, pressed in again,
      // and looked stuck. Away from food she keeps her usual clearance.
      const margin=this.fishMargin(f);
      if(this.isWater(f.x*this.width,f.y*this.height,margin)){ f.confineHold=0; return; }
      const p=this.habitat.project(f.x*this.width,f.y*this.height,margin);
      if(p){
        let nx=p[0]/this.width,ny=p[1]/this.height;
        let dx=(nx-f.x)*this.width,dy=(ny-f.y)*this.height;
        const dist=Math.hypot(dx,dy);
        // 一次挪到 margin 上，在开阔水面是七八像素、在水道里能到二三十——一帧之内换位置就是"被推飞"。
        // 分成几帧走完，每帧不超过她自己两帧的游距，看上去只是顺着岸边滑出去。
        if(dt>0&&dist>0){
          const cap=Math.max(2.5,f.v*dt*2);
          if(dist>cap){
            const k=cap/dist;
            nx=f.x+dx*k/this.width; ny=f.y+dy*k/this.height;
            dx*=k;dy*=k;
          }
        }
        // 记账只做第一次：每帧都清 goal 的话，她永远攒不起一条路线，就真的停在岸边不动了
        //（上一版"鱼被卡住"就是这么来的）。连续几帧还在纠正时只挪位置，不再动目标。
        const again=(f.confineHold|0)>0;
        f.confineHold=8;
        // 位移小的时候把脊柱一起平移，形状和尾摆都连续；只有真的换了地方
        //（出生点、改尺寸、传送）才重建脊柱，否则每帧重建会把尾巴打断。
        if(f.spine&&Math.hypot(dx,dy)<BODY.length*f.size*this.scale*.5){
          for(let i=0;i<f.spine.length;i+=2){f.spine[i]+=dx;f.spine[i+1]+=dy;}
        }else f.spine=null;
        f.x=nx;f.y=ny;
        if(again)return;
        f.goal=null;f.navPath=null;f.foodNav=null;
        // A small way on rather than a dead stop: with the speed at zero the tailbeat rate collapsed to the
        // idle floor, and a koi pinned against the bank looked frozen instead of easing along it.
        f.v=Math.min(f.v,L*.2);
        const busy=this.food.some(q=>!q.eaten&&Math.hypot(q.x-f.x*this.width,q.y-f.y*this.height)<L*1.6);
        if(busy){
          // Give up on a pellet the water line forbids, instead of pressing at it forever.
          f.foodCooldown=.6;
        }else{
          // Nothing to eat here, so it is just a rock or a bank in the way: turn her back into open water,
          // otherwise she keeps nosing the same edge frame after frame — the spot that looked stuck.
          const s=this.habitat.sample(f.x*this.width,f.y*this.height,this.edgeSample);
          if(s&&Number.isFinite(s.nx)){
            f.goal={x:(f.x*this.width+s.nx*L*3)/this.width,y:(f.y*this.height+s.ny*L*3)/this.height};
            f.goalTime=2+this.random()*2;
          }
        }
      }
    }
    // Everything a koi eats goes into its body: it grows slowly toward a larger self and stops at the
    // biggest size the panel's slider allows.
    growFish(f, dt) {
      if (f.baseSize === undefined) f.baseSize = f.size;
      // growthBase is the meal count at which the body was last restored, so resetting a koi's build
      // starts it growing again from that meal rather than instantly regrowing from its whole history.
      const gain = Math.min(.42, Math.log1p(Math.max(0, f.eaten - (f.growthBase || 0))) * .055);
      const want = Math.min(KOI_SIZE.max, f.baseSize * (1 + gain));
      if (want > f.size + .0005) f.size += (want - f.size) * Math.min(1, dt * .45);
    }
    // Thunder is on its way: every fish sinks into deeper water and stays low.
    dive() {
      for (const f of this.fish) {
        wake(f, this.random);
        f.depthGoal = .86 + this.random() * .12;
        f.v = Math.max(f.v, BODY.length * f.size * this.scale * .3);
        f.rest = 0;
      }
    }
    // Lotus leaves the fish can shelter under while it rains (screen coordinates, from the scene).
    setShelters(points) { this.shelters = points && points.length ? points : null; }
    setHabitat(habitat) {
      this.habitat=habitat;
      for(const f of this.fish){wake(f,this.random);this.confineFish(f);f.goal=null;f.navPath=null;f.foodNav=null;f.spine=null;f.bankHold=0;f.bankSide=0;}
      this.food=this.food.filter(p=>this.isWater(p.x,p.y,4));
      for(const p of this.food)p.feedGoal=null;
    }
    feed(x,y,count=9) {
      if(this.food.length >= 180||!this.isWater(x,y,4)) return false;
      const before=this.food.length;
      for(let i=0;i<count && this.food.length<180;i++){
        const a=this.random()*TAU,r=Math.sqrt(this.random())*24;
        let px=clamp(x+Math.cos(a)*r,4,this.width-4),py=clamp(y+Math.sin(a)*r,4,this.height-4);
        if(!this.isWater(px,py,4)){px=x;py=y;}
        this.food.push({x:px,y:py,life:25,age:0,drift:this.random()*6,vx:Math.cos(a)*r*.8,vy:Math.sin(a)*r*.8,eaten:false});
      }
      return this.food.length>before;
    }
    // A tap without food startles nearby fish into a short dash away from it.
    scare(x,y,radius=170,strength=1) {
      for(const f of this.fish){
        wake(f,this.random);
        const dx=f.x*this.width-x,dy=f.y*this.height-y,d=Math.hypot(dx,dy);
        if(d>=radius)continue;
        // A timid fish bolts further and for longer; a tame one barely bothers. A gentle push (a hand
        // dragged through the water) passes strength < 1 instead of a full fright.
        const sc=Math.min(1.5,strength*(f.scatter||1));
        f.flee=(.45+(1-d/radius)*.7)*sc;
        f.fleeAngle=Math.atan2(dy,dx)+(this.random()-.5)*.9;
        f.beating=true;
        f.v=Math.max(f.v,BODY.length*f.size*this.scale*.6*sc);
        f.depthGoal=Math.min(.95,f.depth+.35*sc);
      }
    }
    // 返回鱼所在的瀑布区（含 dir），没有则 null。相比只返回 0/1 的 currentAt，
    // 这里要把上行 / 下行分开——两种方向的行为完全不同。
    waterfallAt(x,y) {
      const zones=this.habitat?.flow;if(!zones||!zones.length)return null;
      for(const zone of zones){
        const pts=zone.points;let inside=false;
        for(let i=0,j=pts.length-1;i<pts.length;j=i++){
          const [ax,ay]=pts[j],[bx,by]=pts[i];
          if((ay>y)!==(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax)inside=!inside;
        }
        if(inside)return zone;
      }
      return null;
    }
    currentAt(x,y) { return this.waterfallAt(x,y)?1:0; }
    nearestNav(x,y) {
      const nav=this.habitat?.nav;if(!nav||!nav.points.length)return -1;
      let best=-1,d=Infinity;
      for(let i=0;i<nav.points.length;i++){const [px,py]=nav.points[i],q=(px-x)**2+(py-y)**2;if(q<d){d=q;best=i;}}
      return best;
    }
    navPath(a,b) {
      const nav=this.habitat?.nav;if(!nav||a<0||b<0||a===b)return null;
      const adj=Array.from({length:nav.points.length},()=>[]);
      for(const [i,j] of nav.edges){if(adj[i]&&adj[j]){adj[i].push(j);adj[j].push(i);}}
      const prev=new Array(nav.points.length).fill(-1),seen=new Uint8Array(nav.points.length),queue=[a];seen[a]=1;
      for(let head=0;head<queue.length;head++){
        const cur=queue[head];if(cur===b)break;
        for(const next of adj[cur])if(!seen[next]){seen[next]=1;prev[next]=cur;queue.push(next);}
      }
      if(!seen[b])return null;
      const path=[];for(let c=b;c!==-1;c=prev[c])path.push(c);return path.reverse();
    }
    // A straight dash at a pellet is only possible while the whole line stays in the water. In a
    // stepped scene a pellet in the lower pond is visible to a koi up in the gate, but the direct
    // route cuts straight over the stone shelf; without this check she just presses into the rock.
    waterLineClear(ax,ay,bx,by,margin) {
      const dx=bx-ax,dy=by-ay,d=Math.hypot(dx,dy),steps=Math.max(2,Math.ceil(d/12));
      for(let i=1;i<=steps;i++)if(!this.isWater(ax+dx*i/steps,ay+dy*i/steps,margin))return false;
      return true;
    }
    // Route a feeding koi through the painted channel to the pellet's basin, then hand her back to
    // the direct bite once open water is between them.
    foodRoute(f,food) {
      const nav=this.habitat?.nav;
      if(!nav||nav.points.length<3)return null;
      const x=f.x*this.width,y=f.y*this.height;
      const start=this.nearestNav(x,y),goal=this.nearestNav(food.x,food.y);
      if(start<0||goal<0||start===goal)return null;
      const path=this.navPath(start,goal);
      if(!path||path.length<2)return null;
      const reach=Math.max(28,BODY.length*f.size*this.scale);
      while(path.length>1&&Math.hypot(nav.points[path[0]][0]-x,nav.points[path[0]][1]-y)<reach)path.shift();
      return path.length>1?{food,path,index:0}:null;
    }
    pickGoal(f) {
      const r=this.random,w=this.width,h=this.height,m=.15,span=Math.min(w,h);let best=null,score=-Infinity;
      // Dramatic scenes can supply a signed route through narrow channels: following it
      // reaches every cascade instead of picking a random point that lies behind an island.
      const nav=this.habitat?.nav;
      if(nav&&nav.points.length>2){
        const sx=f.x*w,sy=f.y*h,L=BODY.length*f.size*this.scale,start=this.nearestNav(sx,sy);
        let choices=[];
        for(let i=0;i<nav.points.length;i++){
          if(i===start)continue;
          const path=this.navPath(start,i);
          if(path&&(path.length>=3||r()<.22))choices.push([i,path]);
        }
        if(!choices.length)for(let i=0;i<nav.points.length;i++){if(i===start)continue;const path=this.navPath(start,i);if(path)choices.push([i,path]);}
        if(choices.length){
          // Bias exploration toward the upper passages: a purely uniform pick almost
          // never sends a koi up the cascades on a large pond.
          const weights=choices.map(([i])=>1+(nav.points[i][1]<h*.55?1.8:0));
          let roll=r()*weights.reduce((a,b)=>a+b,0),pick=choices.length-1;
          for(let i=0;i<choices.length;i++){roll-=weights[i];if(roll<=0){pick=i;break;}}
          const [target,path]=choices[pick];
          f.goal={x:nav.points[target][0]/w,y:nav.points[target][1]/h};
          f.goalTime=11+r()*15;
          f.navPath=path.slice();
          if(f.navPath[0]===start&&Math.hypot(nav.points[start][0]-sx,nav.points[start][1]-sy)<L*1.6)f.navPath.shift();
          return;
        }
      }
      // In the rain the fish gather under the lotus leaves instead of wandering off somewhere random.
      if(this.shelters&&r()<.55){const s=this.shelters[Math.floor(r()*this.shelters.length)];if(this.isWater(s.x,s.y,this.habitat?this.fishMargin(f):0)){f.goal={x:s.x/w,y:s.y/h};f.goalTime=6+r()*8;return;}}
      for(let i=0;i<(this.habitat?16:8);i++){const gx=m+r()*(1-2*m),gy=m+r()*(1-2*m),dx=(gx-f.x)*w,dy=(gy-f.y)*h,d=Math.hypot(dx,dy);if(!this.isWater(gx*w,gy*h,this.habitat?this.fishMargin(f):0)||this.obstacles.some(o=>Math.hypot(gx*w-o.x,gy*h-o.y)<o.r+40))continue;const sc=-Math.abs(wrap(Math.atan2(dy,dx)-f.angle))*1.2+Math.min(d,span*.6)/span*2+r()*.6;if(sc>score){score=sc;best={x:gx,y:gy};}}
      f.goal=best||{x:f.x,y:f.y};f.goalTime=7+r()*12;
    }
    step(dt,speedFactor=1) {
      dt=clamp(dt,0,.05);this.time+=dt;const w=this.width,h=this.height;
      const feedingMargin=this.feedingMargin();
      for(const p of this.food){
        p.life-=dt;p.age+=dt;const k=Math.exp(-dt*1.8);p.vx*=k;p.vy*=k;
        let vx=p.vx+Math.sin(this.time*.35+p.drift)*1.2,vy=p.vy+Math.cos(this.time*.29+p.drift*1.3)*1.2;
        // Pellets near a rock float gently toward a place where a koi can get
        // its mouth to them while its entire body remains in the water.
        if(this.habitat&&!this.isWater(p.x,p.y,feedingMargin)){
          if(p.feedGoal&&Math.hypot(p.feedGoal[0]-p.x,p.feedGoal[1]-p.y)<3)p.feedGoal=null;
          const target=p.feedGoal||(p.feedGoal=this.habitat.feedingTarget(p.x,p.y,feedingMargin));
          if(target){const dx=target[0]-p.x,dy=target[1]-p.y,d=Math.hypot(dx,dy)||1,speed=Math.min(45*this.scale,d*3);vx+=dx/d*speed;vy+=dy/d*speed;}
        }else p.feedGoal=null;
        const px=clamp(p.x+vx*dt,4,w-4),py=clamp(p.y+vy*dt,4,h-4);
        if(this.isWater(px,py,4)){p.x=px;p.y=py;}else{
          // Slide along a curved bank rather than freezing on its first corner.
          const safe=this.habitat?.project(px,py,4.5);
          if(safe&&Math.hypot(safe[0]-p.x,safe[1]-p.y)<=Math.max(2,Math.hypot(vx,vy)*dt*2)){p.x=safe[0];p.y=safe[1];}
          p.vx=p.vy=0;p.feedGoal=null;
        }
      }
      this.food=this.food.filter(p=>p.life>0&&!p.eaten&&this.isWater(p.x,p.y,4));
      const sdt=dt*clamp(speedFactor,.1,3);
      const neighbours=this.fish;
      for(const f of neighbours){wake(f,this.random);this.growFish(f,dt);this.confineFish(f,dt);}
      // Accelerated/low-FPS playback must still trace turns in small steps; food ageing
      // and growth above keep their real-time semantics rather than running once per substep.
      const steps=Math.max(1,Math.ceil(sdt/(1/30)));
      for(let i=0;i<steps;i++)for(const f of neighbours)this.swim(f,sdt/steps,neighbours);
      if(this.food.some(p=>p.eaten))this.food=this.food.filter(p=>!p.eaten);
      // Twice a second is plenty to learn who keeps company with whom.
      if(++this.tick%30===0)this.trackBonds();
    }
    // Counts pairs that are swimming close together at a similar depth; cheap enough at 24 fish.
    trackBonds() {
      const fish=this.fish,w=this.width,h=this.height,ids=new Set(fish.map(f=>f.id));
      for(const key of this.bonds.keys()){
        const cut=key.indexOf('|');
        if(!ids.has(key.slice(0,cut))||!ids.has(key.slice(cut+1)))this.bonds.delete(key);
      }
      for(let i=0;i<fish.length;i++){
        const a=fish[i];
        for(let j=i+1;j<fish.length;j++){
          const b=fish[j];
          if(!a.id||!b.id)continue;
          if(Math.abs((a.depth||.5)-(b.depth||.5))>.3)continue;
          const dx=(a.x-b.x)*w,dy=(a.y-b.y)*h;
          if(dx*dx+dy*dy>8100)continue; // within 90px
          const key=a.id<b.id?a.id+'|'+b.id:b.id+'|'+a.id;
          this.bonds.set(key,(this.bonds.get(key)||0)+1);
        }
      }
    }
    // The koi this one has spent the most time beside, if any pair stands out.
    bestFriend(f) {
      if(!f||!f.id)return null;
      let best=null,top=0;
      for(const [key,n] of this.bonds){
        if(n<=top)continue;
        const cut=key.indexOf('|'),a=key.slice(0,cut),b=key.slice(cut+1);
        if(a===f.id){best=b;top=n;}
        else if(b===f.id){best=a;top=n;}
      }
      if(!best||top<6)return null;
      return this.fish.find(o=>o.id===best)||null;
    }
    swim(f,dt,neighbours=this.fish) {
      const w=this.width,h=this.height,s=f.size*this.scale,L=BODY.length*s,random=this.random;
      // 瀑布是一片共用区域：鱼顺着上游箭头游 = 挣扎爬行 + 随机爆发跳跃，
      // 掉头顺流而下 = 直接加速。用鱼当前朝向与区域箭头的点积判定，掉头即切换。
      const fall=this.habitat?this.waterfallAt(f.x*w,f.y*h):null;
      const flow=fall?1:0;
      const upFall=!!(fall && (Math.cos(f.angle)*fall.dir[0]+Math.sin(f.angle)*fall.dir[1])>0);
      // A channel barely wider than the fish is a throughway, not a resting spot. Stopping there
      // blocks the following koi and reads as being stuck on the stone, so the cruise logic keeps
      // her moving until there is open water around her again.
      let narrow=false;
      if(this.habitat){
        const clearance=this.habitat.sample(f.x*w,f.y*h,this.narrowSample).distance;
        narrow=clearance<this.fishMargin(f)+L*.45;
      }
      // Above the falls the pools are shallow and open: depth is not a free third dimension for
      // passing through another koi, so ignore it and keep a real body-to-body gap there.
      const upperWater=!!(this.habitat?.nav&&f.y<.45);
      let x=f.x*w,y=f.y*h;const fromX=x,fromY=y;const cos=Math.cos(f.angle),sin=Math.sin(f.angle),mx=x+cos*BODY.nose*s,my=y+sin*BODY.nose*s;
      // Food interest fades instead of switching off. A whole shoal parked on one pile of pellets
      // all lost its target on the same frame when the last one was taken, and every koi stepped
      // back to full cruise and full separation together — the crowd burst apart. The fade has a
      // per-fish time constant, so they peel off one after another the way real fish do.
      f.foodClose=false;
      // The push factor is carried over from last frame, never snapped: whatever the crowd was
      // already allowed to interpenetrate stays that way and is eased back to a full push over each
      // fish's own fade, so a piled-up shoal loosens off instead of popping apart on one frame.
      // Per fish, so they peel off one after another the way real koi do instead of all together.
      const fadeOut=.5+((f.seed||0)%97)/97*.55;
      let food=null,fd=Infinity;const reach=Math.max(w,h)*f.appetite;
      // A pellet lying closer to the bank than her mouth can reach is not food yet: it is still drifting
      // out to open water. Lunging at it only pinned her against the shore frame after frame.
      const mouthRoom=this.fishMargin(f)-BODY.nose*s-Math.max(6,7*s);
      for(const p of this.food){if(p.eaten||(this.habitat&&!this.foodIsWater(p,mouthRoom)))continue;const d=Math.hypot(p.x-mx,p.y-my);if(d<fd&&d<reach&&p.age>f.react+d/650){fd=d;food=p;}}
      // Anything unreachable by the bank is dropped for a moment after she bumps into it.
      f.foodCooldown=Math.max(0,(f.foodCooldown||0)-dt);
      if(f.foodCooldown>0)food=null;
      let gx,gy,want,turnGain=2,maxTurn=1.3,sepW=2.4,boundW=3;
      f.flee=Math.max(0,f.flee-dt);
      if(f.patrol>0&&f.patrol-dt<=0){f.patrolLeg=null;f.patrolCooldown=4+random()*4;}
      f.patrol=Math.max(0,(f.patrol||0)-dt);
      f.patrolCooldown=Math.max(0,(f.patrolCooldown||0)-dt);
      // Dragon Gate: the whole waterway is connected, so a patrolling koi simply follows the painted
      // channel from wherever she is up to the head of the run, then back down to the lower pool, and
      // repeats. Nothing pins her to one basin — she can leave, meet the others and roam the full pond
      // as soon as her patrol spell ends.
      // Food wins over a patrol spell: a koi in the upper pool must be able to break off and follow
      // the channel down to a pellet instead of continuing her patrol past it.
      const up=f.patrol>0&&!food&&this.habitat?.nav;
      if(up){f.rest=0;f.idle*=Math.max(0,1-dt*3);}
      if(up){
        const pts=this.habitat.nav.points,hi=pts.length-1,lo=0;
        if(f.patrolLeg==null||f.patrolLeg<lo||f.patrolLeg>hi)f.patrolLeg=clamp(this.nearestNav(x,y),lo,hi),f.patrolDir=f.patrolLeg>=hi?-1:1;
        let next=f.patrolLeg+f.patrolDir;
        if(next>hi){f.patrolDir=-1;next=f.patrolLeg-1;}
        else if(next<lo){f.patrolDir=1;next=f.patrolLeg+1;}
        const target=pts[next];
        const dx=target[0]-x,dy=target[1]-y,d=Math.hypot(dx,dy)||1;
        if(d<Math.max(L*1.2,22))f.patrolLeg=next;
        gx=dx/d;gy=dy/d;want=f.cruise*L*1.4;turnGain=4.4;maxTurn=2.4;sepW=2.4;boundW=1.2;
      }
      else if(f.flee>0){gx=Math.cos(f.fleeAngle);gy=Math.sin(f.fleeAngle);want=1.9*L;turnGain=9;maxTurn=7;}
      else if(food){
        const dx=food.x-x,dy=food.y-y,d=Math.hypot(dx,dy)||1,err=Math.abs(wrap(Math.atan2(dy,dx)-f.angle));
        gx=dx/d;gy=dy/d;want=clamp(fd/L*1.3,.25,2.2)*L*Math.max(.12,Math.cos(Math.min(err,Math.PI/2))**2);
        // Food under the body can't be reached by pivoting; swim on to open a gap, then come back around.
        if(d<BODY.nose*s*1.15&&err>.6){gx=cos;gy=sin;want=.7*L;}
        // Enough separation that a crowd around one pellet does not fuse into a blob at the bank.
        // Once the mouth is within a body-half of it, tighten the turn and ease off the bank and
        // shoal pushes: at full cruise a koi just orbits a pellet lying in a corner instead of
        // ever lining her mouth up with it.
        const closing=fd<L*.55;
        f.foodClose=closing;
        turnGain=closing?7:4.5;maxTurn=closing?4.5:3.4;sepW=closing?.6:1.5;boundW=closing?.25:.8;f.depthGoal=.04;
        if(closing)want=Math.min(want,L*.35);
        if(fd<Math.max(7,9*s)){food.eaten=true;f.eaten++;this.totalEaten++;this.dayEaten=(this.dayEaten||0)+1;f.lastMeal=Date.now();this.events.push({type:'eat',x:food.x,y:food.y,fish:f});}
      } else {
        f.goalTime-=dt;
        if(!f.goal||f.goalTime<=0||Math.hypot(f.goal.x*w-x,f.goal.y*h-y)<L*1.3)this.pickGoal(f);
        let aimX=f.goal.x*w,aimY=f.goal.y*h;
        const nav=this.habitat?.nav;
        if(nav&&f.navPath&&f.navPath.length){
          const node=nav.points[f.navPath[0]];
          if(node){
            if(Math.hypot(node[0]-x,node[1]-y)<Math.max(L*1.3,22))f.navPath.shift();
            const next=nav.points[f.navPath[0]];
            if(next){aimX=next[0];aimY=next[1];}
          }
        }
        const a=Math.atan2(aimY-y,aimX-x)+Math.sin(this.time*.21+f.seed)*.45+Math.sin(this.time*.53+f.seed*1.7)*.2;
        gx=Math.cos(a);gy=Math.sin(a);
        f.rest=Math.max(0,f.rest-dt);
        if(narrow){f.rest=0;f.idle*=Math.max(0,1-dt*5);}  // keep the channel clear
        else if(f.rest<=0&&random()<dt*.02)f.rest=2+random()*4;
        // Easing into and out of a rest, instead of the target speed jumping when the timer runs out.
        f.idle+=((f.rest>0?1:0)-f.idle)*Math.min(1,dt*1.4);
        want=f.cruise*L*(1-.88*f.idle);
        if(narrow)want=Math.max(want,f.cruise*L*.72);
        if(random()<dt*.015)f.depthGoal=.15+random()*.75;
      }
      // Food on the far side of a stone is not a straight swim. Follow the painted channel node by
      // node until the pellet is in open water from here, then take the bite directly.
      if(!food)f.foodNav=null;
      else if(f.flee<=0&&!up&&this.habitat?.nav){
        const clearance=Math.max(4,this.fishMargin(f)*.5);
        let route=f.foodNav;
        if(route&&!route.direct&&this.waterLineClear(x,y,food.x,food.y,clearance))route=f.foodNav=null;
        if(!route&&!this.waterLineClear(x,y,food.x,food.y,clearance))route=f.foodNav=this.foodRoute(f,food);
        if(route&&!route.direct){
          const nav=this.habitat.nav,node=nav.points[route.path[route.index]];
          if(node){
            const dx=node[0]-x,dy=node[1]-y,d=Math.hypot(dx,dy)||1;
            gx=dx/d;gy=dy/d;want=f.cruise*L*1.5;
            // Let the route lead: edge repulsion must not turn a bend in the channel into a wall.
            turnGain=5;maxTurn=3.6;sepW=.8;boundW=.45;
            if(d<Math.max(30,L*1.15)){
              if(route.index<route.path.length-1)route.index++;
              else if(this.waterLineClear(x,y,food.x,food.y,Math.max(4,clearance*.5)))f.foodNav={food,direct:true};
            }
          }
        }
      }
      // 瀑布：上行=挣扎爬行 + 随机爆发摆尾；下行=单纯加速。都不许逗留。
      if (fall) {
        // 存档里的老鱼可能是在瀑布字段加入之前保存的：wake() 对已醒的鱼会直接返回，
        // 所以这里补一次惰性初始化，避免 undefined-dt 变成 NaN 卡住整条鱼。
        if (typeof f.wfEffort!=='number' || typeof f.wfDwell!=='number') {
          f.wfIn=false; f.wfBurst=0; f.wfNext=.3+random()*1.2; f.wfRate=1;
          f.wfDwell=0; f.wfEffort=0; f.wfPeak=1; f.bodySway=0;
        }
        f.rest=0; f.idle*=Math.max(0,1-dt*5);
        if (upFall) {
          if (!f.wfIn) {
            f.wfIn=true; f.wfDwell=0; f.wfNext=.15+random()*.5; f.wfBurst=0;
          }
          f.wfDwell+=dt;
          want*=.62; turnGain+=.5;                       // 爬行：慢，但一直往前
          f.depthGoal+=(.15-f.depthGoal)*Math.min(1,dt*2);
          f.wfBurst=Math.max(0,f.wfBurst-dt);
          if (f.wfBurst<=0) {
            f.wfNext-=dt;
            if (f.wfNext<=0) {
              f.wfBurst=.6+random()*1.4;                 // 摆尾时长随机
              f.wfRate=1.2+random()*1.1;                 // 摆尾频率随机（收敛了上限，原来 2.8 太抖）
              f.wfPeak=.55+random()*.45;                 // 这次爆发用多大力，随机
              f.wfDwell=0;
            }
          }
          // 挣扎力度渐入渐出：爆发开始时慢慢鼓起，结束时慢慢落下，不再瞬间开关。
          const effortGoal=f.wfBurst>0?f.wfPeak:0;
          f.wfEffort+=(effortGoal-f.wfEffort)*Math.min(1,dt*(effortGoal>f.wfEffort?2.2:3.4));
        } else {
          f.wfIn=false;
          f.wfEffort+=(0-f.wfEffort)*Math.min(1,dt*4);
          want*=2.6; turnGain+=flow*1.4;                  // 下行不费劲：更快顺流通过
          f.depthGoal+=(.14-f.depthGoal)*Math.min(1,dt*2.4*flow);
        }
      } else if (f.wfIn) {
        // 游出瀑布时也不许把挣扎力度瞬间清零：交给下面的公共衰减平滑落下。
        f.wfIn=false; f.wfBurst=0; f.wfDwell=0;
      }
      // 不在瀑布里时 effort 也平滑衰减；进区域时的渐入由上面的包络负责。
      if (!fall) f.wfEffort=Math.max(0,(f.wfEffort||0)-dt*0.8);
      // The fade itself. With no pellet in reach, interest decays at this fish's own rate instead of
      // stopping dead: the throttle comes back gradually, the shoal pushes come back gradually, and
      // the collision push is carried over and then eased back to full. When the last pellet went all
      // three used to snap in the same frame, and a crowd pressed a body apart burst outward at once.
      f.foodT=(f.foodT||0)+((food?1:0)-(f.foodT||0))*Math.min(1,dt*(food?12:fadeOut));
      if(!food&&f.foodT>.01){
        const t=f.foodT;
        sepW+=(1.1-sepW)*t;
        want*=1-.35*t;
      }
      // Neighbours. Three rules, in the order a fish weights them: keep clear of the bodies around her,
      // swim the way they swim, and stay with the group.
      // Flocking only steers a koi that is simply cruising: chasing a pellet or bolting from a hand has a
      // heading of its own, and the school must not overrule it. A channel narrow enough that she cannot
      // rest in it still schools — a queue of koi following each other is the clearest school there is —
      // so only cohesion is held back there, since that is the rule that would press her into the stone.
      const flock=!food&&f.flee<=0;
      const routed=!!(f.navPath&&f.navPath.length);
      let avoidX=0,avoidY=0,ax=0,ay=0,cx=0,cy=0,mates=0,weight=0,block=0,contact=0,evade=0,giving=false;
      // 保鲜期在邻居循环之前扣，循环里刚认下的那次才不会被当帧扣掉。
      f.queueHold=Math.max(0,(f.queueHold||0)-dt);
      for(const o of neighbours){
        if(o===f)continue;const ox=o.x*w-x,oy=o.y*h-y,d=Math.hypot(ox,oy);if(d<1e-6)continue;
        // Elsewhere a koi may slip under or over another at a different depth; at the same depth
        // — and everywhere in the upper pool — they share the same water.
        // 这条判断必须成对成立：只按自己算的话，一条鱼游过 y=.45 这条线时它换成了"可以用深度让路"，
        // 而对面还停在"不能用"，同一对鱼一边让一边不让，水面上的相遇就被这条隐形分界线改写了。
        const near=(upperWater||o.y<.45)?1:1-Math.min(1,Math.abs(o.depth-f.depth)*1.6);
        // She moves herself and nothing else. There is no push and no radial repulsion here: nothing
        // displaces another body, and nobody squeezes her aside just for swimming beside her. What a
        // neighbour does is make her turn and ease off. Everything below therefore only ever feeds
        // her own heading.
        const rSum=BODY.half*(f.size+o.size)*this.scale;
        if(near>0&&d<L*3.4){
          // Her reading of the water is a prediction, not a touch: where would the two of them come
          // closest if neither turned? A koi that only reacts once a nose is already inside a flank has
          // no gentle way out — the bodies are overlapping by then and the only remedy left is a shove.
          // Reading the closing course lets her see a meeting coming and start the turn while there is
          // still water to turn in, which is what makes this look like fish rather than billiards.
          const rvx=o.v*Math.cos(o.angle)-f.v*cos,rvy=o.v*Math.sin(o.angle)-f.v*sin,rv2=rvx*rvx+rvy*rvy;
          const tc=rv2>1e-3?-(ox*rvx+oy*rvy)/rv2:0;
          const t=clamp(tc,0,1.4),mx=ox+rvx*t,my=oy+rvy*t,miss=Math.hypot(mx,my);
          // The gap she insists on at the pass. It is deliberately no wider than a shoal's own spacing:
          // two koi swimming abreast are not a threat and must not be read as one, or the whole pond
          // spends its time flinching away from itself instead of swimming.
          const need=rSum*2.4+14;
          if(tc>0&&miss<need){
            const u=clamp((need-miss)/need,0,1)*near;
            // Which side will he sweep past on? She turns the other way, so the pair opens the gap from
            // both ends. Nose to nose the predicted miss sits on the centre line and there is no side to
            // read, so she keeps to her own right — two koi meeting head-on then bear away from each
            // other instead of mirroring into a standoff. The side comes from the predicted miss vector,
            // not from where he is now: that stays put through the whole pass, so she commits once
            // instead of flipping sides as he crosses her bow.
            const cr=cos*my-sin*mx,go=Math.abs(cr)>need*.12?-Math.sign(cr):1;
            avoidX-=sin*go*u;avoidY+=cos*go*u;
            block=Math.max(block,u*.6);evade=Math.max(evade,u);
          }
          // Already touching, or near enough that a tail beat would: lean off the body itself. Same
          // graded idea, close in, and this is the part that keeps working when the prediction has
          // nothing to say — two koi already inside each other are past predicting.
          //
          // Three things about this close-in term are not obvious and all three were bugs first:
          //
          // Only the sideways part of the contact normal steers her. The part along her own heading is a
          // body dead ahead, and feeding a straight-back vector into her heading asks for a 180° turn,
          // which the turn limiter answers by whipping her into an arc nothing behind her can follow.
          // That part becomes throttle instead: a follower eases off and lets the koi in front pull away,
          // which opens the gap without either body being moved.
          //
          // When the two bodies are crossing *inside* each other the closest-point solution has no
          // preferred direction at all — it flips between the two ends of the overlap from one frame to
          // the next — so the side is taken from where he actually is, which does not flicker. And it is
          // then remembered for a moment rather than recomputed: nose to tail that reading sits on zero
          // and flips with every tail beat, and a koi leaning on the live value shivers in place instead
          // of moving. Once she has committed to a side she holds it long enough to get somewhere.
          //
          // A channel barely wider than a koi gets a longer reach in the same term: there is no room to
          // swing wide, so the earlier she starts the less of the turn has to happen in a gap that isn't
          // there.
          if(d<L*1.7){
            const hit=capsuleHit(f,o,w,h,this.scale),clear=narrow?rSum*3.2+20:rSum*1.7+10;
            if(hit.d<clear){
              const k=clamp((clear-hit.d)/clear*1.5,0,1.5)*near;
              f.yieldHold=Math.max(0,(f.yieldHold||0)-dt);
              let latc;
              if(hit.d<rSum*.25){
                if(!f.yieldHold){f.yieldSide=oy*cos-ox*sin>0?-1:1;f.yieldHold=.6;}
                latc=f.yieldSide;
              }else latc=hit.ny*cos-hit.nx*sin;
              avoidX-=sin*latc*k;avoidY+=cos*latc*k;
              const radc=hit.nx*cos+hit.ny*sin;
              if(radc<0)block=Math.max(block,-radc*k*.6);
              evade=Math.max(evade,Math.min(1,k*.7));
              contact=Math.max(contact,clamp(hit.pen/rSum,0,1));
              if(hit.pen>rSum*.5){
                // 一条只容得下一条鱼的水道里，两条并排的鱼横向是让不开的：两侧都是岸，上面那记侧向避让
                // 会被岸边原样抵消，而两条都还踩着推力下限同向往前推，位置关系就原样保持下去——一贴十
                // 几秒。能解的只有前后：让其中一条收油，另一条自然领先，几秒后成了首尾相接的一列，
                // 横向那段重叠自己就散了。
                //
                // 谁收油要由两条鱼各自独立算出同一个答案，否则两条都收油就一起停死在原地。所以次序只
                // 认一个与运行时刻无关的固定键：认了守 0.9 秒，中途换手等于换一条鱼重新卡一次。用 seed
                // 而不是 id——id 里带着创建时刻，同一份存档跑两遍次序就可能不一样，这处水道这次让得开、
                // 下次让不开。
                //
                // 只在真正窄的水道里生效。曾经按"连续深贴合超过 0.9 秒"兜底，结果是上潭挤成一团的时
                // 候永远有一条被按住收油，八条鱼十分钟都散不开——散开靠的是每条都往外游，收油正好相反。
                if(narrow&&f.flee<=0&&!food){
                  // 认了就先守 0.6 秒。并排时前后只差几个像素，两条鱼互相顶撞就能把这个读数逐帧翻面，
                  // 翻一次等于换一条重新卡一次，两边都走不出去。
                  let give;
                  if(f.queuePartner===o.id&&f.queueHold>0)give=f.queueGive;
                  else{
                    f.queuePartner=o.id;
                    f.queueGive=f.seed!==o.seed?f.seed<o.seed:f.id<o.id;
                    f.queueHold=.6;give=f.queueGive;
                  }
                  if(give)giving=true;
                }
              }
            }
          }
        }
        // The other two rules look further than body clearance does: head for the heading the koi around
        // her are swimming, and for the spot they average out to. Both are weighted by distance and by
        // what she can see — one right behind her tail is half hidden by her own body, so it counts for
        // much less than one ahead.
        if(flock&&d<L*3.6){
          const k=(1-d/(L*3.6))*(.35+.65*clamp(.5+.5*(ox*cos+oy*sin)/d,0,1));
          ax+=Math.cos(o.angle)*k;ay+=Math.sin(o.angle)*k;
          cx+=ox*k;cy+=oy*k;weight+=k;mates++;
        }
      }
      if(flock&&weight>0){
        // Cohesion is toward the average position of the neighbours, not toward the nearest one — that
        // is the rule. The pull only starts well outside the group: a neighbour cloud is wide, so most
        // koi in a pond this stocked already sit inside it, and pulling from the edge just compresses
        // the school — which is what buries bodies into each other. Past one and a half body lengths
        // she is a straggler and comes back; inside, she is with the group already.
        cx/=weight;cy/=weight;
        const gd=Math.hypot(cx,cy);
        if(gd>L*1.5){const k=clamp((gd-L*1.5)/(L*2),0,1);cx=cx/gd*k;cy=cy/gd*k;}
        else cx=cy=0;
      } else cx=cy=0;
      // 深贴合持续了多久。水里开阔处一两帧就分开了，连续一秒还陷在别人身体里只有一种解释：这里
      // 根本没有横向的空间。攒够这个时间之后就不再等 `narrow` 的读数了——两条鱼并排时读出的
      // 水道宽度可以有出入，只要一条判成不窄，上面那套排队就永远不会启动。
      // 收油一条鱼一帧只收一次。写在邻居循环里的话，挤成一团时同一条鱼会被乘好几遍——三条深贴合
      // 就是 0.2³，等于把"让一让"算成了原地停死，上潭那八条鱼散不开一半是这个原因。
      if(giving)want*=.2;
      // Blocked traffic still keeps way on: a koi that stops dead in a channel jams the ones behind
      // her, so the throttle only trims speed, never halts her.
      if(block>0&&!food&&f.flee<=0)want=Math.max(want*(1-.45*block),Math.min(want,L*.45));
      // Two bodies that are already inside each other hold whatever geometry put them there: neither is
      // being pushed, so if both keep cruising they simply orbit at that offset for as long as the pond
      // runs. Easing off is what breaks it — one of them falls back, the line between them turns, and
      // the lean above can then do its work. It is also what a koi does: it stops pressing.
      if(contact>0&&!food&&f.flee<=0)want=Math.max(want*(1-.4*contact),Math.min(want,L*.4));
      // Look ahead and turn back before the pond edge or a lily-pad cluster.
      const mX=Math.min(w*.1+L*.3,w*.3),mY=Math.min(h*.1+L*.3,h*.3),lx=x+cos*L*1.2,ly=y+sin*L*1.2;let bx=0,by=0;
      if(lx<mX)bx=(mX-lx)/mX;else if(lx>w-mX)bx=(w-mX-lx)/mX;
      if(ly<mY)by=(mY-ly)/mY;else if(ly>h-mY)by=(h-mY-ly)/mY;
      for(const ob of this.obstacles){
        // Two probe points (ahead and here); plain assignments keep the steering loop allocation-free.
        const r1=ob.r+L*.4,dx1=lx-ob.x,dy1=ly-ob.y,d1=Math.hypot(dx1,dy1)||1;
        if(d1<r1){const k=(1-d1/r1)*2.5;bx+=dx1/d1*k;by+=dy1/d1*k;}
        const r2=ob.r+L*.2,dx2=x-ob.x,dy2=y-ob.y,d2=Math.hypot(dx2,dy2)||1;
        if(d2<r2){const k=(1-d2/r2)*2.5;bx+=dx2/d2*k;by+=dy2/d2*k;}
      }
      let bank=null,bankUrgency=0,bankAngle=0;
      if(this.habitat){
        const edge=this.habitat.sample(x,y,this.edgeSample),ahead=this.habitat.sample(x+cos*Math.max(L,f.v*.5),y+sin*Math.max(L,f.v*.5),this.edgeSampleB),margin=this.fishMargin(f);
        const near=clamp((margin+L*.8-edge.distance)/(L*.8),0,1),risk=clamp((margin+L*.4-ahead.distance)/L,0,2);
        const approaching=food&&f.flee<=0,avoid=approaching?.18:1;
        bx+=(edge.nx*near*2+ahead.nx*risk*2)*avoid;by+=(edge.ny*near*2+ahead.ny*risk*2)*avoid;
        boundW=up?Math.min(boundW,1.1):Math.max(boundW,approaching?.8:3);
        // The normal push alone points exactly backwards in a head-on encounter. Pick a
        // consistent tangent, then arc gently inward instead of oscillating on the bank.
        const outward=-(cos*edge.nx+sin*edge.ny),tight=clamp((margin+L*.45-edge.distance)/(L*.45),0,1);
        bankUrgency=tight*clamp((outward+.25)/.65,0,1);
        f.bankHold=Math.max(0,(f.bankHold||0)-dt);
        if(bankUrgency>.08){
          if(!f.bankHold){
            const tangent=cos*(-edge.ny)+sin*edge.nx,goalTangent=gx*(-edge.ny)+gy*edge.nx;
            f.bankSide=Math.abs(tangent)>.15?Math.sign(tangent):Math.abs(goalTangent)>.1?Math.sign(goalTangent):f.turn<0?-1:1;
          }
          f.bankHold=.65;
          const tx=-edge.ny*f.bankSide,ty=edge.nx*f.bankSide;
          bankAngle=Math.atan2(ty+edge.ny*.55,tx+edge.nx*.55);bank=edge;
          turnGain=Math.max(turnGain,7);maxTurn=Math.max(maxTurn,4.5);
          // Keep a swimming pace while turning, rather than letting boundary braking
          // collapse the tailbeat and leave the fish pivoting in place.
          want=Math.max(want*(1-bankUrgency*.25),L*.24);
        }else if(near>.5){turnGain=Math.max(turnGain,6);maxTurn=Math.max(maxTurn,4);want*=approaching?.8:.7;}
      }
      // How hard she bothers to go round someone: a loner keeps a wider berth, a sociable fish tolerates
      // a closer crowd, and the shallow upper pools leave less room to swing wide.
      // How hard she bothers to go round someone: a loner keeps a wider berth, a sociable fish tolerates
      // a closer crowd, and a pellet within reach is worth leaning over.
      const sepMul=f.company<0?1.25:f.company>0?.85:1;
      const avoidK=upperWater?Math.max(sepW,3.2)*Math.max(1,sepMul):sepW*sepMul;
      const al=Math.hypot(ax,ay);if(al>0){ax/=al;ay/=al;}
      // Reynolds' three rules, in the weight a koi acts on each: separation is the one she must obey —
      // she cannot swim through a body — then alignment, then cohesion. The base numbers are large
      // because they are multiplied by how much this fish cares (f.align / f.cohere, from temperament)
      // and by the water: heading and spacing hold best in the shallow upper pools, and a route along
      // the channel, a patrol leg or a pinch point all have to keep winning over the school.
      const alignW=5*(f.align||0)*(upperWater?1.3:1)*(routed?.85:1)*(up?.8:1);
      const cohereW=1.2*(f.cohere||0)*(up?.4:1)*(narrow?.35:1);
      // In a crowd the school picks the direction. A koi with two or three others around her barely acts
      // on the point she was idly swimming toward — that wander is what made twenty-four fish cross the
      // pond on twenty-four separate headings while bumping into each other. Her own goal takes over
      // again the moment she is on her own. Food, a fright and a patrol leg are never weakened this way.
      const goalW=(up||food||f.flee>0)?1:1-clamp((mates-1)/2,0,1);
      // Separation outranks heading. With a body right against hers, matching its heading is the one
      // thing she must not do: the two lock together and swim as a single stuck pair, both pressing
      // into the other for as long as they keep the same line. Proximity therefore mutes the school —
      // and so does a lily pad, where following the group would mean crossing the leaves instead of
      // going round them.
      const crowdW=this.obstacles?.length&&this.insideObstacle(x,y)?0:1-clamp(Math.hypot(avoidX,avoidY),0,1);
      let desired=Math.atan2(gy*goalW+avoidY*avoidK+ay*alignW*crowdW+cy*cohereW*crowdW+by*boundW,
        gx*goalW+avoidX*avoidK+ax*alignW*crowdW+cx*cohereW*crowdW+bx*boundW);
      // A duck out of the way is quicker than an amble to a waypoint, but it stays a swimming turn: only
      // how eagerly she answers grows, never how fast she is allowed to swing, so the pond keeps its wide
      // arcs instead of gaining twenty-four spinning tops.
      // A duck out of the way is quicker than an amble to a waypoint — but only in eagerness, never in
      // the rate she is allowed to swing. Raising the cap here was tried and made every measurement
      // worse: a koi that can snap round overshoots the gap, and near a bank the tangent then carries
      // her into the next turn. The wide arc is also simply what a koi looks like.
      if(evade>0)turnGain=Math.max(turnGain,2+3*evade);
      if(bank)desired=wrap(desired+wrap(bankAngle-desired)*bankUrgency);
      // A koi barely moving cannot change heading quickly without pirouetting. Ease the turn
      // response in with speed so a stall produces a wide arc instead of a flick on the spot.
      const response=f.flee>0?14:3+bankUrgency*4+clamp(f.v/L,0,1)*5+3*evade;
      // After breaking a spin, keep the next turn gentle long enough to leave the corner.
      f.spinCooldown=Math.max(0,(f.spinCooldown||0)-dt);
      if(f.spinCooldown>0)maxTurn=Math.min(maxTurn,.9);
      f.turn+=(clamp(wrap(desired-f.angle)*turnGain,-maxTurn,maxTurn)-f.turn)*(1-Math.exp(-dt*response));
      f.angle=wrap(f.angle+f.turn*dt);
      // Break a turn that has gone full circle while she stayed put. The bank tangent can flip in a
      // concave corner; rather than let her spin there, damp the rate and hand her a fresh goal.
      const swept=Math.abs(wrap(f.angle-(f.lastAngle??f.angle)));
      f.lastAngle=f.angle;
      f.turnSweep=Math.max(0,(f.turnSweep||0)+swept-dt*.8);
      if(f.turnSweep>3+evade&&f.flee<=0&&!food){
        f.turn*=.2;f.turnSweep=0;f.bankHold=0;f.bankSide=0;f.spinCooldown=1.5;
        f.goal=null;f.navPath=null;f.foodNav=null;f.patrolLeg=null;
      }
      // Thrust follows how much speed is still missing, so the tailbeat swells and fades with the effort
      // instead of snapping between "beating" and "gliding".
      const need=clamp((want-f.v)/(want*.55+1e-3),0,1);
      f.thrust+=(need-f.thrust)*Math.min(1,dt*(need>f.thrust?7:4));
      f.beating=f.thrust>.3;
      if(f.v<want)f.v+=(want*1.28-f.v)*(1-Math.exp(-dt*2.4*Math.max(.06,f.thrust)));
      else f.v*=Math.exp(-dt*(f.v>want*1.6?1.6:.5));
      f.v*=Math.exp(-dt*Math.abs(f.turn)*.25);
      const bl=f.v/L;
      // Strokes per second follow the distance covered, not just the effort: a koi ambling at a third of a
      // body length per second beats about once, and one sprinting beats three or four times. Tying the rate
      // to thrust alone made the tail churn while the body barely moved.
      // The terms above (turn, speed, thrust) flicker frame to frame when a crowd keeps nudging her heading,
      // so the target rate is low-passed: the beat frequency has to change smoothly or the tail visibly stutters.
      // 挣扎强度走渐入渐出的包络：摆尾频率与幅度随 effort 平滑涨落，不再瞬间开关式抽动。
      const effort=upFall?(f.wfEffort||0):0;
      // 上行是艰难的大摆幅 crawl：每一次摆尾要看着费劲，不能像高频抖动。
      // 只在整个目标频率上乘 0.72，下游和四季池塘的节奏不变，爆发里的渐快仍在。
      const rateGoal=(.35+f.thrust*.5+bl*2.2+Math.abs(f.turn)*.45+flow*1.1+effort*f.wfRate*2.6)*(upFall?.68:1);
      const prevRate=Number.isFinite(f.phaseRate)?f.phaseRate:rateGoal;
      // 上行频率本身也放慢跟随，避免爆发一开一合时“咔”地换挡。
      f.phaseRate=prevRate+(rateGoal-prevRate)*Math.min(1,dt*(upFall?2.4:3.5));
      f.phase=(f.phase+dt*TAU*f.phaseRate)%(TAU*1000);
      // A swimming koi keeps a travelling body wave even when she has already reached her cruise
      // speed: thrust drops to almost nothing in steady gliding, and tying the beat to thrust alone
      // left her as straight as a stick between strokes. Speed is the reliable signal here.
      const beating=clamp(bl/.5,0,1);
      // 频率降下来后，同样时间里的推进要靠更深的摆幅补回来：上行允许摆到 1.6，
      // 普通水域仍卡在 1.2，免得四季池塘的鱼看着像在抽。
      const ampGoal=clamp(.12+.5*beating+.38*f.thrust*Math.min(1,.5+bl*.6)+Math.min(.4,Math.abs(f.turn)*.25)+flow*(upFall?.28:.18)+effort*(upFall?.68:.46),0,upFall?1.6:1.2);
      f.amp+=(ampGoal-f.amp)*Math.min(1,dt*(upFall?3:4));
      // 上行不止甩尾：整条鱼身都卷进这支行波，头胸段也要看得出在摆。
      // 数值跟随 effort 平滑涨落，离开瀑布自然归零，四季池塘不受影响。
      if (!Number.isFinite(f.bodySway)) f.bodySway = 0;
      const swayGoal = upFall ? Math.min(1, .4 + effort * .75) : 0;
      f.bodySway += (swayGoal - f.bodySway) * Math.min(1, dt * 2.2);
      x+=Math.cos(f.angle)*f.v*dt;y+=Math.sin(f.angle)*f.v*dt;
      if(this.habitat&&!this.isWater(x,y,this.fishMargin(f))){
        const oldX=f.x*w,oldY=f.y*h,edge=this.habitat.sample(oldX,oldY,this.edgeSample),margin=this.fishMargin(f);
        const dx=x-oldX,dy=y-oldY,into=Math.min(0,dx*edge.nx+dy*edge.ny);
        // Remove only the into-bank part, keeping the useful along-bank motion. Local
        // projection may follow a curved edge, but must never teleport through a rock.
        const slideX=oldX+dx-edge.nx*into,slideY=oldY+dy-edge.ny*into;
        x=oldX;y=oldY;
        for(const fraction of SLIDE_FRACTIONS){
          const px=oldX+(slideX-oldX)*fraction,py=oldY+(slideY-oldY)*fraction;
          const safe=this.isWater(px,py,margin)?[px,py]:this.habitat.project(px,py,margin+.05);
          if(safe&&Math.hypot(safe[0]-oldX,safe[1]-oldY)<=Math.hypot(dx,dy)*1.25+.1){
            const midX=(oldX+safe[0])*.5,midY=(oldY+safe[1])*.5;
            if(this.isWater(midX,midY,margin-.05)){x=safe[0];y=safe[1];break;}
          }
        }
        // Time-scaled drag, not a per-frame 55% penalty. Steering remains entirely
        // in f.turn so the spine and pectoral fins agree with the head's actual motion.
        f.v*=Math.exp(-dt*.8);f.rest=0;
        // 撞岸只减速，先别丢目标。原来一帧就把 goal 清掉，于是她下一帧立刻重挑一个方向、
        // 再撞、再清——在岸边原地打转，看上去就是卡住了。贴岸沿着滑一小会儿，实在过不去
        //（连续半个多秒都被挡）才换目的地。
        f.edgeHold=(f.edgeHold||0)+dt;
        if(f.edgeHold>.6){f.goal=null;f.navPath=null;f.edgeHold=0;}
        // Blocked by the bank while chasing a pellet: let it go for a moment instead of pressing
        // into the edge again on the very next frame, which read as a stutter.
        if(food)f.foodCooldown=(f.foodNav&&!f.foodNav.direct)?.18+this.random()*.15:.5+this.random()*.4;
      }else f.edgeHold=0;
      f.x=this.habitat?x/w:clamp(x/w,.03,.97);f.y=this.habitat?y/h:clamp(y/h,.035,.965);
      // A koi pinned against a rock barely moves even though the steering keeps asking her to go.
      // Count those frames; after a moment, drop the patrol drive, pick a fresh goal in open water
      // and give her a short push back off the bank so she never sits in one place indefinitely.
      const moved=Math.hypot(x-fromX,y-fromY);
      if(this.habitat&&f.rest<=0&&f.idle<.5&&moved<L*dt*.12)f.stall=(f.stall||0)+dt;else f.stall=0;
      if(f.stall>1.5){
        f.stall=0;f.patrol=0;f.patrolLeg=null;f.patrolCooldown=8+random()*8;
        f.goal=null;f.navPath=null;f.foodNav=null;f.goalTime=0;f.rest=0;f.idle=0;f.bankHold=0;
        const e=this.habitat.sample(x,y,this.edgeSample);
        f.flee=1.1+random()*.5;
        if(narrow&&Number.isFinite(e.nx)){
          // In a channel, backing off along the bank normal just sends her into the opposite wall.
          // Keep the tangent closest to her heading so she carries on through the narrow stretch.
          let tx=-e.ny,ty=e.nx;
          if(cos*tx+sin*ty<0){tx=-tx;ty=-ty;}
          f.fleeAngle=Math.atan2(ty+e.ny*.35,tx+e.nx*.35)+(random()-.5)*.35;
        }else f.fleeAngle=Math.atan2(-e.ny,-e.nx)+(random()-.5)*1.2;
        f.v=Math.max(f.v,narrow?L*.6:L*.45);
      }
      f.depth+=(f.depthGoal-f.depth)*Math.min(1,dt*(food?1.2:.35));
      updateSpine(f,s,w,h);
      // A very tight turn can swing the following tail out farther than the head. Where the map
      // leaves room for a whole body between shoreline and swim line, ease her toward open water
      // instead of rebuilding a straight spine. Rebuilding erased the trailing curve on that one
      // frame, and where the map deliberately lets koi hug the bank (a channel barely wider than a
      // fish) the guard fired on most frames — a once-per-frame spine reset reads as a stuttering
      // tailbeat, and it never fixed the real culprit there, a nose pointing at the shoreline.
      if(this.habitat&&!food&&this.fishMargin(f)>=BODY.nose*s){
        const pose=fishPose(f,s,this.poseScratch),padding=Math.min(BODY.half*s+5,this.fishMargin(f));
        let need=0,nx=0,ny=0;
        for(let i=0;i<pose.length;i+=4){
          if(this.isWater(pose[i],pose[i+1],padding))continue;
          const edge=this.habitat.sample(pose[i],pose[i+1],this.edgeSample),depth=padding-edge.distance;
          if(depth>need&&Number.isFinite(edge.nx)){need=depth;nx=edge.nx;ny=edge.ny;}
        }
        if(need>2){
          // A bounded, continuous nudge: the spine trail follows over the next frames, so the
          // body slides off the bank instead of snapping into a new shape.
          const step=Math.min(need*.5,s*1.2+.5),tx=x+nx*step,ty=y+ny*step;
          if(this.isWater(tx,ty,this.fishMargin(f))){x=tx;y=ty;f.x=x/w;f.y=y/h;updateSpine(f,s,w,h);}
        }
      }
      // Stones are objects *inside* the water, not the shoreline. The Dragon Gate map slims the swim
      // margin so its painted channels stay connected, which switches the guard above off there —
      // and then a nose or a tail can cut straight across a painted rock while the centre is still
      // in open water. Push the whole body off any stone a body point reaches, along the stone's own
      // normal. Only the stones matter: the walls of the channel are still handled by the shoreline.
      // Stones are objects *inside* the water, not the shoreline. The Dragon Gate map slims the swim
      // margin so its painted channels stay connected, which switches the guard above off there —
      // and then a nose or a tail can cut straight across a painted rock while the centre is still
      // in open water. Push the body off any stone its head or tail reaches, along that stone's own
      // normal. The channel walls stay the shoreline's business: this only looks at the stones.
      // Only where the swim margin is slimmer than a body — the wide-water guard above already
      // covers every other scene, including its stones, by testing the whole outline.
      if(this.habitat&&this.habitat.rocks.length&&this.fishMargin(f)<BODY.nose*s
        &&this.habitat.nearRock(x,y,s*52)){
        const rock=this.habitat.rockOut,len=f.spine.length;
        let need=0,nx=0,ny=0;
        for(const i of ROCK_BODY_MARKS){
          const d=this.habitat.rockDepth(f.spine[i*2],f.spine[i*2+1],rock);
          if(d.depth>need){need=d.depth;nx=d.nx;ny=d.ny;}
        }
        // The tail can swing wide of the spine on a hard turn, so the marks run the whole body.
        if(need>2){
          // 轻微擦碰按她自己一帧游得动的距离一点点让开，屏幕上只是很轻地滑出去，看不出被搬动。
          const step=Math.min(need+1,Math.max(1.6,f.v*dt*2.2),9);
          let tx=x+nx*step,ty=y+ny*step,teleported=false;
          if(this.habitat.rockDepth(tx,ty,rock).depth>0){
            // 沿法线一步走不干净 = 她整个人被放进了石头里（出生、改尺寸、窗口变化）。
            // 这种情况必须一次让开：慢慢蹭的话鱼头会插在石头里好几帧，比"被挪了一下"更刺眼。
            const out=this.habitat.project(x+nx*need,y+ny*need,this.fishMargin(f));
            if(!out)return;
            tx=out[0];ty=out[1];teleported=true;
          }
          if(teleported||this.habitat.rockDepth(tx,ty,rock).depth<=0){
            const dx=tx-x,dy=ty-y;
            // Slide the whole body: shifting every spine point keeps the shape (and so the tail
            // beat) continuous, where rebuilding the spine would pop the tail for one frame.
            // A real teleport is the one case where the old trail is meaningless.
            if(teleported||!f.spine)f.spine=null;
            else for(let i=0;i<len;i+=2){f.spine[i]+=dx;f.spine[i+1]+=dy;}
            // x/y here are screen pixels while f.x/f.y are normalised, so they must be divided
            // back down. Writing the raw pixel value (1117 instead of 0.66) flung the koi a
            // million pixels off-screen, and the renderer's perspective ramp — which grows with
            // y/h — blew that one frame up into a fish the size of the whole pond.
            x=tx;y=ty;f.x=x/w;f.y=y/h;
            // Turn her off the stone as well. Sliding the body without changing the heading left
            // her aiming straight back into it, so she rammed the same edge every frame and the
            // repeated correction read as stalling in the channel.
            // 转角要小：堵在石头边上时这一帧都在触发，一次转 12° 就是每秒 700°，看着像在抽搐。
            if(!teleported){
              const push=Math.atan2(ny,nx),off=wrap(push-f.angle);
              if(Math.abs(off)>.25)f.angle=wrap(f.angle+clamp(off,-.06,.06));
            }
          }
        }
      }
    }
  }
  function sanitizeSave(data) {
    if(!data||!Array.isArray(data.fish)||!data.fish.length) return null;
    const fish=data.fish.slice(0,60).filter(f=>f&&typeof f.name==='string').map((f,i)=>{
      const defaults=createFish(i,randomSeed(i+8));
      return {...defaults,id:typeof f.id==='string'?f.id.slice(0,80):defaults.id,name:f.name.trim().slice(0,12)||defaults.name,palette:Number.isInteger(f.palette)?clamp(f.palette,0,PALETTES.length-1):0,temper:TEMPERS.includes(f.temper)?f.temper:defaults.temper,size:clamp(Number(f.size)||.8,KOI_SIZE.min,KOI_SIZE.max),baseSize:clamp(Number(f.baseSize)||Number(f.size)||defaults.size,KOI_SIZE.min,KOI_SIZE.max),born:Number.isFinite(f.born)?f.born:null,lastMeal:Number.isFinite(f.lastMeal)?f.lastMeal:null,friend:typeof f.friend==='string'?f.friend:null,seed:Number.isFinite(f.seed)?f.seed:defaults.seed,eaten:clamp(Math.floor(Number(f.eaten)||0),0,9999999),growthBase:clamp(Math.floor(Number(f.growthBase)||0),0,9999999),marks:Array.isArray(f.marks)?f.marks.slice(0,400).filter(m=>m&&Number.isFinite(m.x)&&Number.isFinite(m.y)&&Number.isFinite(m.r)&&/^#[0-9a-f]{6}$/i.test(m.color)).map(m=>({x:clamp(m.x,-32,32),y:clamp(m.y,-16,16),r:clamp(m.r,1,8),color:m.color})):[]};
    });
    return fish.length?{fish,settings:data.settings&&typeof data.settings==='object'?data.settings:{},daily:data.daily}:null;
  }
  function validatePondMaps(maps=POND_MAPS) {
    for(const season of Object.keys(SEASONS)) {
      const map=maps[season];
      if(!map||map.width!==DESIGN_SPACE.width||map.height!==DESIGN_SPACE.height) throw Error(`invalid ${season} pond design space`);
      // A pond is one shoreline, or several pools split by stone (`waters`).
      const waters=map.waters||[map.water];
      if(!Array.isArray(waters)||!waters.length) throw Error(`invalid ${season} shoreline`);
      // occluders 也一起查：导出时多打一个逗号会生成稀疏数组，元素变 undefined，
      // 载入阶段看不出来，直到 scene.koi 里读 undefined.length 才炸。
      const polygons=[...waters,...map.rocks,...(map.occluders||[])];
      for(const zone of (map.flow||[])) {
        if(!zone||!Array.isArray(zone.poly)||zone.poly.length<3) throw Error(`invalid ${season} waterfall polygon`);
        // dir 是 [尾UV, 头UV]，两个 [u,v] 点；新标注器导出这个格式。
        if(!Array.isArray(zone.dir)||zone.dir.length!==2||zone.dir.some(p=>!Array.isArray(p)||p.length!==2||p.some(v=>!Number.isFinite(v)||v<0||v>1)))
          throw Error(`invalid ${season} waterfall direction`);
        polygons.push(zone.poly);
      }
      for(const polygon of polygons) {
        if(!Array.isArray(polygon)||polygon.length<3) throw Error(`invalid ${season} boundary polygon`);
        for(const point of polygon) if(!Array.isArray(point)||point.length!==2||point.some(v=>!Number.isFinite(v)||v<0||v>1)) throw Error(`invalid ${season} boundary coordinate`);
      }
      const p=map.perspective;
      // 透视点可以在画布外（消失点常在画面外），只要落在宽松限位内即可。
      const puv=q=>Array.isArray(q)&&q.length===2&&q.every(v=>Number.isFinite(v)&&v>=PERSP_BOUND.min&&v<=PERSP_BOUND.max);
      if(p&&Array.isArray(p.vanish)) {
        if(!puv(p.vanish)||!Array.isArray(p.near)||p.near.length!==2||!p.near.every(puv))
          throw Error(`invalid ${season} perspective lines`);
      } else if (p) {
        const lines=p&&p.lines;
        if(!Array.isArray(lines)||lines.length<2) throw Error(`invalid ${season} perspective lines`);
        for(const line of lines) {
          if(!line||!Number.isFinite(line.t)||!Number.isFinite(line.y)||line.t<0||line.t>1||line.y<0||line.y>1)
            throw Error(`invalid ${season} perspective line`);
        }
      }
    }
    return true;
  }
  validatePondMaps();
  // The size range a koi can be given: the "我的锦鲤" panel's slider spans it, and it is what a saved
  // fish is clamped to, so a fish made in the panel never comes back a different size.
  // Sprite width is BODY.width = 96, so size 1 is 96px long at pond scale 1: the max is the 96px upper bound.
  const KOI_SIZE = { min: .45, max: 1, initial: 1 };
  const api={PALETTES,KOI_SIZE,TEMPERS,TEMPER_TRAITS,koiAge,fishPalette,BODY,POND_MAP,POND_MAPS,SEASONS,MAP_GUIDE,DESIGN_SPACE,surfaceView,creatureView,defaultPerspective,PERSP_BOUND,depthAt,validatePondMaps,PondHabitat,randomSeed,weatherFromCode,seasonFromMonth,clamp,wrap,createFish,updateSpine,fishPose,capsuleHit,PondSimulation,sanitizeSave};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  else root.PondCore=api;
})(typeof window!=='undefined'?window:globalThis);
