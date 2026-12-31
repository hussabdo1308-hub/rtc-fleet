// Shared top bar for the pages that open on their own (phone): lets you move between sections
// without logging out. Hidden when the page is shown inside the main screen (desktop).
(function () {
  if (window.self !== window.top) return;
  var here = location.pathname + location.search;
  var links = [
    { href: '/', label: 'الرئيسية' },
    { href: '/orders.html', label: 'التشغيلات' },
    { href: '/ops.html', label: 'الحجوزات' },
    { href: '/ops.html?only=car', label: 'GS4 Max', admin: true },
    { href: '/#users', label: 'المستخدمين', admin: true }
  ];
  var css = '#rtcnav{position:relative;z-index:30;display:flex;align-items:center;gap:8px;padding:8px 10px;padding-top:max(8px,env(safe-area-inset-top,0px));' +
    'background:linear-gradient(135deg,#0a3b38,#0f5e57);color:#fff;direction:rtl;font:600 14px/1.2 system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.2)}' +
    '#rtcnav img{height:34px;width:34px;object-fit:contain;background:#fff;border-radius:9px;padding:2px;flex:0 0 auto}' +
    '#rtcnav nav{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch;flex:1 1 auto}' +
    '#rtcnav nav::-webkit-scrollbar{display:none}' +
    '#rtcnav a{color:#fff;text-decoration:none;white-space:nowrap;padding:9px 13px;border-radius:999px;background:rgba(255,255,255,.12);min-height:38px;display:inline-flex;align-items:center}' +
    '#rtcnav a.on{background:#c08a2b}' +
    '#rtcnav a.hid{display:none}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  var bar = document.createElement('div'); bar.id = 'rtcnav';
  var html = '<a href="/" aria-label="الرئيسية" style="padding:0;background:none"><img src="/logo.png" alt=""></a><nav aria-label="أقسام السيستم">';
  links.forEach(function (l) {
    var on = l.href === here || (l.href === '/ops.html' && here === '/ops.html');
    html += '<a href="' + l.href + '"' + (on ? ' class="on" aria-current="page"' : '') + (l.admin ? ' data-admin="1"' : '') + '>' + l.label + '</a>';
  });
  bar.innerHTML = html + '</nav>';
  function put() { var h = document.getElementById('home'); if (h) h.style.display = 'none'; document.body.insertBefore(bar, document.body.firstChild); var on = bar.querySelector('a.on'); if (on && on.scrollIntoView) on.scrollIntoView({ inline: 'center', block: 'nearest' }); }
  if (document.body) put(); else document.addEventListener('DOMContentLoaded', put);
  var adm = bar.querySelectorAll('[data-admin]');
  for (var i = 0; i < adm.length; i++) adm[i].classList.add('hid');
  fetch('/api/me', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (m) {
    var role = m && (m.role || (m.user && m.user.role));
    if (role === 'admin') for (var j = 0; j < adm.length; j++) adm[j].classList.remove('hid');
  }).catch(function () {});
})();
