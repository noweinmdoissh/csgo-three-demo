import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)

js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  // 关键：在【手腕节点自己的局部空间】里量，所有缩放/旋转都消掉
  const localBox = (node) => {
    const b = new T.Box3();
    const v = new T.Vector3();
    node.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      const p = o.geometry.attributes.position;
      // 相对 node 的矩阵 = node.matrixWorld^-1 * o.matrixWorld
      const m = new T.Matrix4().copy(node.matrixWorld).invert().multiply(o.matrixWorld);
      for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(m); b.expandByPoint(v); }
    });
    return b;
  };
  const f = (b) => { const s = b.getSize(new T.Vector3()); return { x:+s.x.toFixed(4), y:+s.y.toFixed(4), z:+s.z.toFixed(4) }; };
  const out = {};
  d.equip('ak'); d.run(60);
  const arm = vm.armR;
  out.palmBox   = f(localBox(arm.wrist.getObjectByName('palm')));
  out.plateBox  = f(localBox(arm.wrist.getObjectByName('plate')));
  out.wholeHand = f(localBox(arm.wrist));
  // 手指：完全伸直（curl=0）时的长度，以及弯曲后的直线距离
  const fingers = {};
  for (const n of ['index','middle','ring','pinky']) {
    const fg = arm.fingers[n];
    // 伸直状态下 j1/j2/j3 的 rotation 都是 0，骨骼链长度 = len
    const p0 = new T.Vector3(), p1 = new T.Vector3();
    fg.base.getWorldPosition(p0);
    // 末端：j3 局部 (0, l3, 0)，l3 = len*0.25
    const l3 = fg.j3.position.y > 0 ? fg.j3.position.y : 0;
    fg.j3.localToWorld(p1.set(0, 0.0205, 0));
    fingers[n] = {
      curl: +fg.curl.toFixed(2),
      jointOffsets: [ +fg.j2.position.y.toFixed(4), +fg.j3.position.y.toFixed(4) ],
      straightChainLen: +(fg.j2.position.y + fg.j3.position.y + 0.0205).toFixed(4),
      currentStraightDist: +p0.distanceTo(p1).toFixed(4),
    };
  }
  out.fingers = fingers;
  // 拇指
  const th = arm.fingers.thumb;
  out.thumb = { j2y: +th.j2.position.y.toFixed(4) };
  return out;
})()""".replace("__DBG__", D)

r = await page.evaluate(js)
print(json.dumps(r, ensure_ascii=False, indent=1))
