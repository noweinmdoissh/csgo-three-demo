import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)

js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  const byName = (root, n) => { let f = null; root.traverse((o) => { if (o.name === n) f = o; }); return f; };
  // 把任意 Object3D 的包围盒转到【武器根节点 group 的局部空间】
  const boxLocal = (node, refRoot) => {
    node.updateWorldMatrix(true, false);
    refRoot.updateWorldMatrix(true, false);
    const inv = new T.Matrix4().copy(refRoot.matrixWorld).invert();
    const b = new T.Box3();
    const v = new T.Vector3();
    node.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      o.updateWorldMatrix(true, false);
      const pos = o.geometry.attributes.position;
      const m = new T.Matrix4().copy(inv).multiply(o.matrixWorld);
      for (let i = 0; i < pos.count; i += 3) {   // 抽样
        v.fromBufferAttribute(pos, i).applyMatrix4(m);
        b.expandByPoint(v);
      }
    });
    return b;
  };
  const ctr = (b) => b.getCenter(new T.Vector3()).toArray().map(x=>+x.toFixed(3));
  const out = {};
  for (const id of ['ak','m4','usp','knife','awp']) {
    d.equip(id); d.run(50);
    const m = vm.model, A = m.anchors, root = m.group;
    const o = { anchors: {}, parts: {} };
    for (const k of ['gripR','gripL','magwell','muzzle']) if (A[k]) o.anchors[k] = A[k].position.toArray().map(x=>+x.toFixed(3));
    for (const pn of ['mag','bolt','grip','handle','blade','frame','slide','body']) {
      const node = byName(root, id + ':' + pn);
      if (node) { const b = boxLocal(node, root); o.parts[pn] = { center: ctr(b), min: b.min.toArray().map(x=>+x.toFixed(3)), max: b.max.toArray().map(x=>+x.toFixed(3)) }; }
    }
    // 手（掌心 / 指尖）转到武器根局部
    const handLocal = (node, off) => {
      const w = new T.Vector3(); node.localToWorld(w.set(off[0],off[1],off[2]));
      root.worldToLocal(w); return w.toArray().map(x=>+x.toFixed(3));
    };
    o.palm = handLocal(vm.armR.wrist, [0, 0.05, 0]);
    o.tip = handLocal(vm.armR.fingers.middle.j3, [0, 0.02, 0]);
    o.palmL = handLocal(vm.armL.wrist, [0, 0.05, 0]);
    out[id] = o;
  }
  return out;
})()""".replace("__DBG__", D)

r = await page.evaluate(js)
for wid, o in r.items():
    print(f"\n=== {wid} ===")
    for k, v in o['anchors'].items(): print(f"  anchor.{k:8s} {v}")
    for k, v in o['parts'].items():
        print(f"  part.{k:8s} center {v['center']}   min {v['min']}   max {v['max']}")
    print(f"  hand palm {o['palm']}   tip {o['tip']}   palmL {o['palmL']}")
