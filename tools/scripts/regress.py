import json
errs = []
page.on("pageerror", lambda e: errs.append(f"[pageerror] {e}"))
page.on("console", lambda m: errs.append(f"[{m.type}] {m.text}") if m.type == "error" else None)
for i in range(200):
    if await page.evaluate("!!(window.__game && window.__game.hud && window.__game.match)"): break
    await page.wait_for_timeout(300)
else:
    raise SystemExit("game/hud 未就绪")
await page.evaluate("window.__stopLoop = true")
await page.evaluate("window.__game.startGame('classic')")
r = await page.evaluate("""(async () => {
  const g = window.__game;
  const M = g.match;
  const log = [];
  const t0 = performance.now();
  let frames = 0, kills = 0, plants = 0, defuses = 0, explosions = 0, rounds = 0, lastRound = -1;
  // 收集事件
  const seen = {};
  for (const name of ['kill', 'plant', 'defuse', 'explode', 'roundEnd', 'roundStart', 'pickup', 'bombPlanted', 'bombDefused', 'bombExploded']) {
    try { g.bus.on(name, () => { seen[name] = (seen[name] || 0) + 1; }); } catch (e) {}
  }
  for (let i = 0; i < 60 * 240; i++) {
    g.step(1);
    frames++;
    if (M.round !== lastRound) { lastRound = M.round; rounds++; }
    if (M.matchEnded) break;
  }
  const ms = performance.now() - t0;
  const actors = (g.actors || []).map((a) => ({ name: a.name, team: a.team, kills: a.kills, deaths: a.deaths, dmg: Math.round(a.damageTotal || 0) }));
  return {
    frames, ms: Math.round(ms), msPerFrame: +(ms / frames).toFixed(4),
    rounds: M.round, matchEnded: !!M.matchEnded, winner: M.winner || null,
    scoreT: M.scoreT, scoreCT: M.scoreCT,
    events: seen,
    actors,
    vmWeapon: g.vm ? g.vm.currentId : null,
    vmNaN: g.vm ? [g.vm.armR, g.vm.armL].some((arm) => arm.root.traverse((o) => ![o.quaternion.x, o.quaternion.y, o.quaternion.z, o.quaternion.w, o.position.x, o.position.y, o.position.z].every(Number.isFinite))) : null,
  };
})()""")
print(json.dumps(r, ensure_ascii=False, indent=1))
print("ERRORS:", len(errs))
for e in errs[:10]: print(" ", e)
