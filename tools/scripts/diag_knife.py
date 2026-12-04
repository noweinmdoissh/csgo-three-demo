import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)

js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  const byName = (root, n) => { let f = null; root.traverse((o) => { if (o.name === n) f = o; }); return f; };
  const out = {};
  d.equip('knife'); d.run(70);
  const m = vm.model;
  const handle = byName(m.group, 'knife:handle');
  const blade = byName(m.group, 'knife:blade');
  const gR = m.anchors.gripR.position;
  const o = { anchorGripR: gR.toArray().map(x=>+x.toFixed(3)) };
  // 刀柄包围盒（武器局部）
  const hb = new T.Box3().setFromObject(handle), hc = hb.getCenter(new T.Vector3());
  o.handleBox = { min: hb.min.toArray().map(x=>+x.toFixed(3)), max: hb.max.toArray().map(x=>+x.toFixed(3)), center: hc.toArray().map(x=>+x.toFixed(3)) };
  o.anchorToHandleCenter = +gR.distanceTo(hc.clone().applyMatrix4(vm.gunPivot.matrixWorld).applyMatrix4(new T.Matrix4().copy(vm.gunPivot.matrixWorld).invert())).toFixed(3);
  // 掌心 / 指尖（武器局部）
  const p = (node, off) => { const v = new T.Vector3(); node.localToWorld(v.set(off[0],off[1],off[2])); vm.gunPivot.worldToLocal(v); return v; };
  const palm = p(vm.armR.wrist, [0, 0.05, 0]);
  const knuckle = p(vm.armR.fingers.middle.base, [0,0,0]);
  const tip = p(vm.armR.fingers.middle.j3, [0,0.02,0]);
  o.palm = palm.toArray().map(x=>+x.toFixed(3));
  o.knuckle = knuckle.toArray().map(x=>+x.toFixed(3));
  o.tip = tip.toArray().map(x=>+x.toFixed(3));
  // 掌心到刀柄中心距离
  o.palmToHandle = +palm.distanceTo(hc).toFixed(3);
  // 刀柄长度方向
  const hsize = hb.getSize(new T.Vector3());
  o.handleSize = hsize.toArray().map(x=>+x.toFixed(3));
  // 手朝向
  const ax = (x,y,z) => { const v = new T.Vector3(x,y,z); vm.armR.wrist.localToWorld(v); vm.gunPivot.worldToLocal(v); return v.normalize(); };
  o.palmN = ax(0,0,1).toArray().map(v=>+v.toFixed(2));
  o.fingerY = ax(0,1,0).toArray().map(v=>+v.toFixed(2));
  out.knife = o;
  return out;
})()""".replace("__DBG__", D)

r = await page.evaluate(js)
print(json.dumps(r, ensure_ascii=False, indent=1))
