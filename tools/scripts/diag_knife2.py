import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)

js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  const byName = (r,n) => { let f=null; r.traverse(o=>{ if(o.name===n) f=o; }); return f; };
  const out = {};
  d.equip('knife'); d.run(70);
  const L = vm.armR, root = vm.model.group;
  const loc = (node, off) => { const v = new T.Vector3(); node.localToWorld(v.set(off[0],off[1],off[2])); root.worldToLocal(v); return v.toArray().map(x=>+x.toFixed(3)); };
  // 链条：shoulder → elbow → wrist → 掌心 → 指尖
  out.chain = {
    shoulder: loc(L.shoulder, [0,0,0]),
    elbow: loc(L.elbow, [0,0,0]),
    wrist: loc(L.wrist, [0,0,0]),
    palm: loc(L.wrist, [0,0.05,0]),
    knuckle: loc(L.fingers.middle.base, [0,0,0]),
    tip: loc(L.fingers.middle.j3, [0,0.02,0]),
  };
  // 手部三轴（武器局部）
  const ax = (x,y,z) => { const v=new T.Vector3(x,y,z); L.wrist.localToWorld(v); root.worldToLocal(v);
    const o=new T.Vector3(); L.wrist.getWorldPosition(o); root.worldToLocal(o); return v.sub(o).normalize().toArray().map(n=>+n.toFixed(2)); };
  out.axes = { palmN: ax(0,0,1), fingerY: ax(0,1,0), thumbX: ax(1,0,0) };
  // 前臂方向（腕→肘）与手的关系
  const w=new T.Vector3(), e=new T.Vector3();
  L.wrist.getWorldPosition(w); L.elbow.getWorldPosition(e);
  const foreDir = e.clone().sub(w).normalize();
  out.foreDirLocal = foreDir.clone().applyMatrix4(new T.Matrix4().extractRotation(root.matrixWorld).invert()).toArray().map(n=>+n.toFixed(2));
  // 刀柄轴线（刀柄包围盒最长的轴）
  const h = byName(root, 'knife:handle');
  const hb = new T.Box3(); const vv = new T.Vector3();
  h.updateWorldMatrix(true,false);
  const inv = new T.Matrix4().copy(root.matrixWorld).invert();
  h.traverse(o=>{ if(!o.isMesh||!o.geometry) return; o.updateWorldMatrix(true,false);
    const p=o.geometry.attributes.position; const m=new T.Matrix4().copy(inv).multiply(o.matrixWorld);
    for(let i=0;i<p.count;i+=2){ vv.fromBufferAttribute(p,i).applyMatrix4(m); hb.expandByPoint(vv);} });
  out.handleBox = { min: hb.min.toArray().map(x=>+x.toFixed(3)), max: hb.max.toArray().map(x=>+x.toFixed(3)) };
  // 手腕弯折角：指尖方向 vs 前臂方向
  const fy = new T.Vector3(0,1,0); L.wrist.localToWorld(fy);
  const fo = e.clone(); const ww = new T.Vector3(); L.wrist.getWorldPosition(ww);
  const fd = fo.sub(ww).normalize();
  out.wristBendDeg = +(Math.acos(Math.max(-1,Math.min(1, fy.clone().sub(ww).normalize().dot(fd))))*180/Math.PI).toFixed(1);
  return out;
})()""".replace("__DBG__", D)

r = await page.evaluate(js)
print(json.dumps(r, ensure_ascii=False, indent=1))
