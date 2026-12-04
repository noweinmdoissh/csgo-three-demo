import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)
js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  const byName = (r,n) => { let f=null; r.traverse(o=>{ if(o.name===n) f=o; }); return f; };
  const localBox = (node, ref) => { node.updateWorldMatrix(true,false); ref.updateWorldMatrix(true,false);
    const inv=new T.Matrix4().copy(ref.matrixWorld).invert(); const b=new T.Box3(); const v=new T.Vector3();
    node.traverse(o=>{ if(!o.isMesh||!o.geometry) return; o.updateWorldMatrix(true,false);
      const p=o.geometry.attributes.position; const m=new T.Matrix4().copy(inv).multiply(o.matrixWorld);
      for(let i=0;i<p.count;i++){ v.fromBufferAttribute(p,i).applyMatrix4(m); b.expandByPoint(v);} });
    return b; };
  const out = {};
  for (const id of ['ak','m4','awp']) {
    d.equip(id); d.run(70);
    const root = vm.model.group, L = vm.armL;
    const hg = byName(root, id + ':handguard') || byName(root, id + ':stock');
    const hb = localBox(hg, root);
    const loc = (node, off) => { const v=new T.Vector3(); node.localToWorld(v.set(off[0],off[1],off[2])); root.worldToLocal(v); return v.toArray().map(x=>+x.toFixed(3)); };
    const dist = (p, b) => { const dx=Math.max(b.min.x-p.x,0,p.x-b.max.x), dy=Math.max(b.min.y-p.y,0,p.y-b.max.y), dz=Math.max(b.min.z-p.z,0,p.z-b.max.z); return Math.hypot(dx,dy,dz); };
    const o = { handguard: { min: hb.min.toArray().map(x=>+x.toFixed(3)), max: hb.max.toArray().map(x=>+x.toFixed(3)) } };
    o.wrist = loc(L.wrist,[0,0,0]); o.palm = loc(L.wrist,[0,0.05,0]);
    o.knuckle = loc(L.fingers.middle.base,[0,0,0]); o.tip = loc(L.fingers.middle.j3,[0,0.02,0]);
    const ax = (x,y,z) => { const v=new T.Vector3(x,y,z); L.wrist.localToWorld(v); root.worldToLocal(v);
      const w=new T.Vector3(); L.wrist.getWorldPosition(w); root.worldToLocal(w); return v.sub(w).normalize().toArray().map(n=>+n.toFixed(2)); };
    o.palmN = ax(0,0,1); o.fingerY = ax(0,1,0);
    o.palmToGuard = +dist(new T.Vector3(...o.palm), hb).toFixed(4);
    o.tipToGuard = +dist(new T.Vector3(...o.tip), hb).toFixed(4);
    // 手腕相对掌心的外凸：沿掌心法线反方向的偏移
    const pn = new T.Vector3(...o.palmN);
    const pw = new T.Vector3(...o.wrist).sub(new T.Vector3(...o.palm));
    o.wristOffsetAlongPalmN = +pw.dot(pn).toFixed(4);
    out[id] = o;
  }
  return out;
})()""".replace("__DBG__", D)
r = await page.evaluate(js)
for k, v in r.items():
    print(f"\n{k}: 护木 x{v['handguard']['min'][0]}~{v['handguard']['max'][0]} y{v['handguard']['min'][1]}~{v['handguard']['max'][1]} z{v['handguard']['min'][2]}~{v['handguard']['max'][2]}")
    print(f"   腕{v['wrist']} 掌{v['palm']} 指根{v['knuckle']} 指尖{v['tip']}")
    print(f"   palmN{v['palmN']} fingerY{v['fingerY']}")
    print(f"   掌心→护木 {v['palmToGuard']*1000:.1f}mm  指尖→护木 {v['tipToGuard']*1000:.1f}mm  腕沿掌心法线偏移 {v['wristOffsetAlongPalmN']*1000:.1f}mm")
