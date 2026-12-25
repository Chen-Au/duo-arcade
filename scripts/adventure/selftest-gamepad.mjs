// 虚拟手柄工具自检（不依赖 /adventure/ 页面）：
//   node scripts/adventure/selftest-gamepad.mjs
// 验证：两个独立 standard 手柄、按钮边缘/模拟量、摇杆、震动调用记录、热插拔事件、
//      WebGL2（SwiftShader）可用、navigator.getGamepads 覆盖不破坏真实属性。
import { launchEdge, Checks, RESULTS_DIR } from './browser.mjs';
import { installVirtualGamepads, BUTTON } from './virtual-gamepad.mjs';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>QA gamepad selftest</title></head>
<body><h1 id="title">virtual gamepad selftest</h1>
<script>
window.__gpEvents = [];
for (const type of ['gamepadconnected', 'gamepaddisconnected']) {
  window.addEventListener(type, (e) => {
    window.__gpEvents.push({ type, index: e.gamepad ? e.gamepad.index : -1, id: e.gamepad ? e.gamepad.id : '' });
  });
}
// 模拟一个每帧 poll 的消费者（与 input.js 预期一致）
window.__poll = { calls: 0, last: null };
setInterval(() => {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  window.__poll.calls += 1;
  window.__poll.last = Array.from(pads).map((p) => (p ? { index: p.index, axes: p.axes.slice(), b0: p.buttons[0]?.pressed, b2: p.buttons[2]?.pressed } : null));
}, 16);
</script></body></html>`;

const checks = new Checks('selftest-gamepad');
const browser = await launchEdge();
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  const pads = await installVirtualGamepads(page, { count: 2 });
  await page.goto('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE), { waitUntil: 'load' });
  await pads.waitReady();
  await page.waitForTimeout(150);

  const initial = await page.evaluate(() => {
    const list = navigator.getGamepads();
    return {
      isArrayLike: list.length === 4,
      length: list.length,
      items: Array.from(list).map((p) => (p ? {
        index: p.index, id: p.id, mapping: p.mapping, connected: p.connected,
        axes: p.axes.slice(), buttonCount: p.buttons.length,
        hasVibration: Boolean(p.vibrationActuator && typeof p.vibrationActuator.playEffect === 'function'),
      } : null)),
      events: window.__gpEvents.slice(),
      dispatched: window.__QA_GAMEPADS__.getState().eventsEmitted,
    };
  });
  checks.check('navigator.getGamepads() 返回长度 4 的 GamepadList', initial.isArrayLike, `length=${initial.length}`);
  checks.check('两个手柄各自独立（index 0/1，mapping=standard）',
    initial.items[0]?.index === 0 && initial.items[1]?.index === 1 &&
    initial.items[0]?.mapping === 'standard' && initial.items[1]?.mapping === 'standard' &&
    initial.items[2] === null && initial.items[3] === null,
    JSON.stringify(initial.items.map((p) => (p ? `${p.index}:${p.id}` : null))));
  checks.check('按钮数组 >=17（含 touchpad 扩展位 17）', initial.items[0]?.buttonCount >= 18, `buttons=${initial.items[0]?.buttonCount}`);
  checks.check('vibrationActuator.playEffect 可用', initial.items[0]?.hasVibration && initial.items[1]?.hasVibration);
  checks.check('gamepadconnected 事件已派发（2 个）', initial.events.length === 2 && initial.events.every((e) => e.type === 'gamepadconnected'),
    JSON.stringify(initial.events.map((e) => `${e.type}#${e.index}`)));

  await page.waitForTimeout(80);
  const polled = await page.evaluate(() => window.__poll.calls);
  checks.check('页面轮询消费者在正常读取', polled > 2, `polls=${polled}`);

  // 按钮边缘：按下 -> pressed true / value 1；松开归零；两个手柄互不影响
  await pads.press(0, BUTTON.CROSS);
  await pads.wait(90);
  const pressed = await page.evaluate(() => {
    const ps = Array.from(navigator.getGamepads());
    return {
      p0: { b0: ps[0].buttons[0], b2: ps[0].buttons[2] },
      p1: { b0: ps[1].buttons[0] },
      poll: window.__poll.last,
    };
  });
  checks.check('press(0, ✕) 后 buttons[0].pressed=true / value=1',
    pressed.p0.b0.pressed === true && pressed.p0.b0.value === 1 && pressed.poll[0]?.b0 === true, JSON.stringify(pressed.p0.b0));
  checks.check('手柄 1 不受手柄 0 按键影响', pressed.p1.b0.pressed === false && pressed.poll[1]?.b0 === false);
  await pads.release(0, BUTTON.CROSS);
  await pads.wait(90);
  const released = await page.evaluate(() => {
    const ps = Array.from(navigator.getGamepads());
    return { b0: ps[0].buttons[0], poll: window.__poll.last[0] };
  });
  checks.check('release 后按钮归零', released.b0.pressed === false && released.b0.value === 0 && released.poll.b0 === false);

  // 组合键 L1+□（P2 强制给自己），验证双按钮同时按下
  await pads.press(0, BUTTON.L1);
  await pads.tap(0, BUTTON.SQUARE, 60, 20);
  const combo = await page.evaluate(() => {
    const p = navigator.getGamepads()[0];
    return { l1: p.buttons[4].pressed, square: p.buttons[2].pressed };
  });
  await pads.release(0, BUTTON.L1);
  checks.check('组合键（L1+□）可同时按下/依次释放', combo.l1 === true && combo.square === false, JSON.stringify(combo));

  // 摇杆：模拟量 + 越界钳制 + 两个手柄独立
  await pads.setStick(0, 0.55, -0.35);
  await pads.setCamera(0, 0.9, 0.1);
  await pads.setStick(1, 2.5, -3);
  await pads.wait(60);
  const axes = await page.evaluate(() => Array.from(navigator.getGamepads()).map((p) => (p ? p.axes.slice() : null)));
  checks.check('左/右摇杆 axes[0..3] 正确写入', axes[0][0] === 0.55 && axes[0][1] === -0.35 && axes[0][2] === 0.9 && axes[0][3] === 0.1,
    JSON.stringify(axes[0]));
  checks.check('摇杆越界被钳制到 [-1,1]', axes[1][0] === 1 && axes[1][1] === -1, JSON.stringify(axes[1]));
  await pads.reset(0);
  await pads.reset(1);

  // 扳机模拟量
  await pads.setTrigger(0, BUTTON.R2, 0.3);
  await pads.wait(40);
  const trigLow = await page.evaluate(() => navigator.getGamepads()[0].buttons[7]);
  await pads.setTrigger(0, BUTTON.R2, 0.8);
  await pads.wait(40);
  const trigHigh = await page.evaluate(() => navigator.getGamepads()[0].buttons[7]);
  checks.check('扳机模拟量：0.3 → pressed=false/value=0.3；0.8 → pressed=true/value=0.8',
    trigLow.pressed === false && trigLow.value === 0.3 && trigHigh.pressed === true && trigHigh.value === 0.8,
    `${JSON.stringify(trigLow)} / ${JSON.stringify(trigHigh)}`);
  await pads.reset(0);

  // 震动记录
  await page.evaluate(async () => {
    const p = navigator.getGamepads()[0];
    await p.vibrationActuator.playEffect('dual-rumble', { strongMagnitude: 0.6, weakMagnitude: 0.25, duration: 90, startDelay: 0 });
    await navigator.getGamepads()[1].vibrationActuator.playEffect('dual-rumble', { strongMagnitude: 0.1, weakMagnitude: 0.05, duration: 40 });
  });
  const vib = await pads.getVibration();
  checks.check('震动调用被记录（type/强弱/时长/手柄号）',
    vib.length === 2 && vib[0].type === 'dual-rumble' && vib[0].strongMagnitude === 0.6 &&
    vib[0].weakMagnitude === 0.25 && vib[0].duration === 90 && vib[0].index === 0 && vib[1].index === 1,
    JSON.stringify(vib.map((v) => ({ i: v.index, s: v.strongMagnitude, w: v.weakMagnitude, d: v.duration }))));
  await pads.clearVibration();
  checks.check('clearVibration 清空记录', (await pads.getVibration()).length === 0);

  // 热插拔
  await pads.disconnect(1);
  await pads.wait(120);
  const afterDisc = await page.evaluate(() => ({
    list: Array.from(navigator.getGamepads()).map((p) => (p ? p.index : null)),
    events: window.__gpEvents.slice(),
    poll: window.__poll.last,
  }));
  checks.check('disconnect(1) 后 getGamepads()[1]=null 并派发 gamepaddisconnected',
    afterDisc.list[1] === null && afterDisc.list[0] === 0 && afterDisc.events.some((e) => e.type === 'gamepaddisconnected' && e.index === 1),
    JSON.stringify(afterDisc.events.map((e) => `${e.type}#${e.index}`)));
  await pads.connect(1);
  await pads.wait(120);
  const afterConn = await page.evaluate(() => ({
    ids: Array.from(navigator.getGamepads()).map((p) => (p ? p.id : null)),
    events: window.__gpEvents.slice(),
  }));
  checks.check('connect(1) 后手柄恢复且再次派发 gamepadconnected',
    Boolean(afterConn.ids[1]) && afterConn.events.filter((e) => e.type === 'gamepadconnected' && e.index === 1).length >= 1,
    JSON.stringify(afterConn.ids));

  // 页面内 API 可直接用（不经过 Node 封装）
  const direct = await page.evaluate(() => {
    const api = window.__QA_GAMEPADS__;
    api.press(0, 1);
    const down = navigator.getGamepads()[0].buttons[1].pressed;
    api.release(0, 1);
    const up = navigator.getGamepads()[0].buttons[1].pressed;
    return { down, up, version: api.version };
  });
  checks.check('页面内 __QA_GAMEPADS__ API 可用', direct.down === true && direct.up === false, JSON.stringify(direct));

  // WebGL2 / SwiftShader
  const gl = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('webgl2');
    if (!ctx) return { webgl2: false };
    const ext = ctx.getExtension('WEBGL_debug_renderer_info');
    return {
      webgl2: true,
      vendor: ext ? ctx.getParameter(ext.UNMASKED_VENDOR_WEBGL) : ctx.getParameter(ctx.VENDOR),
      renderer: ext ? ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL) : ctx.getParameter(ctx.RENDERER),
      version: ctx.getParameter(ctx.VERSION),
    };
  });
  checks.check('Edge headless + SwiftShader 提供 WebGL2', gl.webgl2 === true, JSON.stringify(gl));
  checks.note('webgl', gl);

  // rejectVibration 选项（模拟不支持震动）
  const p2 = await context.newPage();
  const pads2 = await installVirtualGamepads(p2, { count: 1, rejectVibration: true });
  await p2.goto('data:text/html;charset=utf-8,' + encodeURIComponent('<title>reject</title><body>x</body>'));
  await pads2.waitReady();
  const rejected = await p2.evaluate(async () => {
    try {
      await navigator.getGamepads()[0].vibrationActuator.playEffect('dual-rumble', { strongMagnitude: 1, weakMagnitude: 1, duration: 10 });
      return 'resolved';
    } catch (e) { return 'rejected'; }
  });
  checks.check('震动失败安全（rejectVibration 选项）', rejected === 'rejected', rejected);
  const count1 = await p2.evaluate(() => Array.from(navigator.getGamepads()).filter(Boolean).length);
  checks.check('count:1 时仅一个手柄连接', count1 === 1, `connected=${count1}`);

  checks.save();
} catch (err) {
  checks.check('selftest 无异常', false, err?.stack || String(err));
  checks.save({ error: String(err?.stack || err) });
  process.exitCode = 1;
} finally {
  await browser.close();
}
