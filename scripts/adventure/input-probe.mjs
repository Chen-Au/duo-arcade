// input.js 浏览器级验证（不依赖 shell/render）：死区、径向归一化、世界方向、边缘、震动、热插拔、双柄/LAN 单柄、键盘备用、菜单重复。
//   node scripts/adventure/input-probe.mjs
import { launchEdge, openContext, startTestServer, Checks, BUTTON } from './browser.mjs';
import { installVirtualGamepads } from './virtual-gamepad.mjs';

const checks = new Checks('input-probe');
let server, browser;

const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;

async function setupPage(context, gamepads = 2, opts = {}) {
  const page = await context.newPage();
  const pads = await installVirtualGamepads(page, { count: gamepads });
  await page.goto(`${server.baseUrl}/api/health`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async (options) => {
    const mod = await import('/adventure/input.js');
    window.__mod = mod;
    window.__fakeNow = 1000;
    const input = mod.createInputManager({
      mode: options.mode || 'local',
      mySlot: options.mySlot || 0,
      gameplayEnabled: true,
      autoPoll: false,
      keyboard: options.keyboard !== false,
      mouse: false,
      now: () => window.__fakeNow,
      rumbleMinIntervalMs: 45,
    });
    window.__input = input;
    window.__menuEvents = [];
    input.onMenu((m) => window.__menuEvents.push(JSON.parse(JSON.stringify(m))));
    input.update();
  }, opts);
  return { page, pads };
}

async function step(page, slot = 0) {
  return page.evaluate((s) => {
    window.__input.update();
    return window.__input.getGameplay(s);
  }, slot);
}

