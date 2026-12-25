// 双人电玩街 · 长线游戏存档菜单
// ---------------------------------------------------------------------------
// 长线游戏（star-isles / neon-duo / dumpling-home）共用同一套本地存档界面。
// 服务端插件只需要在每帧 snapshot 里提供标准结构：
//
//   snapshot.save = {
//     status: 'menu' | 'playing',
//     activeSlot: 1 | 2 | 3 | null,
//     savedAt: 1735000000000 | null,
//     slots: [
//       { slot: 1, empty: false, title: '第 2 座星屿 · 雾海', subtitle: '星屑 6 / 9 · 记忆 1', detail: '自动存档', updatedAt: 1735000000000 },
//       { slot: 2, empty: true },
//       { slot: 3, empty: true },
//     ],
//   }
//
// status === 'menu' 时显示三个存档位；点击「继续」「新开」「删除」会发送：
//   { type: 'save:load', slot } / { type: 'save:new', slot } / { type: 'save:delete', slot }
// 插件需要处理这三种输入，并在处理完成后把 status 切到 'playing' 或更新 slots。
// status === 'playing' 时菜单隐藏，只在右上角保留一个「已自动存档」小标签。
import { audio } from './audio.js';

const SLOT_ORDER = [1, 2, 3];

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtTime(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  try {
    return new Date(n).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return '';
  }
}

function normalizeSlots(rawSlots) {
  const bySlot = new Map();
  if (Array.isArray(rawSlots)) {
    for (const item of rawSlots) {
      if (!item || typeof item !== 'object') continue;
      const slot = Number(item.slot);
      if (SLOT_ORDER.includes(slot)) bySlot.set(slot, item);
    }
  }
  return SLOT_ORDER.map((slot) => {
    const found = bySlot.get(slot) || { slot };
    return {
      slot,
      empty: found.empty !== false,
      title: typeof found.title === 'string' ? found.title : '',
      subtitle: typeof found.subtitle === 'string' ? found.subtitle : '',
      detail: typeof found.detail === 'string' ? found.detail : '',
      updatedAt: Number(found.updatedAt) || 0,
    };
  });
}

function click_() {
  try {
    audio.sfx('ui-click', { gain: 0.4 });
  } catch {
    /* ignore */
  }
}

// 存档主人：服务端会随快照下发 { players: [{ slot, name, id }] }（id 即浏览器持久玩家 ID）。
function normalizeIdentity(raw) {
  const list = Array.isArray(raw?.players) ? raw.players : Array.isArray(raw) ? raw : [];
  const bySlot = new Map();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const slot = Number(item.slot);
    if (slot !== 0 && slot !== 1) continue;
    bySlot.set(slot, {
      slot,
      name: typeof item.name === 'string' ? item.name.trim() : '',
      id: typeof item.id === 'string' ? item.id.trim() : typeof item.profileId === 'string' ? item.profileId.trim() : '',
    });
  }
  return [0, 1].filter((slot) => bySlot.has(slot)).map((slot) => bySlot.get(slot));
}

/**
 * @param {{
 *   stage: HTMLElement, net: { sendInput: (payload: any) => void },
 *   title: string, en?: string, tagline?: string, intro?: string,
 *   accent?: string, accent2?: string, tips?: string[], kicker?: string,
 *   saveLabel?: string,
 * }} options
 */
