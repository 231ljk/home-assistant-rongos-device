// 在 HA 前端脚本执行之前把令牌写进 localStorage，前端会当成“已登录”直接进面板。
// 这就是手机 App 的做法：账号密码只用来换一次 token，之后全部走 token。
(function () {
  try {
    const arg = process.argv.find((a) => a.startsWith('--rongos-tokens='));
    if (!arg) return;
    const file = arg.slice('--rongos-tokens='.length);
    let tokens = null;
    try {
      tokens = JSON.parse(require('fs').readFileSync(file, 'utf8'));
    } catch {
      return;
    }
    if (!tokens || !tokens.access_token) return;

    const hassTokens = {
      access_token: tokens.access_token,
      token_type: 'Bearer',
      refresh_token: tokens.refresh_token || '',
      expires_in: tokens.expires_in || 1800,
      hassUrl: tokens.hassUrl,
      clientId: tokens.clientId,
    };

    // 同一个域下的 localStorage 只有一份，覆盖前先判断是否真的不同，避免无谓刷新。
    const current = window.localStorage.getItem('hassTokens');
    const next = JSON.stringify(hassTokens);
    if (!current) {
      window.localStorage.setItem('hassTokens', next);
    } else {
      try {
        const parsed = JSON.parse(current);
        if (!parsed || parsed.access_token !== hassTokens.access_token) {
          window.localStorage.setItem('hassTokens', next);
        }
      } catch {
        window.localStorage.setItem('hassTokens', next);
      }
    }

    // 退出登录会把 token 清掉，这里兜住：清掉之后重新填回去
    window.addEventListener('storage', (e) => {
      if (e.key === 'hassTokens' && !e.newValue) {
        window.localStorage.setItem('hassTokens', next);
      }
    });
  } catch (e) {
    // 预加载失败也不能挡住面板本身
    console.error('[rongos] token preload failed', e);
  }
})();
