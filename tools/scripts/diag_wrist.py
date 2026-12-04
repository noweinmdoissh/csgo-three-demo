import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)

js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE;
  const out = {};
  for (const wid of ['usp','glock','deagle','ak']) {
    d.equip(wid); d.run(70);
    const o = {};
    for (const [tag, arm] of [['R', vm.armR], ['L', vm.armL]]) {
      // 手掌局部轴 → 武器局部空间
      const ax = (x,y,z) => { const v = new T.Vector3(x,y,z); arm.wrist.localToWorld(v); vm.gunPivot.worldToLocal(v); return v.normalize(); };
      const palmN = ax(0,0,1);    // 掌心法线（+Z）
      const fingerY = ax(0,1,0);  // 指尖方向（+Y）
      const thumbX = ax(1,0,0);   // 拇指侧（+X）
      // 前臂方向（手腕 → 肘，单位向量）
      const w = new T.Vector3(), e = new T.Vector3();
      arm.wrist.getWorldPosition(w); arm.elbow.getWorldPosition(e);
      const foreDir = e.clone().sub(w).normalize();
      o[tag] = {
        palmN: palmN.toArray().map(v=>+v.toFixed(2)),
        fingerY: fingerY.toArray().map(v=>+v.toFixed(2)),
        thumbX: thumbX.toArray().map(v=>+v.toFixed(2)),
        // 掌心法线相对世界"上"（+Y）的夹角：0°=掌心朝上，90°=朝侧面，180°=朝下
        palmUpAngle: +(Math.acos(Math.max(-1,Math.min(1,palmN.y)))*180/Math.PI).toFixed(1),
        // 手腕相对前臂的弯折角（手掌 +Y 与前臂方向夹角）
        wristBend: +(Math.acos(Math.max(-1,Math.min(1,fingerY.dot(foreDir))))*180/Math.PI).toFixed(1),
      };
    }
    out[wid] = o;
  }
  return out;
})()""".replace("__DBG__", D)

r = await page.evaluate(js)
print(json.dumps(r, ensure_ascii=False, indent=1))
