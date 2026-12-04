import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)

js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  const byName = (root, n) => { let f = null; root.traverse((o) => { if (o.name === n) f = o; }); return f; };
  const box = (o) => new T.Box3().setFromObject(o);
  // 点到盒的最近距离
  const distToBox = (p, b) => {
    const dx = Math.max(b.min.x - p.x, 0, p.x - b.max.x);
    const dy = Math.max(b.min.y - p.y, 0, p.y - b.max.y);
    const dz = Math.max(b.min.z - p.z, 0, p.z - b.max.z);
    return Math.hypot(dx, dy, dz);
  };
  const out = {};
  for (const wid of ['ak','m4','usp']) {
    d.equip(wid); d.run(70);
    const m = vm.model;
    const gripName = wid === 'usp' ? 'usp:frame' : wid + ':grip';
    const grip = byName(m.group, gripName);
    const gripBox = grip ? box(grip) : null;
    const o = { gripName, hasGrip: !!grip };

    // 掌心中心 → 枪身（武器局部）
    const palmWorld = new T.Vector3(); vm.armR.wrist.localToWorld(palmWorld.set(0, 0.05, 0));
    const palmLocal = vm.gunPivot.worldToLocal(palmWorld.clone());
    o.palmLocal = palmLocal.toArray().map(x=>+x.toFixed(3));

    // 各手指关节 → 握把盒的最近距离
    const joints = {};
    for (const arm of [['R', vm.armR], ['L', vm.armL]]) {
      for (const n of ['index','middle','ring','pinky']) {
        const f = arm[1].fingers[n];
        for (const [jn, node, off] of [['base', f.base, [0,0,0]], ['j1', f.j1, [0,0.036,0]], ['j2', f.j2, [0,0.025,0]], ['tip', f.j3, [0,0.02,0]]]) {
          const w = new T.Vector3(); node.localToWorld(w.set(off[0],off[1],off[2]));
          vm.gunPivot.worldToLocal(w);
          const key = arm[0] + ':' + n + ':' + jn;
          joints[key] = gripBox ? +distToBox(w, gripBox).toFixed(4) : null;
        }
      }
    }
    // 找出离握把最远的指尖
    const tips = Object.entries(joints).filter(([k]) => k.endsWith(':tip'));
    tips.sort((a,b) => b[1]-a[1]);
    o.farthestTips = tips.slice(0, 4);
    o.nearestTips = tips.slice(-4);
    out[wid] = o;
  }
  return out;
})()""".replace("__DBG__", D)

r = await page.evaluate(js)
print(json.dumps(r, ensure_ascii=False, indent=1))
