// Top bar with one menu button: tap it to open the list of all sections and pick one.
// Shown on the section pages that open on their own, and on the phone home screen (slot #rtcnavslot).
// Hidden when the page is shown inside the main screen on a computer.
(function () {
  if (window.self !== window.top) return;
  var V = '3';
  var path = location.pathname, q = location.search, h = location.hash;
  var items = [
    { href: '/', label: 'الرئيسية', ic: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>', on: path === '/' && h !== '#users' },
    { href: '/orders.html#new', label: 'حجز واتساب جديد', ic: '<path d="M12 5v14M5 12h14"/>', on: path === '/orders.html' && h === '#new' },
    { href: '/orders.html#ops', label: 'التشغيلات', ic: '<rect x="3" y="7" width="18" height="10" rx="3"/><circle cx="7.5" cy="17.5" r="1.5"/><circle cx="16.5" cy="17.5" r="1.5"/>', on: path === '/orders.html' && h !== '#new' },
    { href: '/ops.html', label: 'يوميات النقل والحجوزات', ic: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/>', on: path === '/ops.html' && q.indexOf('only=car') < 0 },
    { href: '/customers.html', label: 'العملا', ic: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>', on: path === '/customers.html' },
    { href: '/ops.html?only=car', label: 'GS4 Max (GAC)', ic: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>', on: path === '/ops.html' && q.indexOf('only=car') >= 0, admin: true },
    { href: '/#users', label: 'المستخدمين', ic: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5"/>', on: path === '/' && h === '#users', admin: true }
  ];
  var cur = items.filter(function (i) { return i.on; })[0] || items[0];
  var svg = function (d) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'; };
  var css = '#rtcnav,#rtcnav *{box-sizing:border-box;margin:0}' +
    '#rtcnav{position:relative;z-index:1000;direction:rtl;font:600 15px/1.2 system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;' +
    'background:linear-gradient(135deg,#0a3b38,#0f5e57);color:#fff;padding:8px 12px;padding-top:max(8px,env(safe-area-inset-top,0px));box-shadow:0 2px 10px rgba(0,0,0,.2)}' +
    '#rtcnav .row{display:flex;align-items:center;gap:10px}' +
    '#rtcnav .lg{flex:0 0 38px;width:38px;height:38px;border-radius:10px;display:block;background:#fff}' +
    '#rtcnav .mb{flex:1 1 auto;display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:44px;padding:0 14px;border-radius:12px;border:1px solid rgba(255,255,255,.28);' +
    'background:rgba(255,255,255,.1);color:#fff;font:inherit;cursor:pointer;text-align:right}' +
    '#rtcnav .mb .t{display:flex;align-items:center;gap:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '#rtcnav .mb svg{width:20px;height:20px;flex:0 0 auto}' +
    '#rtcnav .mb .car{transition:transform .2s}#rtcnav.open .mb .car{transform:rotate(180deg)}' +
    '#rtcnav .menu{display:none;margin-top:8px;background:#fff;color:#10201f;border-radius:14px;padding:6px;box-shadow:0 12px 30px rgba(0,0,0,.3)}' +
    '#rtcnav.open .menu{display:block}' +
    '#rtcnav .menu a,#rtcnav .menu button{display:flex;align-items:center;gap:12px;width:100%;min-height:48px;padding:0 12px;border-radius:10px;color:#10201f;text-decoration:none;font:inherit;background:none;border:0;cursor:pointer;text-align:right}' +
    '#rtcnav .menu a svg,#rtcnav .menu button svg{width:22px;height:22px;color:#0f7a70;flex:0 0 auto}' +
    '#rtcnav .menu a.on{background:#e6f3f1;color:#0a3b38;font-weight:800}' +
    '#rtcnav .menu a.on::after{content:"";margin-inline-start:auto;width:8px;height:8px;border-radius:50%;background:#c08a2b}' +
    '#rtcnav .menu .sep{height:1px;background:#e4e9e8;margin:4px 6px}' +
    '#rtcnav .menu .out{color:#b3261e}#rtcnav .menu .out svg{color:#b3261e}' +
    '#rtcnav .hid{display:none!important}' +
    '@media (prefers-reduced-motion:reduce){#rtcnav .mb .car{transition:none}}' +
    '#rtcnav .menu{transform-origin:top center}' +
    '#rtcnav.open .menu{animation:rtcdrop .18s ease-out}' +
    '@keyframes rtcdrop{from{opacity:0;transform:translateY(-6px) scale(.98)}to{opacity:1;transform:none}}' +
    '#rtcnav.stick{position:sticky;top:0}#rtcnav .menu{max-height:70vh;overflow-y:auto;overscroll-behavior:contain}' +
    '#rtcseg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-top:8px}' +
    '#rtcseg a{min-height:42px;border-radius:12px;display:flex;align-items:center;justify-content:center;text-align:center;padding:4px 6px;color:#fff;text-decoration:none;font-size:14px;background:rgba(255,255,255,.1);transition:background .2s}' +
    '#rtcseg a.on{background:#fff;color:#0a3b38}' +
    '@media (prefers-reduced-motion:reduce){#rtcnav.open .menu{animation:none}#rtcseg a{transition:none}}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  var bar = document.createElement('div'); bar.id = 'rtcnav';
  var html = '<div class="row"><img class="lg" src="/logo.png?v=' + V + '" alt="Road Trip">' +
    '<button type="button" class="mb" aria-expanded="false" aria-controls="rtcmenu"><span class="t">' + svg('<path d="M4 6h16M4 12h16M4 18h16"/>') + '<span>' + cur.label + '</span></span>' +
    '<span class="car">' + svg('<path d="M6 9l6 6 6-6"/>') + '</span></button></div><nav class="menu" id="rtcmenu" aria-label="أقسام السيستم">';
  items.forEach(function (i) {
    html += '<a href="' + i.href + '"' + (i === cur ? ' class="on" aria-current="page"' : '') + (i.admin ? ' data-admin="1"' : '') + '>' + svg(i.ic) + '<span>' + i.label + '</span></a>';
  });
  html += '<div class="sep"></div><button type="button" class="out">' + svg('<path d="M15 4h4v16h-4"/><path d="M10 8l-4 4 4 4"/><path d="M6 12h10"/>') + '<span>خروج</span></button></nav>';
  bar.innerHTML = html;

  // The work parts (WhatsApp booking, operations, diary) share one row of three tabs under the menu.
  var workTab = path === '/orders.html' ? (h === '#new' ? 'new' : 'ops') : (path === '/ops.html' && q.indexOf('only=car') < 0 ? 'diary' : '');
  if (workTab) {
    var sg = '<div id="rtcseg" role="tablist" aria-label="الشغل">';
    [['new', '/orders.html#new', 'حجز واتساب'], ['ops', '/orders.html#ops', 'التشغيلات'], ['diary', '/ops.html', 'يوميات النقل']].forEach(function (t) {
      sg += '<a role="tab" href="' + t[1] + '" data-w="' + t[0] + '"' + (t[0] === workTab ? ' class="on" aria-selected="true"' : ' aria-selected="false"') + '>' + t[2] + '</a>';
    });
    bar.insertAdjacentHTML('beforeend', sg + '</div>');
    addEventListener('hashchange', function () {
      if (location.pathname !== '/orders.html') return;
      var w = location.hash === '#new' ? 'new' : 'ops';
      bar.querySelectorAll('#rtcseg a').forEach(function (a) { var on = a.getAttribute('data-w') === w; a.classList.toggle('on', on); a.setAttribute('aria-selected', on ? 'true' : 'false'); });
      var idx = w === 'new' ? 1 : 2, as = bar.querySelectorAll('.menu a');
      for (var z = 0; z < as.length; z++) as[z].classList.toggle('on', z === idx);
      var lab = bar.querySelector('.mb .t span'); if (lab) lab.textContent = items[idx].label;
    });
  }
  var btn = bar.querySelector('.mb');
  function setOpen(o) { bar.classList.toggle('open', o); btn.setAttribute('aria-expanded', o ? 'true' : 'false'); }
  btn.addEventListener('click', function (e) { e.stopPropagation(); setOpen(!bar.classList.contains('open')); });
  document.addEventListener('click', function (e) { if (!bar.contains(e.target)) setOpen(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setOpen(false); });
  bar.querySelectorAll('.menu a').forEach(function (a) {
    a.addEventListener('click', function () {
      setOpen(false);
      // same page, other hash (e.g. /#users or /orders.html#new): make sure the page reacts
      // same page, other section (#users, #new): the page switches by itself on hashchange, no reload
    });
  });
  bar.querySelector('.out').addEventListener('click', function () {
    fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }).catch(function () {}).then(function () { location.href = '/'; });
  });
  var adm = bar.querySelectorAll('[data-admin]');
  for (var k = 0; k < adm.length; k++) adm[k].classList.add('hid');
  fetch('/api/me', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (m) {
    if (m && m.role === 'admin') for (var j = 0; j < adm.length; j++) adm[j].classList.remove('hid');
  }).catch(function () {});
  function put() {
    var home = document.getElementById('home'); if (home) home.style.display = 'none';
    var slot = document.getElementById('rtcnavslot');
    if (slot) slot.appendChild(bar); else { document.body.insertBefore(bar, document.body.firstChild); document.body.classList.add('has-rtcnav'); if (workTab) bar.classList.add('stick'); }
  }
  if (document.body) put(); else document.addEventListener('DOMContentLoaded', put);
})();
