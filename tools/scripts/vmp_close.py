import json
D = "window.__dbg"
await page.evaluate(f"{D}.equip('usp'); {D}.run(70)")
# 左手腕/掌心在相机空间约 (0.03, -0.22, -0.56)；从左前下方贴近看
for name, args in [
    ("lh_close_a", "(-0.12, -0.16, -0.44, 0.03, -0.22, -0.56, 24)"),
    ("lh_close_b", "(0.02, -0.42, -0.50, 0.03, -0.22, -0.56, 24)"),
    ("rh_close_a", "(0.30, -0.10, -0.50, 0.13, -0.17, -0.56, 24)"),
    ("rh_close_b", "(0.14, -0.40, -0.50, 0.13, -0.17, -0.56, 24)"),
]:
    await page.evaluate(f"{D}.ext{args}")
    await page.wait_for_timeout(120)
    await shot(name)