export function createSaveMenu(options = {}) {
  const stage = options.stage;
  if (!stage) throw new Error('createSaveMenu 需要 stage');
  const net = options.net || { sendInput() {} };
  const title = options.title || '长线冒险';
  const en = options.en || 'SAVE ROOM';
  const tagline = options.tagline || '';
  const intro = options.intro || '选一个本地存档位，接着上次的故事，或者从头开始。';
  const accent = options.accent || '#ffcb6b';
  const accent2 = options.accent2 || '#7c5cff';
  const kicker = options.kicker || 'LOCAL SAVE · 本地存档';
  const saveLabel = options.saveLabel || '本地存档';
  const tips = Array.isArray(options.tips) ? options.tips.filter(Boolean) : [];

  const root = document.createElement('div');
  root.className = 'save-menu';
  root.hidden = true;
  root.style.setProperty('--save-accent', accent);
  root.style.setProperty('--save-accent-2', accent2);
  root.innerHTML = `
    <div class="save-menu__scrim" aria-hidden="true"></div>
    <section class="save-menu__card" role="dialog" aria-modal="false" aria-labelledby="save-menu-title">
      <div class="save-menu__top">
        <p class="save-menu__kicker">${esc(kicker)} <i aria-hidden="true">✦</i> 双人共享</p>
        <p class="save-menu__tech"><span>${esc(en)}</span><b>${esc(title)}</b></p>
      </div>
      <h2 class="save-menu__title" id="save-menu-title">要把今晚，<em>续到哪一页？</em></h2>
      ${tagline ? `<p class="save-menu__tagline">${esc(tagline)}</p>` : ''}
      <p class="save-menu__intro">${esc(intro)}</p>
      <div class="save-menu__owners" hidden>
        <div class="save-menu__owners-top">
          <p class="save-menu__owners-kicker"><span>THIS SAVE BELONGS TO</span><i aria-hidden="true">·</i>这对存档的主人</p>
          <button type="button" class="save-menu__copy" data-save-action="copy-ids">复制双人 ID</button>
        </div>
        <div class="save-menu__owners-list" role="list" aria-label="存档所属玩家"></div>
        <p class="save-menu__owners-note"><i aria-hidden="true">▣</i> 双方昵称与这组玩家 ID 会跟随进度一起写进本地存档，方便日后确认这份档属于你们。</p>
      </div>
      <div class="save-menu__slots" role="list"></div>
      <div class="save-menu__confirm" hidden></div>
      <div class="save-menu__foot">
        <p class="save-menu__hint"><i aria-hidden="true">●</i> ${esc(saveLabel)}保存在开房电脑上 · 两位玩家共用同一个存档位 · 进度会自动保存</p>
        ${tips.length ? `<ul class="save-menu__tips">${tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
        <p class="save-menu__leave">想先走？随时点右上角「离开」，已保存的进度不会丢。</p>
      </div>
    </section>
  `;
  const slotsEl = root.querySelector('.save-menu__slots');
  const confirmEl = root.querySelector('.save-menu__confirm');
  const ownersEl = root.querySelector('.save-menu__owners');
  const ownersListEl = root.querySelector('.save-menu__owners-list');
  const copyIdsBtn = root.querySelector('[data-save-action="copy-ids"]');

  const pill = document.createElement('div');
  pill.className = 'save-pill';
  pill.hidden = true;
  pill.innerHTML = '<i aria-hidden="true"></i><span></span>';
  pill.style.setProperty('--save-accent', accent);
  const pillText = pill.querySelector('span');

  stage.appendChild(root);
  stage.appendChild(pill);

  let save = null;
  let pending = null;
  let lastStateKey = '';
  let copyIdsText = '';
  let copyResetTimer = 0;

  function send(type, slot) {
    click_();
    try {
      net.sendInput({ type, slot: Number(slot) });
    } catch {
      /* ignore */
    }
  }

  function slotSummary(slot) {
    if (slot.empty) return '空存档位 · 从头开始';
    return slot.subtitle || slot.detail || '已自动存档';
  }

  function renderOwners() {
    const players = normalizeIdentity(save?.identity);
    ownersEl.hidden = players.length === 0;
    if (copyResetTimer) {
      clearTimeout(copyResetTimer);
      copyResetTimer = 0;
    }
    if (copyIdsBtn) {
      copyIdsBtn.textContent = '复制双人 ID';
      copyIdsBtn.hidden = !players.some((p) => p.id);
    }
    copyIdsText = players
      .filter((p) => p.id)
      .map((p) => `P${p.slot + 1} ${p.name || '玩家' + (p.slot + 1)}：${p.id}`)
      .join('\n');
    if (!players.length) {
      ownersListEl.innerHTML = '';
      return;
    }
    ownersListEl.innerHTML = players
      .map((p) => {
        const name = p.name || `玩家${p.slot + 1}`;
        return `<div class="save-menu__owner" role="listitem">
          <span class="save-menu__owner-slot">P${p.slot + 1}</span>
          <span class="save-menu__owner-main">
            <b>${esc(name)}</b>
            <code title="${esc(p.id || '未记录 ID')}">${p.id ? esc(p.id) : 'ID 未记录'}</code>
          </span>
        </div>`;
      })
      .join('');
  }

  function copyIdsToClipboard() {
    if (!copyIdsText) return;
    click_();
    const done = (ok) => {
      if (!copyIdsBtn) return;
      copyIdsBtn.textContent = ok ? '已复制 · 双人 ID' : '复制失败，请手动选择';
      if (copyResetTimer) clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => {
        copyResetTimer = 0;
        if (copyIdsBtn) copyIdsBtn.textContent = '复制双人 ID';
      }, 1800);
    };
    const fallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = copyIdsText;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        done(ok);
      } catch {
        done(false);
      }
    };
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(copyIdsText).then(() => done(true), fallback);
      } else {
        fallback();
      }
    } catch {
      fallback();
    }
  }

  function renderSlots() {
    slotsEl.innerHTML = '';
    for (const slot of normalizeSlots(save?.slots)) {
      const active = Number(save?.activeSlot) === slot.slot;
      const item = document.createElement('article');
      item.className = `save-slot${slot.empty ? ' is-empty' : ''}${active ? ' is-active' : ''}`;
      item.dataset.slot = String(slot.slot);
      item.setAttribute('role', 'listitem');
      if (pending && pending.slot === slot.slot) {
        const action = pending.action;
        const verb = action === 'delete' ? '删除' : '覆盖';
        const tip = action === 'delete' ? '这份进度会永久消失，无法找回。' : '原先进度会被新的旅程替换。';
        item.innerHTML = `
          <div class="save-slot__num"><span>SLOT</span><b>0${slot.slot}</b></div>
          <div class="save-slot__body">
            <p class="save-slot__confirm-title">确定${verb}「${esc(slot.title || `存档 ${slot.slot}`)}」？</p>
            <p class="save-slot__confirm-tip">${tip}</p>
            <div class="save-slot__confirm-actions">
              <button type="button" class="save-slot__btn save-slot__btn--danger" data-save-action="${action === 'delete' ? 'confirm-delete' : 'confirm-overwrite'}" data-slot="${slot.slot}">确认${verb}</button>
              <button type="button" class="save-slot__btn" data-save-action="cancel" data-slot="${slot.slot}">再想想</button>
            </div>
          </div>`;
      } else if (slot.empty) {
        item.innerHTML = `
          <div class="save-slot__num"><span>SLOT</span><b>0${slot.slot}</b></div>
          <div class="save-slot__body">
            <p class="save-slot__title">空白的航行日志</p>
            <p class="save-slot__sub">还没有人在这里写下第一笔。</p>
          </div>
          <button type="button" class="save-slot__btn save-slot__btn--primary" data-save-action="new" data-slot="${slot.slot}">从这里开始 <i aria-hidden="true">→</i></button>`;
      } else {
        item.innerHTML = `
          <div class="save-slot__num"><span>SLOT</span><b>0${slot.slot}</b></div>
          <div class="save-slot__body">
            <p class="save-slot__title">${esc(slot.title || `存档 ${slot.slot}`)}</p>
            <p class="save-slot__sub">${esc(slotSummary(slot))}</p>
            <p class="save-slot__meta">${esc(slot.detail || '自动存档')}${slot.updatedAt ? ` · ${esc(fmtTime(slot.updatedAt))}` : ''}</p>
          </div>
          <div class="save-slot__actions">
            <button type="button" class="save-slot__btn save-slot__btn--primary" data-save-action="continue" data-slot="${slot.slot}">继续旅程 <i aria-hidden="true">→</i></button>
            <div class="save-slot__sub-actions">
              <button type="button" class="save-slot__mini" data-save-action="overwrite" data-slot="${slot.slot}">重新开始</button>
              <button type="button" class="save-slot__mini save-slot__mini--danger" data-save-action="delete" data-slot="${slot.slot}">删除</button>
            </div>
          </div>`;
      }
      slotsEl.appendChild(item);
    }
  }

  function render() {
    const status = save && typeof save.status === 'string' ? save.status : '';
    const isMenu = status === 'menu';
    root.hidden = !isMenu;
    if (isMenu) {
      renderOwners();
      renderSlots();
      root.querySelector('.save-menu__card')?.scrollTo?.({ top: 0 });
    }
    const showPill = Boolean(save) && !isMenu && status === 'playing';
    pill.hidden = !showPill;
    if (showPill) {
      const when = Number(save?.savedAt) || 0;
      const slotNo = Number(save?.activeSlot) || null;
      pillText.textContent = when
        ? `存档 0${slotNo || 1} · 已自动存档 ${fmtTime(when).split(' ').pop() || ''}`.trim()
        : `存档 0${slotNo || 1} · 自动存档已开启`;
    }
  }

  function onSlotClick(event) {
    const btn = event.target instanceof Element ? event.target.closest('button[data-save-action]') : null;
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    const action = btn.dataset.saveAction;
    const slot = Number(btn.dataset.slot);
    if (!SLOT_ORDER.includes(slot)) return;
    const target = normalizeSlots(save?.slots).find((s) => s.slot === slot);
    if (!target) return;
    if (action === 'continue') {
      pending = null;
      send('save:load', slot);
      return;
    }
    if (action === 'new') {
      pending = null;
      send('save:new', slot);
      return;
    }
    if (action === 'overwrite') {
      pending = { slot, action: 'new' };
      renderSlots();
      return;
    }
    if (action === 'delete') {
      pending = { slot, action: 'delete' };
      renderSlots();
      return;
    }
    if (action === 'confirm-overwrite') {
      pending = null;
      send('save:new', slot);
      return;
    }
    if (action === 'confirm-delete') {
      pending = null;
      send('save:delete', slot);
      return;
    }
    if (action === 'cancel') {
      pending = null;
      renderSlots();
    }
  }

  slotsEl.addEventListener('click', onSlotClick);
  const onOwnersClick = (event) => {
    const btn = event.target instanceof Element ? event.target.closest('button[data-save-action="copy-ids"]') : null;
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    copyIdsToClipboard();
  };
  ownersEl.addEventListener('click', onOwnersClick);
  root.querySelector('.save-menu__card')?.addEventListener('click', (e) => {
    if (e.target === confirmEl) return;
  });

  function onKeydown(event) {
    if (root.hidden) return;
    if (event.key === 'Escape' && pending) {
      pending = null;
      renderSlots();
      event.stopPropagation();
    }
  }
  document.addEventListener('keydown', onKeydown, true);

  return {
    el: root,
    pill,
    update(nextSave) {
      save = nextSave && typeof nextSave === 'object' ? nextSave : null;
      const key = JSON.stringify(save?.slots || []);
      if (key !== lastStateKey) {
        lastStateKey = key;
        // 快照里的槽位发生变化（加载/删除/自动存档），关闭未确认的提示
        if (pending) pending = null;
      }
      render();
    },
    destroy() {
      document.removeEventListener('keydown', onKeydown, true);
      if (copyResetTimer) clearTimeout(copyResetTimer);
      copyResetTimer = 0;
      ownersEl?.removeEventListener('click', onOwnersClick);
      root.remove();
      pill.remove();
    },
  };
}

export default createSaveMenu;
