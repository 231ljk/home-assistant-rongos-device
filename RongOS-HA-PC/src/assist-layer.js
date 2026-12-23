// 在 HA 面板里找“语音助手”入口并点开它。
// HA 前端是嵌套 shadow DOM，且不同版本按钮位置不一样，所以按优先级逐个尝试，
// 只要能命中一个就足够了 —— 语音识别、TTS 全部由前端自己完成，我们只负责把入口打开。
(function () {
  if (window.__rongosOpenAssist) return;

  var KEYWORDS = /assist|voice|语音|助手/i;

  function walk(root, out, depth) {
    if (!root || depth > 12) return;
    var nodes;
    try {
      nodes = root.querySelectorAll('*');
    } catch (e) {
      return;
    }
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      out.push(el);
      if (el.shadowRoot) walk(el.shadowRoot, out, depth + 1);
    }
  }

  function candidates() {
    var all = [];
    walk(document, all, 0);
    return all;
  }

  function looksLikeAssist(el) {
    var tag = (el.tagName || '').toLowerCase();
    if (tag.indexOf('assist') >= 0) return true;
    var label = (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title') || '')) || '';
    if (KEYWORDS.test(label)) return true;
    var text = (el.textContent || '').trim();
    if (text && text.length < 12 && KEYWORDS.test(text) && tag.indexOf('button') >= 0) return true;
    return false;
  }

  function visible(el) {
    try {
      var r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    } catch (e) {
      return false;
    }
  }

  function toast(msg) {
    var d = document.createElement('div');
    d.textContent = msg;
    d.style.cssText =
      'position:fixed;left:50%;bottom:64px;transform:translateX(-50%);background:rgba(20,24,30,.94);' +
      'color:#e6edf3;padding:12px 18px;border-radius:10px;font:14px/1.4 system-ui;z-index:2147483000;' +
      'box-shadow:0 8px 24px rgba(0,0,0,.4);pointer-events:none';
    document.body.appendChild(d);
    setTimeout(function () {
      d.style.transition = 'opacity .4s';
      d.style.opacity = '0';
      setTimeout(function () {
        d.remove();
      }, 500);
    }, 1800);
  }

  function tryDialogEvent() {
    try {
      window.dispatchEvent(
        new CustomEvent('show-dialog', { detail: { dialogTag: 'ha-voice-command-dialog' }, bubbles: true, composed: true }),
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  window.__rongosOpenAssist = function () {
    var list = candidates();
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (!looksLikeAssist(el) || !visible(el)) continue;
      try {
        el.click();
        return true;
      } catch (e) {
        /* 换下一个 */
      }
    }
    if (tryDialogEvent()) return true;
    toast('没找到语音按钮，请点面板右上角的语音图标');
    return false;
  };

  // Alt+Space 由主进程转发过来，这里只暴露函数；顺便在页面里也挂一个快捷键兜底。
  window.addEventListener('keydown', function (e) {
    if (e.altKey && (e.code === 'Space' || e.key === ' ')) {
      e.preventDefault();
      window.__rongosOpenAssist();
    }
  });
})();
