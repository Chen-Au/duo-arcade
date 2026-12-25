// 电玩街首页 · 手柄直达「冒险剧场」：在首页接上手柄后按 OPTIONS / MENU（标准映射 button 9），
// 直接打开 /adventure/ 的 3D 双人冒险。只监听首页，不影响 2D 大厅/游戏/弹层。
// 不依赖 app.js；轮询 Gamepad API，避免对旧代码做侵入式修改。
(() => {
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return;
  const OVERLAY_IDS = ['modal', 'prelude', 'result-layer', 'qr-panel', 'screen-game'];
  let prevPressed = false;
  let navigating = false;
  function blockedByOverlay() {
    return OVERLAY_IDS.some((id) => {
      const el = document.getElementById(id);
      return el && !el.hidden && getComputedStyle(el).display !== 'none';
    });
  }
  function poll() {
    if (navigating) return;
    let pressed = false;
    try {
      const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()) : [];
      pressed = pads.some((p) => p && p.connected !== false && p.buttons && p.buttons[9] && p.buttons[9].pressed);
    } catch {
      pressed = false;
    }
    if (pressed && !prevPressed) {
      const onHome = document.body && document.body.dataset.screen === 'home';
      if (onHome && !blockedByOverlay()) {
        navigating = true;
        try { window.location.href = '/adventure/'; return; } catch { navigating = false; }
      }
    }
    prevPressed = pressed;
    setTimeout(poll, 80);
  }
  setTimeout(poll, 300);
})();
