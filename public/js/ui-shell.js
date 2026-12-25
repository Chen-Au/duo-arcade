// 双人电玩街 · 纯视觉增强（不参与业务逻辑、不拦截事件）
// 1) 二维码面板开合时同步按钮文案 / aria-expanded
// 2) 选台按钮的 aria-pressed 跟随 .is-selected
// 3) 首屏主视觉的轻微指针视差（仅精细指针 + 非减少动态）
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // ---- 1) QR panel ----
  const qrPanel = $('#qr-panel');
  const qrTopBtn = $('[data-action="toggle-qr"][aria-controls="qr-panel"]');
  const qrTopText = qrTopBtn ? $('.chip-btn__txt', qrTopBtn) : null;
  const syncQr = () => {
    if (!qrPanel) return;
    const open = !qrPanel.hidden;
    $$('[data-action="toggle-qr"]').forEach((btn) => {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    if (qrTopText) qrTopText.textContent = open ? '收起二维码' : '亮出二维码';
    if (qrTopBtn) qrTopBtn.classList.toggle('is-open', open);
  };
  if (qrPanel) {
    syncQr();
    new MutationObserver(syncQr).observe(qrPanel, { attributes: true, attributeFilter: ['hidden'] });
  }

  // ---- 2) lobby machine selection aria ----
  const lobbyGames = $('#lobby-games');
  const syncPicks = () => {
    if (!lobbyGames) return;
    $$('[data-action="select-game"]', lobbyGames).forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.classList.contains('is-selected') ? 'true' : 'false');
    });
  };
  if (lobbyGames) {
    syncPicks();
    new MutationObserver(syncPicks).observe(lobbyGames, {
      attributes: true,
      attributeFilter: ['class'],
      subtree: true,
    });
  }

  // ---- 3) hero pointer parallax ----
  const hero = $('.hero');
  const art = $('.hero__art');
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const resetArt = () => {
    if (!art) return;
    art.style.setProperty('--px', '0');
    art.style.setProperty('--py', '0');
  };
  if (hero && art) {
    hero.addEventListener(
      'pointermove',
      (e) => {
        if (reduceMotion.matches || !finePointer.matches) return;
        const r = art.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const x = Math.max(-1, Math.min(1, (e.clientX - r.left) / r.width - 0.5)) * 2;
        const y = Math.max(-1, Math.min(1, (e.clientY - r.top) / r.height - 0.5)) * 2;
        art.style.setProperty('--px', x.toFixed(3));
        art.style.setProperty('--py', y.toFixed(3));
      },
      { passive: true }
    );
    hero.addEventListener('pointerleave', resetArt, { passive: true });
  }
})();
