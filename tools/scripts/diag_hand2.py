import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)

js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  const byName = (r,n) => { let f=null; r.traverse(o=>{ if(o.name===n) f=o; }); return f; };
  const out = {};
  for (const [tag, wid] of [['L','ak'],['R','ak']]) {
    d.equip(wid); d.run(70);
    const arm = tag === 'L' ? vm.armL : vm.armR, root = vm.model.group;
    const loc = (node, off) => { const v=new T.Vector3(); node.localToWorld(v.set(off[0],off[1],off[2])); root.worldToLocal(v); return v; };
    const f3 = (v) => v.toArray().map(x=>+x.toFixed(3));
    const w = loc(arm.wrist,[0,0,0]), p = loc(arm.wrist,[0,0.05,0]), k = loc(arm.fingers.middle.base,[0,0,0]), t = loc(arm.fingers.middle.j3,[0,0.02,0]);
    const e = loc(arm.elbow,[0,0,0]);
    // 各部件包围盒尺寸（判断"突出"）
    const bsz = (n) => { const o = byName(arm.wrist, n); if(!o) return null;
      const b = new T.Box3(); const vv=new T.Vector3(); o.updateWorldMatrix(true,false);
      const inv=new T.Matrix4().copy(root.matrixWorld).invert();
      o.traverse(q=>{ if(!q.isMesh||!q.geometry) return; q.updateWorldMatrix(true,false);
        const pp=q.geometry.attributes.position; const m=new T.Matrix4().copy(inv).multiply(q.matrixWorld);
        for(let i=0;i<pp.count;i+=2){ vv.fromBufferAttribute(pp,i).applyMatrix4(m); b.expandByPoint(vv);} });
      const s=b.getSize(new T.Vector3()); return [ +s.x.toFixed(3), +s.y.toFixed(3), +s.z.toFixed(3) ]; };
    out[tag] = {
      wrist: f3(w), palm: f3(p), elbow: f3(e), knuckle: f3(k), tip: f3(t),
      // 手腕是否比掌心更"外凸"
      wristOutFromPalm: +w.distanceTo(p).toFixed(4),
      box_wrist: bsz('wrist'), box_palm: bsz('palm'), box_plate: bsz('plate'),
    };
    // 手腕节点内的网格列表（找那个突出的东西）
    const names = []; arm.wrist.traverse(o=>{ if(o.isMesh) names.push(o.name || o.geometry.type); });
    out[tag].wristMeshes = names;
    // 前臂末端（腕的位置）与 cuff/strap 的位置
    const cuff = byName(arm.fore,'cuff'), strap = byName(arm.fore,'strap');
    if (cuff) out[tag].cuffPos = f3(loc(cuff,[0,0,0]));
    if (strap) out[tag].strapPos = f3(loc(strap,[0,0,0]));
  }
  return out;
})()""".replace("__DBG__", D)

r = await page.evaluate(js)
print(json.dumps(r, ensure_ascii=False, indent=1))
