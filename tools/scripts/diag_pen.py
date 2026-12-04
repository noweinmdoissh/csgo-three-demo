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
  const dist = (p, b) => { const dx=Math.max(b.min.x-p.x,0,p.x-b.max.x), dy=Math.max(b.min.y-p.y,0,p.y-b.max.y), dz=Math.max(b.min.z-p.z,0,p.z-b.max.z); return Math.hypot(dx,dy,dz); };
  const out = {};
  for (const id of ['ak','m4','awp','usp','glock','deagle']) {
    d.equip(id); d.run(70);
    const root = vm.model.group;
    const gn = id==='usp'||id==='glock'||id==='deagle' ? id+':frame' : id+':grip';
    const g = byName(root, gn);
    if (!g) { out[id] = { err: 'no '+gn }; continue; }
    const gb = localBox(g, root);
    const o = { grip: { x:[+gb.min.x.toFixed(3),+gb.max.x.toFixed(3)], y:[+gb.min.y.toFixed(3),+gb.max.y.toFixed(3)] } };
    const pts = {};
    for (const n of ['index','middle','ring','pinky']) {
      const f = vm.armR.fingers[n];
      for (const [jn,node,off] of [['knuckle',f.base,[0,0,0]],['j1',f.j1,[0,0.036,0]],['j2',f.j2,[0,0.025,0]],['tip',f.j3,[0,0.0205,0]]]) {
        const w=new T.Vector3(); node.localToWorld(w.set(off[0],off[1],off[2])); root.worldToLocal(w);
        pts[n+':'+jn] = +dist(w, gb).toFixed(4);
      }
    }
    o.dist = pts;
    const tips = Object.entries(pts).filter(([k])=>k.endsWith(':tip'));
    o.tipDistRange = [Math.min(...tips.map(t=>t[1])), Math.max(...tips.map(t=>t[1]))];
    // 判定：指尖到握把表面 0~8mm 为贴合；>8mm 是没握住
    o.verdict = o.tipDistRange[1] <= 0.008 ? '贴合' : '未贴合';
    out[id] = o;
  }
  return out;
})()""".replace("__DBG__", D)
r = await page.evaluate(js)
for wid, o in r.items():
    if 'err' in o: print(wid, o); continue
    print(f"\n{wid}: 握把 x{o['grip']['x']} y{o['grip']['y']}  指尖距离 {o['tipDistRange'][0]*1000:.1f}~{o['tipDistRange'][1]*1000:.1f}mm  → {o['verdict']}")
    for k,v in o['dist'].items():
        if k.endswith(':tip') or k.endswith(':knuckle'): print(f"   {k:16s} {v*1000:6.1f}mm")
