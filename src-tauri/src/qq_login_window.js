function styleLogin(qq, wx) {
  if (window !== window.top) return;
  const wechat = location.origin === 'https://open.weixin.qq.com' && location.pathname === '/connect/qrconnect';
  if (!wechat && !(location.origin === 'https://xui.ptlogin2.qq.com' && location.pathname === '/cgi-bin/xlogin')) return;
  document.addEventListener('DOMContentLoaded', () => {
    document.title = '登录 QQ 音乐';
    const bar = document.createElement('div');
    bar.id = 'vesper-login';
    const heading = document.createElement('strong');
    heading.textContent = wechat ? '微信扫码' : 'QQ 扫码';
    const link = document.createElement('a');
    link.href = wechat ? qq : wx;
    link.textContent = wechat ? '切换到 QQ' : '切换到微信';
    bar.append(heading, link);
    const style = document.createElement('style');
    style.textContent = `
      #vesper-login {
        display:flex; align-items:center; justify-content:space-between;
        box-sizing:border-box; padding:16px 24px; width:100%;
        background:#080a0f; color:#f1f4fa; font:16px/24px system-ui,sans-serif;
      }
      #vesper-login a { color:#9ad9ff; font-size:14px; text-decoration:none }
      #vesper-login a:hover { text-decoration:underline }
      html:has(#vesper-login) { background:#080a0f }
      body:has(#vesper-login) { margin:0; height:auto; overflow:auto }
      body:has(#vesper-login):has(#login #qrlogin_img) { background:#080a0f }
      body:has(#vesper-login) #login:has(#qrlogin_img) {
        position:relative; inset:auto; margin:20px auto; max-width:100%;
        background:white; border-radius:14px;
      }
      body:has(#vesper-login) #login:has(#qrlogin_img) #bottom_web,
      body:has(#vesper-login) .impowerBox:has(img.qrcode) .title { display:none }
      body:has(#vesper-login) .main.impowerBox:has(img.qrcode),
      body:has(#vesper-login) .main:has(.impowerBox img.qrcode) {
        position:relative; inset:auto; transform:none; margin:20px auto;
      }
    `;
    document.head.append(style);
    document.body.prepend(bar);
  }, { once: true });
}
