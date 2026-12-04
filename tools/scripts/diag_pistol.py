import json
D = "window.__dbg"
for i in range(80):
    if await page.evaluate("window.__ready===true"): break
    await page.wait_for_timeout(300)

js = """(() => {
  const d = __DBG__, vm = d.vm, T = d.THREE, cam = vm.camera;
  cam.updateMatrixWorld(true);
  const out = {};
  for (const wid of ['usp','glock','deagle']) {
    d.equip(wid); d.run(70);
    const gq = vm.gunPivot.quaternion;
    const toCam = (o, p) => { const v = new T.Vector3(); o.localToWorld(v.set(p[0],p[1],p[2])); v.applyMatrix4(cam.matrixWorldInverse); return v; };
    const toNdc = (v) => { const q = v.clone().applyMatrix4(cam.projectionMatrix); return [+(q.x*0.5+0.5).toFixed(3), +(-q.y*0.5+0.5).toFixed(3), +q.z.toFixed(3)]; };
    const wr = toCam(vm.armR.wrist, [0,0,0]), wl = toCam(vm.armL.wrist, [0,0,0]);
    const er = toCam(vm.armR.elbow, [0,0,0]), el = toCam(vm.armL.elbow, [0,0,0]);
    // 枪身中心线（武器局部原点在相机空间）
    const pivot = toCam(vm.gunPivot, [0,0,0]);
    out[wid] = {
      // 腕到枪中心线的横向距离（相机空间 x 方向）
      wristR_cam: wr.toArray().map(x=>+x.toFixed(3)),
      wristL_cam: wl.toArray().map(x=>+x.toFixed(3)),
      elbowR_cam: er.toArray().map(x=>+x.toFixed(3)),
      elbowL_cam: el.toArray().map(x=>+x.toFixed(3)),
      // 屏幕坐标（0..1）
      wristR_ndc: toNdc(wr), wristL_ndc: toNdc(wl),
      elbowR_ndc: toNdc(er), elbowL_ndc: toNdc(el),
      // 两肘在屏幕上的水平间距
      elbowGapScreen: +Math.abs(toNdc(er)[0] - toNdc(el)[0]).toFixed(3),
      // 腕到枪轴的横向距离（相机空间）
      wristR_offAxis: +Math.abs(wr.x).toFixed(3),
      wristL_offAxis: +Math.abs(wl.x).toFixed(3),
      elbowR_offAxis: +Math.abs(er.x).toFixed(3),
      elbowL_offAxis: +Math.abs(el.x).toFixed(3),
    };
  }
  return out;
})()""".replace("__DBG__", D)

r = await page.evaluate(js)
print(json.dumps(r, ensure_ascii=False, indent=1))
