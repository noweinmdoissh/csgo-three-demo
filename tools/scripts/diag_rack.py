import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)

js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  const byName = (root, n) => { let f = null; root.traverse((o) => { if (o.name === n) f = o; }); return f; };
  const box = (o) => new T.Box3().setFromObject(o);
  const out = {};
  // AK 换弹到 rack 段
  d.equip('ak'); d.run(70);
  const dur = d.player.active.def.reloadTime;
  d.player.active.mag = 5; d.player.active.reserve = 30;
  d.player.active.reloadT = d.player.active.reloadDur = dur; d.run(1);
  // 跑到 rack 段中点
  const to = Math.round(0.82 * dur * 60);
  d.run(to);

  const m = vm.model;
  const bolt = byName(m.group, 'ak:bolt');
  const body = byName(m.group, 'ak:body');
  const boltBox = bolt ? box(bolt) : null;
  const bodyBox = body ? box(body) : null;
  const boltC = boltBox ? boltBox.getCenter(new T.Vector3()) : null;

  const L = vm.armL;
  const p = (node, off) => { const v = new T.Vector3(); node.localToWorld(v.set(off[0],off[1],off[2])); vm.gunPivot.worldToLocal(v); return v; };
  const palm = p(L.wrist, [0, 0.05, 0]);
  const tip = p(L.fingers.middle.j3, [0, 0.02, 0]);
  const knuckle = p(L.fingers.middle.base, [0,0,0]);

  out.clipT = +vm.clipT.toFixed(3);
  out.clipDur = +vm.clipDur.toFixed(3);
  out.lRack = +(vm._clipOut.lRack || 0).toFixed(3);
  out.boltCenter = boltC ? boltC.toArray().map(x=>+x.toFixed(3)) : null;
  out.boltMin = boltBox ? boltBox.min.toArray().map(x=>+x.toFixed(3)) : null;
  out.boltMax = boltBox ? boltBox.max.toArray().map(x=>+x.toFixed(3)) : null;
  out.palm = palm.toArray().map(x=>+x.toFixed(3));
  out.knuckle = knuckle.toArray().map(x=>+x.toFixed(3));
  out.tip = tip.toArray().map(x=>+x.toFixed(3));
  out.distPalmToBolt = boltC ? +palm.distanceTo(boltC).toFixed(3) : null;
  out.distTipToBolt = boltC ? +tip.distanceTo(boltC).toFixed(3) : null;
  // 掌心法线 / 指尖方向（武器局部）
  const z = new T.Vector3(0,0,1); L.wrist.localToWorld(z); vm.gunPivot.worldToLocal(z);
  const y = new T.Vector3(0,1,0); L.wrist.localToWorld(y); vm.gunPivot.worldToLocal(y);
  out.palmN = z.toArray().map(x=>+x.toFixed(2));
  out.fingerY = y.toArray().map(x=>+x.toFixed(2));
  return out;
})()""".replace("__DBG__", D)

r = await page.evaluate(js)
print(json.dumps(r, ensure_ascii=False, indent=1))
