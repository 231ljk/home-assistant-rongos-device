(function () {
  if (window.__haTvLayer) return;
  window.__haTvLayer = true;

  var OVERSCAN_PERCENT = __OVERSCAN_PERCENT__;

  var SELECTOR = [
    'a[href]', 'button', 'input', 'select', 'textarea',
    '[tabindex]:not([tabindex="-1"])',
    '[role="button"]', '[role="link"]', '[role="switch"]', '[role="checkbox"]', '[role="tab"]',
    '[role="menuitem"]', '[role="option"]', '[role="slider"]',
    'ha-card', 'hui-tile-card', 'hui-button-card', 'hui-entity-button',
    'ha-icon-button', 'ha-control-button', 'mwc-button', 'ha-button', 'ha-switch'
  ].join(',');

  var HIGHLIGHT_ID = '__ha_tv_highlight';
  var state = { el: null, lastMoveAt: 0 };

  function ensureStyle() {
    if (document.getElementById('__ha_tv_style')) return;
    var style = document.createElement('style');
    style.id = '__ha_tv_style';
    style.textContent =
      '#' + HIGHLIGHT_ID + '{position:fixed;pointer-events:none;z-index:2147483647;' +
      'border:2px solid #41bdf5;border-radius:8px;box-sizing:border-box;display:none;' +
      'box-shadow:0 0 0 3px rgba(65,189,245,.22);' +
      'transition:left .07s ease-out,top .07s ease-out,width .07s ease-out,height .07s ease-out;}' +
      'html.__ha_tv_focusing *:focus{outline:none !important;}';
    (document.head || document.documentElement).appendChild(style);
  }

  function ensureHighlight() {
    var el = document.getElementById(HIGHLIGHT_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = HIGHLIGHT_ID;
      (document.body || document.documentElement).appendChild(el);
    }
    return el;
  }

  function isEditable(el) {
    if (!el || !el.tagName) return false;
    var tag = el.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable === true;
  }

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    if (el.disabled === true) return false;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
    var r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return false;
    if (r.bottom < 0 || r.right < 0 || r.top > window.innerHeight || r.left > window.innerWidth) return false;
    var cs;
    try { cs = window.getComputedStyle(el); } catch (e) { return false; }
    if (!cs) return false;
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    if (parseFloat(cs.opacity) < 0.05) return false;
    if (cs.pointerEvents === 'none') return false;
    return true;
  }

  function collect(root, out) {
    var nodes;
    try { nodes = root.querySelectorAll(SELECTOR); } catch (e) { nodes = []; }
    for (var i = 0; i < nodes.length; i++) out.push(nodes[i]);
    var all;
    try { all = root.querySelectorAll('*'); } catch (e) { return; }
    for (var j = 0; j < all.length; j++) {
      if (all[j].shadowRoot) collect(all[j].shadowRoot, out);
    }
  }

  function candidates() {
    var out = [];
    collect(document, out);
    var result = [];
    var seen = [];
    for (var i = 0; i < out.length; i++) {
      if (seen.indexOf(out[i]) !== -1) continue;
      seen.push(out[i]);
      if (isVisible(out[i])) result.push(out[i]);
    }
    return result;
  }

  function center(el) {
    var r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, r: r };
  }

  function draw(el) {
    if (!el) return;
    var box = ensureHighlight();
    var r = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = (r.left - 2) + 'px';
    box.style.top = (r.top - 2) + 'px';
    box.style.width = (r.width + 4) + 'px';
    box.style.height = (r.height + 4) + 'px';
    // 用 classList 避免每帧字符串拼接导致 className 无限增长（电视长期运行会撑爆内存）
    document.documentElement.classList.add('__ha_tv_focusing');
  }

  function hide() {
    var box = document.getElementById(HIGHLIGHT_ID);
    if (box) box.style.display = 'none';
  }

  function select(el, scroll) {
    if (!el) return;
    state.el = el;
    draw(el);
    if (scroll !== false && el.scrollIntoView) {
      try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {
        try { el.scrollIntoView(false); } catch (e2) { /* ignore */ }
      }
      setTimeout(function () { if (state.el === el) draw(el); }, 120);
    }
  }

  function pickFirst() {
    var els = candidates();
    if (!els.length) return null;
    var best = els[0];
    var bestScore = Infinity;
    for (var i = 0; i < els.length; i++) {
      var c = center(els[i]);
      // 优先左上角最靠前的元素，符合中文电视用户的阅读习惯
      var score = c.y * 2 + c.x;
      if (score < bestScore) { bestScore = score; best = els[i]; }
    }
    return best;
  }

  function move(dir) {
    if (!state.el || !isVisible(state.el)) {
      select(pickFirst());
      return;
    }
    var from = center(state.el);
    var els = candidates();
    var best = null;
    var bestScore = Infinity;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el === state.el) continue;
      var c = center(el);
      var dx = c.x - from.x;
      var dy = c.y - from.y;
      var primary;
      if (dir === 'left') primary = -dx;
      else if (dir === 'right') primary = dx;
      else if (dir === 'up') primary = -dy;
      else primary = dy;
      if (primary < 10) continue;
      var secondary = (dir === 'left' || dir === 'right') ? Math.abs(dy) : Math.abs(dx);
      // 主方向距离优先，垂直偏移作为惩罚项，避免斜向跳跃
      var score = primary + secondary * 2.4;
      if (score < bestScore) { bestScore = score; best = el; }
    }
    if (best) select(best);
  }

  function pointer(el) {
    var r = el.getBoundingClientRect();
    var x = r.left + r.width / 2;
    var y = r.top + r.height / 2;
    var opts = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, view: window };
    try { el.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch (e) { }
    try { el.dispatchEvent(new MouseEvent('mousedown', opts)); } catch (e) { }
    try { el.dispatchEvent(new PointerEvent('pointerup', opts)); } catch (e) { }
    try { el.dispatchEvent(new MouseEvent('mouseup', opts)); } catch (e) { }
    try { el.dispatchEvent(new MouseEvent('click', opts)); } catch (e) { }
  }

  function findAssist() {
    var all = [];
    collect(document, all);
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var label = (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title') || '')) || '';
      var tag = (el.tagName || '').toLowerCase();
      if (label.indexOf('Assist') !== -1 || label.indexOf('语音') !== -1 ||
          tag === 'ha-assist-button' || tag === 'ha-voice-command-button') {
        return el;
      }
    }
    return null;
  }

  function activate(mode) {
    var el = state.el;
    if (mode === 'voice') {
      var a = findAssist();
      if (a) { pointer(a); return 'voice'; }
      return 'nohit';
    }
    if (!el || !isVisible(el)) {
      select(pickFirst());
      return 'retry';
    }
    if (isEditable(el)) {
      // 由原生层在同一个手势里拉起电视自带输入法
      try { el.focus(); } catch (e) { }
      try { el.click(); } catch (e) { }
      return 'editable';
    }
    if (typeof el.click === 'function') {
      try { el.click(); } catch (e) { pointer(el); }
    } else {
      pointer(el);
    }
    setTimeout(function () { if (state.el && !isVisible(state.el)) move('down'); }, 400);
    return 'clicked';
  }

  function deepActive() {
    var el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) {
      el = el.shadowRoot.activeElement;
    }
    return el;
  }

  function handleKey(e) {
    var key = e.key || '';
    // 输入法/文本编辑状态下，方向键和空格留给系统（移动光标、输入空格），不劫持
    if (isEditable(deepActive())) return;

    if (key === 'ArrowUp' || key === 'ArrowDown' || key === 'ArrowLeft' || key === 'ArrowRight') {
      var now = Date.now();
      if (now - state.lastMoveAt < 45) { e.preventDefault(); e.stopPropagation(); return; }
      state.lastMoveAt = now;
      move(key.replace('Arrow', '').toLowerCase());
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (key === 'Enter' || key === ' ') {
      activate();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (key === 'Escape' || key === 'Backspace') {
      hide();
    }
  }

  function reposition() {
    if (state.el && isVisible(state.el)) draw(state.el); else hide();
  }

  function boot() {
    ensureStyle();
    ensureHighlight();
    document.addEventListener('keydown', handleKey, true);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    setTimeout(function () { select(pickFirst(), false); }, 900);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.__haTv = {
    move: move,
    activate: activate,
    refresh: reposition,
    overscan: OVERSCAN_PERCENT
  };
})();