try {
  server = await startTestServer({ port: 0 });
  browser = await launchEdge();
  const context = await openContext(browser, { width: 1280, height: 720 });
  const { page, pads } = await setupPage(context, 2, { mode: 'local' });
  await pads.waitReady();

  const modInfo = await page.evaluate(() => ({
    buttons: window.__mod.STANDARD_BUTTONS,
    deadzone: window.__mod.DEADZONE,
    presets: Object.keys(window.__mod.RUMBLE_PRESETS || {}),
    world0: window.__mod.worldMoveFromLocal(0, 1, 0),
    world90: window.__mod.worldMoveFromLocal(0, 1, Math.PI / 2),
    worldRight: window.__mod.worldMoveFromLocal(1, 0, 0),
  }));
  checks.check('输入管理器模块可导入，标准按钮映射含全部键位',
    modInfo.buttons.cross === 0 && modInfo.buttons.circle === 1 && modInfo.buttons.square === 2 &&
    modInfo.buttons.triangle === 3 && modInfo.buttons.l1 === 4 && modInfo.buttons.r1 === 5 &&
    modInfo.buttons.options === 9 && modInfo.buttons.r3 === 11 && modInfo.buttons.dpadUp === 12 &&
    modInfo.buttons.dpadRight === 15 && modInfo.buttons.touchpad === 17, JSON.stringify(modInfo.buttons));
  checks.check('死区口径：左 0.20 / 右 0.18（brief 允许 0.18–0.22 / 0.16–0.20）',
    modInfo.deadzone.left >= 0.18 && modInfo.deadzone.left <= 0.22 && modInfo.deadzone.right >= 0.16 && modInfo.deadzone.right <= 0.2,
    JSON.stringify(modInfo.deadzone));
  checks.check('世界方向：yaw=0 前进=+X；yaw=90° 前进=+Z；右移=+Z(yaw=0)',
    near(modInfo.world0.x, 1) && near(modInfo.world0.z, 0) && near(modInfo.world90.x, 0) && near(modInfo.world90.z, 1) &&
    near(modInfo.worldRight.x, 0) && near(modInfo.worldRight.z, 1),
    JSON.stringify({ w0: modInfo.world0, w90: modInfo.world90, wr: modInfo.worldRight }));

  const initial = await page.evaluate(() => {
    const g = window.__input.getGameplay(0);
    const g1 = window.__input.getGameplay(1);
    return { count: window.__input.getConnectedCount(), g, g1 };
  });
  checks.check('两个虚拟手柄被识别（connectedCount=2，P1/P2 各接一个）',
    initial.count === 2 && initial.g.connectedGamepad === true && initial.g1.connectedGamepad === true,
    `count=${initial.count} g0=${initial.g.connectedGamepad} g1=${initial.g1.connectedGamepad}`);
  checks.check('无输入时移动/相机为零', initial.g.moveX === 0 && initial.g.moveY === 0 && initial.g.cameraX === 0 && initial.g.cameraY === 0);

  // ---- 左摇杆径向死区 + 边缘归一化 + 轴方向 ----
  await pads.setStick(0, 0.14, 0); // 幅度 0.14 < 0.2
  let g = await step(page, 0);
  checks.check('左摇杆 0.14（死区内）不产生移动', g.moveX === 0 && g.moveY === 0, `moveX=${g.moveX} moveY=${g.moveY}`);
  await pads.setStick(0, 0.5, 0);
  g = await step(page, 0);
  checks.check('左摇杆 0.5 右：moveX 归一化为 (0.5-0.2)/0.8≈0.375、moveY=0',
    near(g.moveX, 0.375) && near(g.moveY, 0), `moveX=${g.moveX} moveY=${g.moveY}`);
  await pads.setStick(0, 0, -1);
  g = await step(page, 0);
  checks.check('左摇杆上（raw y=-1）→ moveY=+1（前进为正）', near(g.moveY, 1) && near(g.moveX, 0), `moveX=${g.moveX} moveY=${g.moveY}`);
  // 径向：45° 时两个轴分量各自归一化，模长仍为 1（方向不变）
  await pads.setStick(0, 0.7071, -0.7071);
  g = await step(page, 0);
  const mag = Math.hypot(g.moveX, g.moveY);
  checks.check('左摇杆 45°：径向归一化后模长=1 且方向保持', near(mag, 1, 0.03) && g.moveX > 0 && g.moveY > 0,
    `moveX=${g.moveX.toFixed(3)} moveY=${g.moveY.toFixed(3)} mag=${mag.toFixed(3)}`);
  await pads.reset(0);
  g = await step(page, 0);
  checks.check('松杆后移动归零', g.moveX === 0 && g.moveY === 0);

  // ---- 右摇杆死区 ----
  await pads.setCamera(0, 0.15, 0);
  g = await step(page, 0);
  checks.check('右摇杆 0.15（死区 0.18 内）不转相机', g.cameraX === 0 && g.cameraY === 0, `cameraX=${g.cameraX}`);
  await pads.setCamera(0, 0.59, 0);
  g = await step(page, 0);
  checks.check('右摇杆 0.59 → cameraX=(0.59-0.18)/0.82≈0.5', near(g.cameraX, 0.5), `cameraX=${g.cameraX}`);
  await pads.reset(0);
  await step(page, 0);

  // ---- 按钮边缘（✕ 跳）----
  await pads.press(0, BUTTON.CROSS);
  g = await page.evaluate(() => { window.__input.update(); return window.__input.getGameplay(0); });
  checks.check('✕ 按下：jumpPressed=true 且 jumpHeld=true', g.jumpPressed === true && g.jumpHeld === true);
  const gRepeat = await page.evaluate(() => window.__input.getGameplay(0));
  checks.check('同一按下不会被第二次读取重复触发（jumpPressed=false，jumpHeld 仍 true）', gRepeat.jumpPressed === false && gRepeat.jumpHeld === true);
  await pads.release(0, BUTTON.CROSS);
  g = await page.evaluate(() => { window.__input.update(); return window.__input.getGameplay(0); });
  checks.check('✕ 松开：jumpReleased=true，jumpHeld=false', g.jumpReleased === true && g.jumpHeld === false);

  // ---- 能力/切换/互动/暂停/镜头回正 —— 用 P2 的虚拟手柄测 P2 ----
  await pads.press(1, BUTTON.SQUARE);
  let g1 = await page.evaluate(() => { window.__input.update(); return window.__input.getGameplay(1); });
  checks.check('P2 手柄 □ → abilityPressed=true（且不影响 P1 手柄）', g1.abilityPressed === true);
  await pads.release(1, BUTTON.SQUARE);
  await page.evaluate(() => { window.__input.update(); window.__input.getGameplay(1); });

  await pads.press(1, BUTTON.L1);
  await pads.press(1, BUTTON.SQUARE);
  g1 = await page.evaluate(() => { window.__input.update(); return window.__input.getGameplay(1); });
  checks.check('P2 L1+□ → selfModifier=true、selfAbilityPressed=true、abilityPressed=true',
    g1.selfModifier === true && g1.selfAbilityPressed === true && g1.abilityPressed === true,
    JSON.stringify({ self: g1.selfModifier, sa: g1.selfAbilityPressed, ab: g1.abilityPressed }));
  await pads.release(1, BUTTON.SQUARE);
  await pads.release(1, BUTTON.L1);
  await page.evaluate(() => { window.__input.update(); window.__input.getGameplay(1); });

  for (const [btn, field, label] of [
    [BUTTON.TRIANGLE, 'cyclePressed', '△ 切换物性'],
    [BUTTON.CIRCLE, 'interactPressed', '○ 互动'],
    [BUTTON.OPTIONS, 'pausePressed', 'Options 暂停'],
    [BUTTON.R3, 'cameraResetPressed', 'R3 回正'],
  ]) {
    await pads.press(0, btn);
    g = await page.evaluate(() => { window.__input.update(); return window.__input.getGameplay(0); });
    const ok = g[field] === true;
    await pads.release(0, btn);
    await page.evaluate(() => { window.__input.update(); window.__input.getGameplay(0); });
    checks.check(`${label} → ${field}=true`, ok, `got ${g[field]}`);
  }

  // ---- 摇杆死区 + 两个手柄互不干扰：P2 移动 P1 不动 ----
  await pads.setStick(1, 0, -1);
  const both = await page.evaluate(() => {
    window.__input.update();
    return [window.__input.getGameplay(0), window.__input.getGameplay(1)];
  });
  checks.check('P2 摇杆上推：P1 moveY=0，P2 moveY=+1（双柄独立）',
    both[0].moveY === 0 && near(both[1].moveY, 1), `P1=${both[0].moveY} P2=${both[1].moveY}`);
  await pads.reset(1);
  await page.evaluate(() => { window.__input.update(); window.__input.getGameplay(0); window.__input.getGameplay(1); });

  // ---- 震动 ----
  // 注意：本用例的 now() 走 __fakeNow；真实时间流逝不影响节流，需手动推进 __fakeNow。
  await pads.clearVibration();
  await page.evaluate(() => { window.__input.rumble(0, { strong: 0.6, weak: 0.3, ms: 90 }); });
  await page.waitForTimeout(60);
  let vib = await pads.getVibration(0);
  const v0 = vib.at(-1);
  checks.check('rumble(0) 调用 vibrationActuator.playEffect（dual-rumble，强 0.6/弱 0.3/90ms）',
    v0 && v0.type === 'dual-rumble' && near(v0.strongMagnitude, 0.6) && near(v0.weakMagnitude, 0.3) && v0.duration === 90,
    JSON.stringify(v0 && { type: v0.type, s: v0.strongMagnitude, w: v0.weakMagnitude, d: v0.duration }));
  const throttled = await page.evaluate(() => window.__input.rumble(0, { strong: 0.2, weak: 0.2, ms: 50 }));
  checks.check('震动节流：45ms 内重复调用被抑制（不重复触发）', throttled === false, `returned=${throttled}`);
  await page.evaluate(() => { window.__fakeNow += 100; window.__input.rumble(0, { strong: 0.2, weak: 0.2, ms: 50 }); });
  await page.waitForTimeout(60);
  vib = await pads.getVibration(0);
  checks.check('节流窗口后可再次震动', vib.length === 2, `records=${vib.length}`);
  checks.check('震动记录未落到 P2 手柄（slot 0 专属）', (await pads.getVibration(1)).length === 0);
  await page.evaluate(() => { window.__input.rumble(0, { strong: 0, weak: 0 }); });

  // ---- 菜单：confirm/back/pause/方向 + onMenu + 长按重复 ----
  // 清掉游戏态期间累积的菜单边沿（真实壳层在进入菜单时也会 flush / 重新启用 nav）
  await page.evaluate(() => { window.__input.flushMenus(); window.__menuEvents.length = 0; });
  await pads.press(0, BUTTON.CROSS);
  await page.evaluate(() => { window.__fakeNow += 16; window.__input.update(); });
  await pads.release(0, BUTTON.CROSS);
  await page.evaluate(() => { window.__fakeNow += 16; window.__input.update(); });
  let menu = await page.evaluate(() => window.__input.getMenu());
  checks.check('菜单 ✕ → confirm=true（onMenu 也收到）', menu.confirm === true, JSON.stringify(menu));
  await pads.press(0, BUTTON.DOWN);
  await page.evaluate(() => { window.__fakeNow += 16; window.__input.update(); });
  menu = await page.evaluate(() => window.__input.getMenu());
  const downEdge = menu.down === true;
  await page.evaluate(() => { window.__fakeNow += 100; window.__input.update(); });
  const menuEarly = await page.evaluate(() => window.__input.getMenu());
  await page.evaluate(() => { window.__fakeNow += 400; window.__input.update(); });
  const menuLate = await page.evaluate(() => window.__input.getMenu());
  await pads.release(0, BUTTON.DOWN);
  await page.evaluate(() => { window.__fakeNow += 16; window.__input.update(); window.__input.getMenu(); });
  checks.check('菜单方向键：首次按下触发一次（down=true）', downEdge === true, `down=${downEdge}`);
  checks.check('菜单长按重复：100ms 未重复，超过 350ms 延迟后 repeat=true',
    menuEarly.repeat === false && menuLate.repeat === true, `early=${menuEarly.repeat} late=${menuLate.repeat}`);
  const menuEvents = await page.evaluate(() => window.__menuEvents.filter((m) => m.down || m.confirm).length);
  checks.check('onMenu 事件流收到菜单输入（nav.js 使用）', menuEvents >= 2, `events=${menuEvents}`);

  // ---- 热插拔（local）----
  // 新规则：只剩 1 只手柄时自动进入「单手柄 + 键盘」——唯一手柄给 P2，P1 用键盘/鼠标。
  await pads.disconnect(1);
  const hot = await page.evaluate(() => {
    window.__input.update();
    return { count: window.__input.getConnectedCount(), g0: window.__input.getGameplay(0), g1: window.__input.getGameplay(1) };
  });
  checks.check('第二只手柄拔掉（剩 1 只）：connectedCount→1，唯一手柄自动改分配给 P2，P1 不再连接手柄',
    hot.count === 1 && hot.g1.connectedGamepad === true && hot.g0.connectedGamepad === false,
    `count=${hot.count} p1Pad=${hot.g0.connectedGamepad} p2Pad=${hot.g1.connectedGamepad}`);
  await pads.connect(1);
  await page.waitForTimeout(60);
  const hot2 = await page.evaluate(() => {
    window.__input.update();
    return { count: window.__input.getConnectedCount(), g0: window.__input.getGameplay(0), g1: window.__input.getGameplay(1) };
  });
  checks.check('第二只手柄插回：connectedCount→2，恢复 手柄1→P1、手柄2→P2',
    hot2.count === 2 && hot2.g1.connectedGamepad === true && hot2.g0.connectedGamepad === true,
    `count=${hot2.count} p1Pad=${hot2.g0.connectedGamepad} p2Pad=${hot2.g1.connectedGamepad}`);
  await page.close();

  // ---- LAN 模式：单手柄只控本机 slot；对方 slot 恒为 0；不可震动对方 ----
  const { page: lanPage, pads: lanPads } = await setupPage(context, 1, { mode: 'lan', mySlot: 0 });
  await lanPads.setStick(0, 0, -1);
  await lanPads.press(0, BUTTON.CROSS);
  const lanG = await lanPage.evaluate(() => {
    window.__input.update();
    return { mine: window.__input.getGameplay(0), other: window.__input.getGameplay(1), count: window.__input.getConnectedCount() };
  });
  checks.check('LAN 单手柄：本机 slot 0 可操作（move/jump），slot 1 恒为 0 且 enabled=false',
    near(lanG.mine.moveY, 1) && lanG.mine.jumpPressed === true && lanG.other.enabled === false && lanG.other.moveY === 0,
    JSON.stringify({ mine: lanG.mine.moveY, jump: lanG.mine.jumpPressed, otherEnabled: lanG.other.enabled }));
  const lanRumble = await lanPage.evaluate(() => ({
    other: window.__input.rumble(1, { strong: 0.5, weak: 0.5, ms: 60 }),
    mine: window.__input.rumble(0, { strong: 0.5, weak: 0.5, ms: 60 }),
  }));
  checks.check('LAN：对方 slot 的 rumble 被忽略，本机 slot 可震动', lanRumble.other === false && lanRumble.mine === true, JSON.stringify(lanRumble));
  await lanPage.close();

  // ---- LAN 客人（mySlot=1）：手柄仍映射本机，但 slot 1 ----
  const { page: guestPage, pads: guestPads } = await setupPage(context, 1, { mode: 'lan', mySlot: 1 });
  await guestPads.setStick(0, 0, -1);
  const guestG = await guestPage.evaluate(() => {
    window.__input.update();
    return { g0: window.__input.getGameplay(0), g1: window.__input.getGameplay(1) };
  });
  checks.check('LAN 客人（mySlot=1）：自己的手柄控制 slot 1，不控制 slot 0',
    guestG.g1.enabled === true && near(guestG.g1.moveY, 1) && guestG.g0.enabled === false && guestG.g0.moveY === 0,
    JSON.stringify({ g0: guestG.g0.moveY, g1: guestG.g1.moveY }));

  // ---- 键盘备用（本地 P1） ----
  const kbPage = await context.newPage();
  await kbPage.goto(`${server.baseUrl}/api/health`, { waitUntil: 'domcontentloaded' });
  await kbPage.evaluate(async () => {
    const mod = await import('/adventure/input.js');
    const input = mod.createInputManager({ mode: 'local', gameplayEnabled: true, autoPoll: false, keyboard: true, mouse: false });
    window.__input = input;
    input.update();
  });
  await kbPage.keyboard.down('KeyD');
  await kbPage.keyboard.down('Space');
  let kbG = await kbPage.evaluate(() => { window.__input.update(); return window.__input.getGameplay(0); });
  checks.check('键盘备用：D → moveX>0，Space → jumpPressed=true（P1）',
    kbG.moveX > 0 && kbG.jumpPressed === true, JSON.stringify({ moveX: kbG.moveX, jump: kbG.jumpPressed, kb: kbG.usingKeyboard }));
  await kbPage.keyboard.up('Space');
  await kbPage.keyboard.up('KeyD');
  await kbPage.evaluate(() => { window.__input.update(); window.__input.getGameplay(0); });
  // 按键状态按帧轮询：真实按住（跨过至少一次 update）才有边沿；down → update → up。
  await kbPage.keyboard.down('ShiftLeft');
  await kbPage.keyboard.down('KeyE');
  kbG = await kbPage.evaluate(() => { window.__input.update(); return window.__input.getGameplay(0); });
  await kbPage.keyboard.up('KeyE');
  await kbPage.keyboard.up('ShiftLeft');
  checks.check('键盘备用：Shift+E → selfAbilityPressed=true', kbG.selfAbilityPressed === true,
    JSON.stringify({ self: kbG.selfAbilityPressed, ab: kbG.abilityPressed, shift: kbG.selfModifier }));
  await kbPage.close();

  checks.save({ module: { deadzone: modInfo.deadzone, buttons: modInfo.buttons } });
  await browser.close();
  await server.stop();
  if (checks.failed > 0) process.exitCode = 1;
} catch (err) {
  checks.check('input-probe 无异常', false, err?.stack || String(err));
  checks.save({ error: String(err?.stack || err) });
  try { await browser?.close(); } catch { /* ignore */ }
  try { await server?.stop(); } catch { /* ignore */ }
  process.exitCode = 1;
}
