// TESTERA | تيستيرا — shop app. No AI: every value comes from the device, the phone test page, or staff.
import { L, NEXT, sar, r2, purchaseOptions, repairTotals, testsFor, PHOTO_SLOTS, missingPhotos } from './calc.js';

const CFG = window.TESTERA_CONFIG || {};
let KEY = CFG.key; try { KEY = KEY || localStorage.getItem('testera_key') || ''; } catch (e) {}
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');
const fmtDate = d => d ? new Date(d).toLocaleString('ar-SA', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const pill = (st, txt) => `<span class="pill s-${esc(st)}">${esc(txt ?? L.status[st] ?? st)}</span>`;
const opts = (obj, sel) => Object.entries(obj).map(([k, v]) => `<option value="${esc(k)}" ${k === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');
const BASE = location.href.replace(/[^/]*(#.*)?$/, '');

let sb, me, shop, catalog = [], models = [];

function toast(m, bad) { const d = document.createElement('div'); d.textContent = m; if (bad) d.className = 'bad'; $('#toast').append(d); setTimeout(() => d.remove(), 4500); }
async function q(p) { const { data, error } = await p; if (error) { toast(error.message, true); throw error; } return data; }
function modal(html) {
  const w = document.createElement('div'); w.className = 'modal'; w.innerHTML = `<div>${html}</div>`;
  document.body.append(w); w.addEventListener('click', e => { if (e.target === w) w.remove(); });
  return { el: w.firstElementChild, close: () => w.remove() };
}
function ask(title, fields) { // returns Promise<object|null>
  return new Promise(res => {
    const m = modal(`<h2>${esc(title)}</h2><form>${fields.map(f => `<div class="f"><label>${esc(f.label)}</label>${
      f.type === 'select' ? `<select name="${f.name}">${opts(f.options, f.value)}</select>` :
      f.type === 'textarea' ? `<textarea name="${f.name}" ${f.required ? 'required' : ''}>${esc(f.value || '')}</textarea>` :
      `<input name="${f.name}" type="${f.type || 'text'}" value="${esc(f.value ?? '')}" ${f.required ? 'required' : ''} step="any">`}</div>`).join('')}
      <div class="row"><button>حفظ</button><button type="button" class="sec" data-x>إلغاء</button></div></form>`);
    $('[data-x]', m.el).onclick = () => { m.close(); res(null); };
    $('form', m.el).onsubmit = e => { e.preventDefault(); res(Object.fromEntries(new FormData(e.target))); m.close(); };
  });
}
const isMgr = () => me?.role === 'manager';

// ------------------------------------------------------------------ boot
async function boot() {
  if (!KEY) return setupKey();
  sb = supabase.createClient(CFG.url, KEY);
  sb.auth.onAuthStateChange(() => {});
  window.addEventListener('hashchange', route);
  await loadMe();
  route();
}
function setupKey() {
  view.innerHTML = `<div class="card" style="max-width:520px;margin:40px auto"><h1>إعداد الاتصال</h1>
   <p class="muted">ضع المفتاح العام (publishable / anon) من Supabase: Project Settings ← API Keys. لا تضع المفتاح السري.</p>
   <div class="f"><label>المفتاح العام</label><input id="k" dir="ltr"></div><button id="s">حفظ ومتابعة</button></div>`;
  $('#s').onclick = () => { const k = $('#k').value.trim(); if (!k || /secret|service_role/i.test(k)) return toast('ضع المفتاح العام فقط', true);
    try { localStorage.setItem('testera_key', k); } catch (e) {} KEY = k; boot(); };
}
async function loadMe() {
  const { data: { session } } = await sb.auth.getSession();
  me = shop = null;
  if (session) {
    me = (await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle()).data;
    if (me) {
      shop = (await sb.from('my_shop').select('*').maybeSingle()).data;
      if (!catalog.length) catalog = await q(sb.from('test_catalog').select('*').order('sort'));
      if (!models.length) models = await q(sb.from('iphone_models').select('*').order('release_year'));
    }
  }
  nav();
}
const settings = () => Object.assign({ battery: { excellent: 95, very_good: 90, good: 85, weak: 80 }, vat_rate: 15, market_days: 30,
  pricing: { expenses: 50, margin: 300, risk: 100, conservative_extra_margin: 100 }, require_photos: true }, shop?.settings || {});

function nav() {
  const items = me ? [['home', 'الرئيسية'], ['new', 'استقبال جهاز'], ['orders', 'الطلبات'], ['history', 'سجل الأجهزة'],
    ['parts', 'قطع الغيار'], ['market', 'أسعار السوق'], ...(isMgr() ? [['settings', 'الإعدادات'], ['audit', 'سجل التدقيق']] : [])] : [];
  const cur = (location.hash.split('/')[1] || 'home');
  $('#nav').innerHTML = items.map(([k, t]) => `<a href="#/${k}" class="${cur === k ? 'on' : ''}">${t}</a>`).join('');
  $('#who').innerHTML = me ? `${esc(me.full_name)} · ${L.role[me.role]}<button class="ghost sm" id="out">خروج</button>` : '';
  if (me) $('#out').onclick = async () => { await sb.auth.signOut(); await loadMe(); location.hash = '#/login'; };
}

async function route() {
  const [, page = 'home', id] = location.hash.split('/');
  nav();
  if (!me) { const { data: { session } } = await sb.auth.getSession(); return session ? onboard() : login(); }
  const R = { home, new: intake, orders, o: () => order(id), history, parts, market, settings: settingsView, audit };
  view.innerHTML = '<p class="muted pad">جاري التحميل…</p>';
  try { await (R[page] || home)(); } catch (e) { console.error(e); view.innerHTML = `<div class="alert bad">حدث خطأ: ${esc(e.message)}</div>`; }
}

// ------------------------------------------------------------------ auth
function login() {
  view.innerHTML = `<div class="card" style="max-width:440px;margin:40px auto"><h1>TESTERA</h1><p class="muted">نظام فحص الآيفون وشرائه وصيانته وتسعيره</p>
   <form id="f"><div class="f"><label>البريد الإلكتروني</label><input name="email" type="email" required dir="ltr" autocomplete="username"></div>
   <div class="f"><label>كلمة المرور</label><input name="password" type="password" required minlength="8" autocomplete="current-password"></div>
   <div class="row"><button name="in">دخول</button><button type="button" class="sec" id="up">حساب جديد</button></div></form></div>`;
  const go = async signup => {
    const f = Object.fromEntries(new FormData($('#f')));
    const { error, data } = signup ? await sb.auth.signUp(f) : await sb.auth.signInWithPassword(f);
    if (error) return toast(error.message, true);
    if (signup && !data.session) return toast('تم إنشاء الحساب. أكّد بريدك الإلكتروني ثم سجّل الدخول.');
    await loadMe(); location.hash = '#/home'; route();
  };
  $('#f').onsubmit = e => { e.preventDefault(); go(false); };
  $('#up').onclick = () => { if ($('#f').reportValidity()) go(true); };
}
function onboard() {
  view.innerHTML = `<div class="g2" style="max-width:900px;margin:30px auto">
   <form class="card" id="a"><h2>محل جديد (تصبح المدير)</h2><div class="f"><label>اسم المحل</label><input name="shop" required></div>
     <div class="f"><label>اسمك</label><input name="name" required></div><button>إنشاء المحل</button></form>
   <form class="card" id="b"><h2>الانضمام لمحل قائم</h2><div class="f"><label>رمز المحل (من المدير)</label><input name="code" required dir="ltr"></div>
     <div class="f"><label>اسمك</label><input name="name" required></div><button>انضمام</button></form></div>`;
  $('#a').onsubmit = async e => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    await q(sb.rpc('tx_bootstrap', { p_shop_name: f.shop, p_full_name: f.name })); await loadMe(); location.hash = '#/settings'; route(); };
  $('#b').onsubmit = async e => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    await q(sb.rpc('tx_join', { p_code: f.code, p_full_name: f.name })); await loadMe(); location.hash = '#/home'; route(); };
}

// ------------------------------------------------------------------ dashboard
async function home() {
  const days = Number(sessionStorage.getItem('tx_days') || 30);
  const from = new Date(Date.now() - days * 864e5).toLocaleDateString('en-CA');
  const d = await q(sb.rpc('tx_dashboard', { p_from: from, p_to: new Date().toLocaleDateString('en-CA') }));
  const st = d.by_status || {};
  const mx = Math.max(1, ...(d.top_faults || []).map(x => x.n));
  view.innerHTML = `<div class="row"><div><h1>لوحة تيستيرا</h1><p class="muted">${esc(shop?.name || '')}</p></div><div class="sp"></div>
   <select id="per" style="width:auto">${opts({ 1: 'اليوم', 7: 'آخر 7 أيام', 30: 'آخر 30 يوماً', 90: 'آخر 90 يوماً' }, String(days))}</select>
   <a class="btn" href="#/new">+ استقبال جهاز</a></div>
   <div class="grid" style="margin:14px 0">${[
     ['الأجهزة المفحوصة', d.total], ['السليمة', d.healthy], ['بها عيوب', d.with_defects], ['تحتاج صيانة', d.needs_repair],
     ['مرفوضة للشراء', d.purchase_rejected], ['تم شراؤها', d.purchased], ['إجمالي مبالغ الشراء', sar(d.purchase_total)],
     ['متوسط تكلفة الإصلاح', sar(d.avg_repair_cost)], ...(isMgr() ? [['الأرباح المتوقعة من المستعمل', sar(d.expected_profit)]] : []),
     ['طلبات صيانة مفتوحة', d.open_repairs], ['قيد الإصلاح', st.in_repair || 0], ['جاهزة للتسليم', st.ready || 0]]
     .map(([k, v]) => `<div class="stat"><b>${esc(v ?? 0)}</b><span>${k}</span></div>`).join('')}</div>
   <div class="g2"><div class="card"><h2>حالة الطلبات الآن</h2>${Object.keys(L.order).filter(k => st[k]).map(k =>
       `<div class="row" style="justify-content:space-between"><a href="#/orders/${k}">${L.order[k]}</a><b>${st[k]}</b></div>`).join('') || '<p class="muted">لا توجد طلبات مفتوحة</p>'}</div>
    <div class="card"><h2>أكثر الأعطال تكراراً</h2><div class="bars">${(d.top_faults || []).map(x =>
       `<div class="r"><span>${esc(x.name)}</span><i style="width:${x.n / mx * 100}%"></i><b>${x.n}</b></div>`).join('') || '<p class="muted">لا توجد أعطال مسجلة في الفترة</p>'}</div></div>
    <div class="card"><h2>أداء الموظفين</h2><table>${(d.staff || []).map(s => `<tr><td>${esc(s.name)}</td><td>${L.role[s.role]}</td><td>${s.orders} طلب</td></tr>`).join('') || '<tr><td class="muted">—</td></tr>'}</table></div>
    <div class="card"><h2>الأجهزة المستلمة يومياً</h2><div class="bars">${(d.daily || []).slice(-14).map(x =>
       `<div class="r"><span>${esc(x.d)}</span><i style="width:${x.n / Math.max(...d.daily.map(y => y.n)) * 100}%"></i><b>${x.n}</b></div>`).join('') || '<p class="muted">—</p>'}</div></div></div>`;
  $('#per').onchange = e => { sessionStorage.setItem('tx_days', e.target.value); home(); };
}

// ------------------------------------------------------------------ intake
async function intake() {
  view.innerHTML = `<h1>استقبال جهاز</h1><form id="f" class="card">
   <h2>نوع العملية</h2><div class="grid">${Object.entries(L.flow).map(([k, v], i) =>
     `<label class="stat" style="cursor:pointer"><input type="radio" name="flow" value="${k}" ${i === 0 ? 'checked' : ''} style="width:auto"> <b style="font-size:16px;display:inline">${v}</b></label>`).join('')}</div>
   <div class="f" id="par" hidden style="margin-top:10px"><label>رقم طلب الإصلاح الأصلي (لإعادة الفحص)</label><input name="parent" dir="ltr" placeholder="TS-2612-00001"></div>
   <h2 style="margin-top:18px">العميل</h2><div class="grid">
    <div class="f"><label>رقم الجوال *</label><input name="phone" required dir="ltr" inputmode="tel"></div>
    <div class="f"><label>اسم العميل *</label><input name="cname" required></div>
    <div class="f"><label>رقم الهوية (اختياري حسب سياسة المحل)</label><input name="nid" dir="ltr"></div></div>
   <h2>الجهاز</h2><div class="alert info">إذا الجهاز يشتغل: اترك بيانات الجهاز فارغة. بعد التسجيل يبدأ الفحص عبر USB تلقائياً ويقرأ الموديل والسعة واللون وIMEI والرقم التسلسلي. اختر الموديل يدوياً فقط إذا الجهاز لا يعمل.</div><div class="grid">
    <div class="f"><label>الموديل (يُقرأ تلقائياً)</label><select name="pt"><option value="">يُقرأ من USB</option>${models.map(m => `<option value="${esc(m.product_type)}">${esc(m.marketing_name)}</option>`).join('')}</select></div>
    <div class="f"><label>السعة (تُقرأ تلقائياً)</label><select name="gb"><option value="">تُقرأ من USB</option>${[64, 128, 256, 512, 1024].map(g => `<option>${g}</option>`).join('')}</select></div>
    <div class="f"><label>اللون</label><input name="color"></div>
    <div class="f"><label>IMEI</label><input name="imei" dir="ltr" inputmode="numeric"></div>
    <div class="f"><label>الرقم التسلسلي</label><input name="serial" dir="ltr"></div>
    <div class="f"><label>هل الجهاز يعمل؟</label><select name="on"><option value="true">نعم</option><option value="false">لا</option></select></div>
    <div class="f"><label>قابل للتشغيل والفحص؟</label><select name="testable"><option value="true">نعم</option><option value="false">لا</option></select></div></div>
   <div class="g2"><div class="f"><label>حالة الجهاز عند الاستلام</label><textarea name="cond"></textarea></div>
    <div class="f"><label>ملاحظات العميل / وصف العطل</label><textarea name="notes"></textarea></div></div>
   <p class="muted small">الموظف المستلم: ${esc(me.full_name)} · التاريخ: ${fmtDate(new Date())}</p>
   <button>تسجيل الطلب وإنشاء رقم</button></form>`;
  $$('[name=flow]').forEach(r => r.onchange = () => $('#par').hidden = $('[name=flow]:checked').value !== 'recheck');
  $('[name=phone]').onchange = async e => {
    const c = (await sb.from('customers').select('*').eq('phone', e.target.value.trim()).limit(1)).data?.[0];
    if (c) { $('[name=cname]').value = c.name; $('[name=nid]').value = c.national_id || ''; toast('عميل مسجل سابقاً'); }
  };
  $('#f').onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    let parent = null;
    if (f.flow === 'recheck') {
      parent = (await sb.from('orders').select('id,device_id,customer_id').eq('order_no', f.parent.trim()).maybeSingle()).data;
      if (!parent) return toast('رقم الطلب الأصلي غير موجود', true);
    }
    let c = (await sb.from('customers').select('id').eq('phone', f.phone.trim()).limit(1)).data?.[0];
    if (!c) c = await q(sb.from('customers').insert({ name: f.cname, phone: f.phone.trim(), national_id: f.nid || null }).select().single());
    let dev = parent?.device_id ? { id: parent.device_id } : null;
    if (!dev && (f.imei || f.serial)) {
      const ors = [f.imei && `imei.eq.${f.imei.trim()}`, f.serial && `serial.eq.${f.serial.trim()}`].filter(Boolean).join(',');
      dev = (await sb.from('devices').select('id').or(ors).limit(1)).data?.[0];
    }
    const m = models.find(x => x.product_type === f.pt);
    const devData = { product_type: f.pt, model_name: m?.marketing_name, storage_gb: f.gb ? +f.gb : null, color: f.color || null,
      imei: f.imei.trim() || null, serial: f.serial.trim() || null };
    if (dev) await q(sb.from('devices').update(Object.fromEntries(Object.entries(devData).filter(([, v]) => v != null))).eq('id', dev.id));
    else dev = await q(sb.from('devices').insert(devData).select().single());
    const o = await q(sb.from('orders').insert({ flow: f.flow, customer_id: c.id, device_id: dev.id, parent_order_id: parent?.id || null,
      received_condition: f.cond || null, customer_notes: f.notes || null, powers_on: f.on === 'true', testable: f.testable === 'true', agent_pending: f.on === 'true' && f.testable === 'true' }).select().single());
    toast('تم تسجيل الطلب ' + o.order_no);
    window.open(`report.html?id=${o.id}&doc=receipt`, '_blank');
    location.hash = '#/o/' + o.id;
    if (o.agent_pending) { toast('وصّل الآيفون بكمبيوتر المحل الآن: الفحص يبدأ تلقائياً'); pollAgent(o.id); }
  };
}

// ------------------------------------------------------------------ orders list
async function orders() {
  const st = location.hash.split('/')[2] || '';
  let qy = sb.from('orders').select('id,order_no,flow,status,received_at,final_grade,technical_grade,customers(name,phone),devices(model_name,product_type,imei)')
    .order('received_at', { ascending: false }).limit(300);
  if (st) qy = qy.eq('status', st);
  const rows = await q(qy);
  view.innerHTML = `<div class="row"><h1>الطلبات</h1><div class="sp"></div><input id="flt" placeholder="بحث بالرقم أو العميل أو IMEI" style="max-width:320px"></div>
   <div class="row" style="margin:10px 0"><a class="pill ${st ? 's-not_run' : 's-info'}" href="#/orders">الكل</a>${Object.entries(L.order).map(([k, v]) =>
     `<a class="pill ${st === k ? 's-info' : 's-not_run'}" href="#/orders/${k}">${v}</a>`).join('')}</div>
   <div class="card scroll"><table class="stack"><thead><tr><th>الرقم</th><th>التاريخ</th><th>العميل</th><th>الجهاز</th><th>العملية</th><th>الحالة</th><th>التقييم</th></tr></thead>
   <tbody>${rows.map(o => `<tr class="click" data-id="${o.id}" data-s="${esc([o.order_no, o.customers?.name, o.customers?.phone, o.devices?.imei].join(' '))}">
     <td dir="ltr">${esc(o.order_no)}</td><td>${fmtDate(o.received_at)}</td><td>${esc(o.customers?.name)}</td><td>${esc(o.devices?.model_name || o.devices?.product_type)}</td>
     <td>${L.flow[o.flow]}</td><td>${pill('info', L.order[o.status])}</td><td>${esc(L.technical[o.final_grade || o.technical_grade] || '—')}</td></tr>`).join('')}</tbody></table>
   ${rows.length ? '' : '<p class="muted">لا توجد طلبات</p>'}</div>`;
  $$('tr.click').forEach(tr => tr.onclick = () => location.hash = '#/o/' + tr.dataset.id);
  $('#flt').oninput = e => { const v = e.target.value.trim(); $$('tr.click').forEach(tr => tr.hidden = v && !tr.dataset.s.includes(v)); };
}

// ------------------------------------------------------------------ order workspace
let O = null; // current order bundle
async function loadOrder(id) {
  const o = await q(sb.from('orders').select('*, customers(*), devices(*), employee:profiles!orders_employee_id_fkey(full_name), technician:profiles!orders_technician_id_fkey(full_name)').eq('id', id).single());
  const [results, parts, photos, overrides, defects, lines, log] = await Promise.all([
    q(sb.from('test_results').select('*').eq('order_id', id)), q(sb.from('part_history').select('*').eq('order_id', id)),
    q(sb.from('photos').select('*').eq('order_id', id).order('created_at')), q(sb.from('photo_overrides').select('*').eq('order_id', id)),
    q(sb.from('defects').select('*').eq('order_id', id).order('created_at')), q(sb.from('repair_lines').select('*').eq('order_id', id).order('created_at')),
    q(sb.from('status_log').select('*').eq('order_id', id).order('at'))]);
  let parentResults = [];
  if (o.parent_order_id) parentResults = await q(sb.from('test_results').select('*').eq('order_id', o.parent_order_id));
  O = { o, results, parts, photos, overrides, defects, lines, log, parentResults };
  return O;
}
const TABS = [['tests', 'الفحص'], ['parts', 'القطع المستبدلة'], ['photos', 'الصور والعيوب'], ['grade', 'التقييم'], ['repair', 'الإصلاح والتكلفة'], ['price', 'التسعير'], ['docs', 'التقارير'], ['log', 'السجل']];
async function order(id, tab) {
  tab = tab || sessionStorage.getItem('tx_tab') || 'tests';
  await loadOrder(id);
  const { o } = O, d = o.devices || {};
  const tested = testsFor(catalog, o.flow, d.product_type);
  const done = O.results.filter(r => tested.some(t => t.code === r.test_code) && r.status !== 'not_run').length;
  view.innerHTML = `<div class="row"><div><h1 dir="ltr" style="text-align:right">${esc(o.order_no)}</h1>
     <div class="row small"><span>${L.flow[o.flow]}</span>${pill('info', L.order[o.status])}<span class="muted">استلمه ${esc(o.employee?.full_name)} · ${fmtDate(o.received_at)}</span></div></div>
     <div class="sp"></div><div class="row" id="acts"></div></div>
   <div class="card" style="margin-top:12px"><div class="kv">
     <div><b>العميل</b>${esc(o.customers?.name)} <span dir="ltr">${esc(o.customers?.phone)}</span></div>
     <div><b>الجهاز</b>${esc(d.model_name || d.product_type || '—')} ${d.storage_gb ? d.storage_gb + 'GB' : ''} ${esc(d.color || '')}</div>
     <div><b>IMEI</b><span dir="ltr">${esc(d.imei || '—')}</span></div><div><b>الرقم التسلسلي</b><span dir="ltr">${esc(d.serial || '—')}</span></div>
     <div><b>iOS</b>${esc(d.ios_version || '—')}</div><div><b>يعمل / قابل للفحص</b>${o.powers_on ? 'نعم' : 'لا'} / ${o.testable ? 'نعم' : 'لا'}</div>
     <div><b>تقدم الفحص</b>${done} / ${tested.length}<div class="bar"><i style="width:${done / Math.max(1, tested.length) * 100}%"></i></div></div></div>
     ${o.customer_notes ? `<p class="small"><b>ملاحظات العميل:</b> ${esc(o.customer_notes)}</p>` : ''}${o.received_condition ? `<p class="small"><b>الحالة عند الاستلام:</b> ${esc(o.received_condition)}</p>` : ''}</div>
   ${(o.grade_detail?.critical || []).length ? `<div class="alert bad">عيوب حرجة: ${o.grade_detail.critical.map(esc).join(' · ')}</div>` : ''}
   <nav class="tabs">${TABS.map(([k, t]) => `<a href="javascript:" data-t="${k}" class="${k === tab ? 'on' : ''}">${t}</a>`).join('')}</nav><div id="tab"></div>`;
  const acts = $('#acts');
  acts.innerHTML = `<button class="sec sm" id="usb">فحص عبر USB</button><button class="sec sm" id="phone">الفحص التفاعلي على الجوال</button>` +
    (NEXT[o.status] || []).map(s => `<button class="sm ${['cancelled', 'rejected'].includes(s) ? 'danger' : ''}" data-st="${s}">← ${L.order[s]}</button>`).join('');
  $('#usb').onclick = async () => { await q(sb.from('orders').update({ agent_pending: true }).eq('id', o.id));
    toast('تم إرسال الطلب لبرنامج الفحص. وصّل الآيفون بكمبيوتر المحل.'); pollAgent(o.id); };
  $('#phone').onclick = () => phoneQR(o);
  $$('[data-st]', acts).forEach(b => b.onclick = async () => {
    const s = b.dataset.st;
    const pl = O.lines.filter(l => l.kind === 'part');
    if (s === 'ready' && pl.length && !pl.some(l => l.used)) toast('تنبيه: لم يُسجل الفني القطع المستخدمة فعلاً');
    if (s === 'delivered' && settings().require_photos && ['repair', 'recheck'].includes(o.flow) && missingPhotos(O.photos, O.overrides, 'after').length)
      return toast('صوّر الجهاز بعد الإصلاح قبل التسليم (أو تجاوز بصلاحية المدير)', true);
    await q(sb.from('orders').update({ status: s }).eq('id', o.id)); order(o.id, tab);
  });
  $$('[data-t]').forEach(a => a.onclick = () => { sessionStorage.setItem('tx_tab', a.dataset.t); order(o.id, a.dataset.t); });
  await ({ tests: tabTests, parts: tabParts, photos: tabPhotos, grade: tabGrade, repair: tabRepair, price: tabPrice, docs: tabDocs, log: tabLog }[tab] || tabTests)();
}
function pollAgent(id) {
  let n = 0; const t = setInterval(async () => {
    const r = (await sb.from('orders').select('agent_pending').eq('id', id).single()).data;
    if (!r?.agent_pending) { clearInterval(t); toast('وصلت قراءات الجهاز من USB'); if (location.hash.includes(id)) order(id, 'tests'); }
    if (++n > 120) clearInterval(t);
  }, 3000);
}
function phoneQR(o) {
  const url = `${BASE}check.html?t=${o.check_token}`;
  const m = modal(`<h2>الفحص التفاعلي على شاشة الآيفون</h2><p class="muted">افتح الكاميرا في الآيفون الذي يتم فحصه وامسح الرمز، أو افتح الرابط في Safari.</p>
   <div id="qr" style="display:grid;place-items:center;padding:12px"></div><p dir="ltr" class="small" style="word-break:break-all">${esc(url)}</p>
   <div class="row"><button id="cp">نسخ الرابط</button><button class="sec" id="rf">تحديث النتائج</button></div>`);
  try { new QRCode($('#qr', m.el), { text: url, width: 220, height: 220 }); } catch (e) { $('#qr', m.el).textContent = 'تعذر إنشاء QR'; }
  $('#cp', m.el).onclick = () => navigator.clipboard?.writeText(url).then(() => toast('تم النسخ'), () => toast('انسخ الرابط يدوياً', true));
  $('#rf', m.el).onclick = () => { m.close(); order(o.id, 'tests'); };
}

function valueText(code, v) {
  if (!v) return '';
  const m = {
    bat_health: () => v.pct != null ? `${v.pct}% (${v.max_mah ?? '—'}/${v.design_mah ?? '—'} mAh) · ${L.battery[v.class] || ''}` : '',
    bat_cycles: () => v.cycles != null ? `${v.cycles} دورة` : '', bat_temp: () => v.c != null ? `${v.c}°` : '',
    dev_activation: () => v.state || '', dev_findmy: () => v.enabled === true ? 'مفعّل' : v.enabled === false ? 'غير مفعّل' : '',
    dev_panics: () => v.count != null ? `${v.count} خلال 30 يوماً` : '', dev_imei: () => v.imei || '', dev_serial: () => v.serial || '',
    dev_ios: () => v.ios || '', dev_storage: () => v.gb ? v.gb + 'GB' : '', dev_model: () => v.product_type || '',
    scr_touch: () => v.coverage != null ? `تغطية ${v.coverage}% · ${v.dead ?? 0} منطقة لم تستجب` : '',
    scr_multitouch: () => v.max != null ? `أقصى ${v.max} أصابع` : '', con_gps: () => v.accuracy ? `دقة ${Math.round(v.accuracy)} م` : '',
  }[code];
  const t = m ? m() : '';
  return t || (typeof v === 'object' ? Object.entries(v).filter(([k]) => k !== 'note').map(([k, x]) => `${k}: ${typeof x === 'object' ? JSON.stringify(x) : x}`).join(' · ') : String(v));
}

async function tabTests() {
  const { o } = O, d = o.devices || {};
  const tests = testsFor(catalog, o.flow, d.product_type);
  const R = Object.fromEntries(O.results.map(r => [r.test_code, r]));
  const P = Object.fromEntries(O.parentResults.map(r => [r.test_code, r]));
  const secs = [...new Set(tests.map(t => t.section))];
  $('#tab').innerHTML = (O.o.parent_order_id ? '<div class="alert info">إعادة فحص: تظهر نتيجة الفحص قبل الإصلاح بجانب كل اختبار للمقارنة.</div>' : '') +
   '<div class="alert info">النتيجة الآلية تأتي من USB، والتفاعلية من شاشة الجوال. أي تعديل يدوي يُسجَّل مصدره «يدوي» باسمك.</div>' +
   secs.map(s => `<div class="card"><h2>${L.section[s]}</h2>${tests.filter(t => t.section === s).map(t => {
    const r = R[t.code]; const st = r?.status || 'not_run';
    return `<div class="test" data-c="${t.code}"><div><div class="row"><b>${esc(t.name_ar)}</b>${t.critical ? '<span class="pill s-fail">حرج</span>' : ''}
        <span class="src">${L.source[t.method]}</span></div>
      <div class="small muted">${esc(t.desc_ar)} · <b>طريقة التنفيذ:</b> ${esc(t.how_ar)}</div>
      <div class="row small" style="margin-top:4px">${pill(st)}${r ? `<span class="src">${L.source[r.source]}</span><span class="muted">${fmtDate(r.tested_at)}</span>` : ''}
        ${r?.value ? `<span>${esc(valueText(t.code, r.value))}</span>` : ''}
        ${P[t.code] ? `<span class="muted">قبل الإصلاح:</span>${pill(P[t.code].status)}` : ''}</div>
      ${r?.notes ? `<div class="small">ملاحظة: ${esc(r.notes)}</div>` : ''}</div>
     <div class="ctl"><select data-k="status">${opts(L.status, st)}</select><input data-k="repair_cost" type="number" placeholder="تكلفة الإصلاح المحتملة" value="${r?.repair_cost ?? ''}">
       <input class="wide" data-k="notes" placeholder="ملاحظات الموظف" value="${esc(r?.notes || '')}"><button class="sm wide" data-save>حفظ النتيجة</button></div></div>`;
   }).join('')}</div>`).join('');
  $$('[data-save]').forEach(b => b.onclick = async () => {
    const row = b.closest('.test'), code = row.dataset.c, prev = R[code];
    const v = k => $(`[data-k=${k}]`, row).value;
    const changedStatus = !prev || prev.status !== v('status');
    await q(sb.from('test_results').upsert({ order_id: O.o.id, test_code: code, status: v('status'),
      source: changedStatus ? 'manual' : prev.source, value: changedStatus ? null : prev.value,
      notes: v('notes') || null, repair_cost: v('repair_cost') === '' ? null : +v('repair_cost'), tested_by: me.id, tested_at: new Date().toISOString() },
      { onConflict: 'order_id,test_code' }));
    if (O.o.status === 'received') await q(sb.from('orders').update({ status: 'inspecting' }).eq('id', O.o.id));
    toast('تم الحفظ'); order(O.o.id, 'tests');
  });
}

async function tabParts() {
  const P = Object.fromEntries(O.parts.map(p => [p.part, p]));
  $('#tab').innerHTML = `<div class="card"><h2>تاريخ القطع وحالتها</h2>
   <div class="alert info">افتح في الجهاز: الإعدادات ← عام ← حول ← «تاريخ القطع والخدمة» (Parts & Service History) وسجّل ما يظهر. لا تعتبر القطعة أصلية لمجرد أنها تعمل.</div>
   <table><thead><tr><th>القطعة</th><th>الحالة</th><th>ملاحظات</th><th></th></tr></thead><tbody>${Object.entries(L.part).map(([k, v]) => `<tr data-p="${k}">
    <td>${v}</td><td><select>${opts(L.partState, P[k]?.state || 'unverifiable')}</select></td><td><input value="${esc(P[k]?.notes || '')}"></td>
    <td><button class="sm">حفظ</button> ${P[k] ? `<span class="src">${L.source[P[k].source]}</span>` : '<span class="muted small">لم يُسجل</span>'}</td></tr>`).join('')}</tbody></table></div>`;
  $$('tr[data-p] button').forEach(b => b.onclick = async () => {
    const tr = b.closest('tr');
    await q(sb.from('part_history').upsert({ order_id: O.o.id, part: tr.dataset.p, state: $('select', tr).value, notes: $('input', tr).value || null,
      source: 'manual', by_user: me.id, at: new Date().toISOString() }, { onConflict: 'order_id,part' }));
    toast('تم الحفظ'); order(O.o.id, 'parts');
  });
}

// ------------------------------------------------------------------ photos & defects
async function signed(paths) {
  if (!paths.length) return {};
  const { data } = await sb.storage.from('testera-photos').createSignedUrls(paths, 3600);
  return Object.fromEntries((data || []).map(x => [x.path, x.signedUrl]));
}
async function shrink(file) {
  const img = await createImageBitmap(file); const s = Math.min(1, 1600 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = img.width * s; c.height = img.height * s;
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
}
async function tabPhotos() {
  const phase = sessionStorage.getItem('tx_phase') || 'before';
  const ph = O.photos.filter(p => p.phase === phase);
  const urls = await signed(O.photos.map(p => p.path));
  const miss = missingPhotos(O.photos, O.overrides, phase);
  const slots = [...PHOTO_SLOTS, ['damage', 'منطقة متضررة (اختياري، يمكن أكثر من صورة)']];
  $('#tab').innerHTML = `<div class="card"><div class="row"><h2 style="margin:0">التصوير الإلزامي</h2><div class="sp"></div>
    <select id="phase" style="width:auto">${opts({ before: 'قبل الفحص / الاستلام', after: 'بعد الإصلاح' }, phase)}</select></div>
   ${miss.length ? `<div class="alert warn" style="margin-top:10px">باقي ${miss.length} صور إلزامية. التجاوز بصلاحية المدير فقط مع تسجيل السبب.</div>` : '<div class="alert ok" style="margin-top:10px">اكتملت الصور الإلزامية</div>'}
   <div class="photos">${slots.map(([s, t]) => { const mine = ph.filter(p => p.slot === s); const ov = O.overrides.find(x => x.slot === s && x.phase === phase);
     return `<div class="ph ${mine.length ? 'done' : ov ? 'skip' : ''}">${mine.map(p => `<img src="${esc(urls[p.path] || '')}" data-ph="${p.id}" alt="${esc(t)}">`).join('')}
      <div><b>${esc(t)}</b></div>${ov ? `<div class="small" style="color:var(--warn)">تجاوز: ${esc(ov.reason)}</div>` : ''}
      <label class="btn sec sm" style="margin-top:6px">${mine.length ? 'صورة أخرى' : 'التقاط'}<input type="file" accept="image/*" capture="environment" data-slot="${s}" hidden></label>
      ${!mine.length && !ov && isMgr() && s !== 'damage' ? `<button class="sm sec" data-ov="${s}" style="margin-top:4px">تجاوز (مدير)</button>` : ''}</div>`; }).join('')}</div>
   <p class="muted small">اضغط على أي صورة لتحديد العيوب عليها.</p></div>
   <div class="card"><h2>العيوب المحددة (${O.defects.length})</h2>${O.defects.length ? `<div class="scroll"><table><thead><tr><th>النوع</th><th>الموقع</th><th>الشدة</th><th>الوصف</th><th>تكلفة الإصلاح</th><th>يؤثر على القيمة</th><th></th></tr></thead><tbody>
    ${O.defects.map(x => `<tr><td>${L.defect[x.type]}</td><td>${esc(x.location || '')}</td><td>${L.severity[x.severity]}</td><td>${esc(x.description || '')}</td><td>${sar(x.repair_cost)}</td>
      <td>${x.affects_value ? 'نعم' : 'لا'}</td><td><button class="sm danger" data-del="${x.id}">حذف</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">لم تُحدد عيوب بعد.</p>'}</div>`;
  $('#phase').onchange = e => { sessionStorage.setItem('tx_phase', e.target.value); tabPhotos(); };
  $$('input[data-slot]').forEach(inp => inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    toast('جاري الرفع…');
    const blob = await shrink(f), path = `${me.shop_id}/${O.o.id}/${phase}-${inp.dataset.slot}-${Date.now()}.jpg`;
    const { error } = await sb.storage.from('testera-photos').upload(path, blob, { contentType: 'image/jpeg' });
    if (error) return toast(error.message, true);
    await q(sb.from('photos').insert({ order_id: O.o.id, slot: inp.dataset.slot, phase, path }));
    await loadOrder(O.o.id); tabPhotos();
  });
  $$('[data-ov]').forEach(b => b.onclick = async () => {
    const r = await ask('تجاوز صورة إلزامية', [{ name: 'reason', label: 'سبب التجاوز (يُسجل باسمك)', type: 'textarea', required: true }]);
    if (!r) return; await q(sb.from('photo_overrides').insert({ order_id: O.o.id, slot: b.dataset.ov, phase, reason: r.reason }));
    await loadOrder(O.o.id); tabPhotos();
  });
  $$('[data-ph]').forEach(img => img.onclick = () => annotate(O.photos.find(p => p.id === img.dataset.ph), img.src));
  $$('[data-del]').forEach(b => b.onclick = async () => { await q(sb.from('defects').delete().eq('id', b.dataset.del)); await loadOrder(O.o.id); tabPhotos(); });
}

function annotate(photo, src) {
  const m = modal(`<h2>تحديد العيوب على الصورة</h2>
   <div class="row" style="margin-bottom:8px">${[['circle', 'دائرة'], ['arrow', 'سهم'], ['rect', 'منطقة'], ['text', 'نص']].map(([k, t], i) =>
     `<button class="sm sec tool ${i ? '' : 'on'}" data-tool="${k}">${t}</button>`).join('')}<button class="sm sec" id="undo">تراجع</button></div>
   <div class="canvaswrap"><canvas id="cv"></canvas></div>
   <form id="df" style="margin-top:12px"><div class="grid">
    <div class="f"><label>نوع الضرر</label><select name="type">${opts(L.defect)}</select></div>
    <div class="f"><label>شدة الضرر</label><select name="severity">${opts(L.severity)}</select></div>
    <div class="f"><label>موقع العيب</label><input name="location" placeholder="مثال: الزاوية العلوية اليسرى"></div>
    <div class="f"><label>تكلفة الإصلاح</label><input name="repair_cost" type="number" step="any"></div>
    <div class="f"><label>يؤثر على قيمة الجهاز؟</label><select name="affects"><option value="true">نعم</option><option value="false">لا</option></select></div></div>
    <div class="f"><label>وصف الموظف</label><textarea name="description"></textarea></div>
    <div class="row"><button>حفظ العيب</button><button type="button" class="sec" id="cx">إغلاق</button></div></form>`);
  const cv = $('#cv', m.el), ctx = cv.getContext('2d'), img = new Image(); img.crossOrigin = 'anonymous';
  let tool = 'circle', shapes = [], drag = null;
  const draw = () => {
    ctx.drawImage(img, 0, 0, cv.width, cv.height); ctx.lineWidth = Math.max(3, cv.width / 220); ctx.strokeStyle = '#ff2d55'; ctx.fillStyle = '#ff2d55';
    ctx.font = `bold ${Math.max(18, cv.width / 30)}px sans-serif`;
    for (const s of [...shapes, drag].filter(Boolean)) {
      const [x1, y1, x2, y2] = [s.x1 * cv.width, s.y1 * cv.height, s.x2 * cv.width, s.y2 * cv.height];
      ctx.beginPath();
      if (s.t === 'circle') { ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2 + 1, Math.abs(y2 - y1) / 2 + 1, 0, 0, 7); ctx.stroke(); }
      else if (s.t === 'rect') { ctx.strokeRect(x1, y1, x2 - x1, y2 - y1); }
      else if (s.t === 'arrow') { ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); const a = Math.atan2(y2 - y1, x2 - x1), h = ctx.lineWidth * 5;
        ctx.beginPath(); ctx.moveTo(x2, y2); ctx.lineTo(x2 - h * Math.cos(a - .5), y2 - h * Math.sin(a - .5)); ctx.lineTo(x2 - h * Math.cos(a + .5), y2 - h * Math.sin(a + .5)); ctx.fill(); }
      else if (s.t === 'text') { ctx.fillText(s.text, x1, y1); }
    }
  };
  img.onload = () => { cv.width = img.naturalWidth; cv.height = img.naturalHeight; draw(); };
  img.onerror = () => toast('تعذر تحميل الصورة', true); img.src = src;
  const pos = e => { const b = cv.getBoundingClientRect(); return [(e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height]; };
  cv.onpointerdown = async e => {
    const [x, y] = pos(e);
    if (tool === 'text') { const r = await ask('نص على الصورة', [{ name: 't', label: 'النص', required: true }]); if (r) { shapes.push({ t: 'text', x1: x, y1: y, x2: x, y2: y, text: r.t }); draw(); } return; }
    drag = { t: tool, x1: x, y1: y, x2: x, y2: y }; cv.setPointerCapture(e.pointerId);
  };
  cv.onpointermove = e => { if (!drag) return; [drag.x2, drag.y2] = pos(e); draw(); };
  cv.onpointerup = () => { if (drag && (Math.abs(drag.x2 - drag.x1) > .01 || Math.abs(drag.y2 - drag.y1) > .01)) shapes.push(drag); drag = null; draw(); };
  $$('[data-tool]', m.el).forEach(b => b.onclick = () => { tool = b.dataset.tool; $$('[data-tool]', m.el).forEach(x => x.classList.toggle('on', x === b)); });
  $('#undo', m.el).onclick = () => { shapes.pop(); draw(); };
  $('#cx', m.el).onclick = () => m.close();
  $('#df', m.el).onsubmit = async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    if (!shapes.length) return toast('حدد مكان العيب على الصورة أولاً', true);
    await q(sb.from('defects').insert({ order_id: O.o.id, photo_id: photo.id, shapes, type: f.type, severity: f.severity, location: f.location || null,
      description: f.description || null, repair_cost: f.repair_cost === '' ? null : +f.repair_cost, affects_value: f.affects === 'true' }));
    toast('تم حفظ العيب'); shapes = []; draw(); await loadOrder(O.o.id); tabPhotos();
  };
}

// ------------------------------------------------------------------ grading
async function tabGrade() {
  const g = O.o.grade_detail;
  const L2 = { pass: 'سليم', fail: 'يوجد خلل', review: 'يحتاج مراجعة', partial: 'مكتمل جزئياً', not_tested: 'لم يُفحص' };
  const cls = { pass: 'pass', fail: 'fail', review: 'review', partial: 'unavailable', not_tested: 'not_run' };
  $('#tab').innerHTML = `<div class="card"><div class="row"><h2 style="margin:0">التقييم</h2><div class="sp"></div><button id="calc">احسب التقييم الآن</button></div>
   <p class="muted small">يُحسب من نتائج الاختبارات الفعلية والعيوب المحددة على الصور فقط، وفق قواعد وأوزان يعدّلها المدير من الإعدادات.</p>
   ${g ? `<div class="grid" style="margin-top:12px">
     <div class="stat"><span>التقييم الخارجي</span><b class="grade">${esc(O.o.external_grade || '—')}</b><span>${esc(L.external[O.o.external_grade] || 'لم يُقيَّم: لا صور ولا عيوب')}</span></div>
     <div class="stat"><span>التقييم التقني</span><b>${esc(L.technical[O.o.technical_grade] || 'اختبارات غير كافية')}</b><span>درجة ${Math.round((g.tech_score || 0) * 100)}%</span></div>
     <div class="stat"><span>التقييم النهائي</span><b>${esc(L.technical[O.o.final_grade] || '—')}</b><span>البطارية: ${L.battery[g.battery_class] || '—'}</span></div></div>
   ${(g.critical || []).length ? `<div class="alert bad" style="margin-top:12px">عيوب حرجة لا يخفيها التقييم: ${g.critical.map(esc).join(' · ')}</div>` : ''}
   ${(g.reasons || []).length ? `<div class="alert warn">سبب الدرجة — اختبارات بها خلل: ${g.reasons.map(esc).join(' · ')}</div>` : ''}
   <table style="margin-top:8px"><thead><tr><th>القسم</th><th>الحالة</th><th>سليم</th><th>خلل</th><th>مراجعة</th><th>لم يُفحص</th></tr></thead><tbody>
   ${Object.entries(g.sections || {}).map(([k, s]) => `<tr><td>${L.section[k] || k}</td><td>${pill(cls[s.status], L2[s.status])}</td><td>${s.pass ?? ''}</td><td>${s.fail ?? ''}</td><td>${s.review ?? ''}</td><td>${s.untested ?? ''}</td></tr>`).join('')}</tbody></table>
   <p class="small muted">العيوب الخارجية: شديدة ${g.defects?.severe ?? 0} · متوسطة ${g.defects?.moderate ?? 0} · بسيطة ${g.defects?.minor ?? 0} · آخر حساب ${fmtDate(g.computed_at)}</p>` : '<p class="muted">لم يُحسب التقييم بعد.</p>'}</div>`;
  $('#calc').onclick = async () => { await q(sb.rpc('tx_grade', { p_order: O.o.id })); order(O.o.id, 'grade'); };
}

// ------------------------------------------------------------------ repair calculator & workflow
async function tabRepair() {
  const pt = O.o.devices?.product_type;
  const cat = await q(sb.from('parts_catalog').select('*, suppliers(name)').or(`product_type.eq.${pt},product_type.is.null`).order('name'));
  const t = repairTotals(O.lines, settings().vat_rate);
  const techs = await q(sb.from('profiles').select('id,full_name,role').in('role', ['technician', 'manager']).eq('active', true));
  $('#tab').innerHTML = `<div class="card"><h2>حاسبة تكلفة الإصلاح</h2><div class="scroll"><table><thead><tr><th>النوع</th><th>البيان</th><th>الكمية</th>${isMgr() ? '<th>التكلفة على المحل</th>' : ''}<th>السعر للعميل</th><th>رُكّبت فعلاً</th><th></th></tr></thead><tbody>
   ${O.lines.map(l => `<tr><td>${L.kind[l.kind]}</td><td>${esc(l.description)}</td><td>${l.qty}</td>${isMgr() ? `<td>${sar(l.unit_cost)}</td>` : ''}<td>${sar(l.unit_price)}</td>
    <td>${l.kind === 'part' ? `<input type="checkbox" data-used="${l.id}" ${l.used ? 'checked' : ''} style="width:auto">` : ''}</td><td><button class="sm danger" data-dl="${l.id}">حذف</button></td></tr>`).join('') || `<tr><td colspan="7" class="muted">لا توجد بنود</td></tr>`}</tbody></table></div>
   <form id="add" class="grid" style="margin-top:12px"><div class="f"><label>النوع</label><select name="kind">${opts(L.kind)}</select></div>
    <div class="f"><label>من قائمة القطع (اختياري)</label><select name="part"><option value="">—</option>${cat.map(p =>
      `<option value="${p.id}">${esc(p.name)} · ${L.quality[p.quality]} · ${esc(p.suppliers?.name || '')} · ${sar(p.sell_price)} (متوفر ${p.qty})</option>`).join('')}</select></div>
    <div class="f"><label>البيان</label><input name="description"></div><div class="f"><label>الكمية</label><input name="qty" type="number" value="1" step="any"></div>
    <div class="f"><label>التكلفة على المحل</label><input name="unit_cost" type="number" step="any" value="0"></div>
    <div class="f"><label>السعر للعميل</label><input name="unit_price" type="number" step="any" value="0"></div><div class="f"><label>&nbsp;</label><button>إضافة بند</button></div></form></div>
   <div class="g2"><div class="card"><h2>الإجمالي</h2>${[['إجمالي قطع الغيار', t.partsPrice], ['إجمالي أجور الفنيين', t.labor], ['المصاريف الأخرى', t.other], ['الخصومات', -t.discount],
     ['الصافي قبل الضريبة', t.subtotal], [`الضريبة (${settings().vat_rate}%)`, t.vat]].map(([k, v]) => `<div class="row" style="justify-content:space-between"><span>${k}</span><b>${sar(v)}</b></div>`).join('')}
     <div class="row" style="justify-content:space-between;margin-top:8px"><span>سعر الإصلاح المقترح للعميل</span><span class="big">${sar(t.total)}</span></div>
     ${isMgr() ? `<p class="small muted">إجمالي التكلفة على المحل ${sar(t.costTotal)} · هامش ربح المحل ${sar(t.margin)}</p>` : ''}</div>
    <div class="card"><h2>مسار الصيانة</h2><div class="f"><label>الفني المسؤول</label><select id="tech"><option value="">—</option>${techs.map(x =>
      `<option value="${x.id}" ${x.id === O.o.technician_id ? 'selected' : ''}>${esc(x.full_name)}</option>`).join('')}</select></div>
     <div class="row"><button id="quote" class="sec">إصدار عرض سعر للعميل</button><button id="acc" class="sec">العميل وافق</button><button id="rej" class="danger">العميل رفض</button></div>
     ${O.o.quote?.type === 'repair' ? `<p class="small">آخر عرض سعر: ${sar(O.o.quote.total)} · ${fmtDate(O.o.quote.at)}</p>` : ''}
     ${O.o.customer_decision ? `<p class="small">قرار العميل: <b>${O.o.customer_decision === 'accepted' ? 'موافق' : 'رافض'}</b> ${esc(O.o.decision_reason || '')}</p>` : ''}
     <button id="re" class="sec" style="margin-top:8px">إنشاء طلب إعادة فحص بعد الإصلاح</button></div></div>`;
  const f = $('#add');
  f.part.onchange = () => { const p = cat.find(x => x.id === f.part.value); if (!p) return;
    f.kind.value = 'part'; f.description.value = p.name; f.unit_cost.value = p.cost_price; f.unit_price.value = p.sell_price;
    if (Number(p.install_fee) > 0) toast(`أجرة تركيب مقترحة ${sar(p.install_fee)}: أضفها كبند أجرة فني`); };
  f.onsubmit = async e => { e.preventDefault(); const v = Object.fromEntries(new FormData(f));
    if (!v.description) return toast('اكتب البيان', true);
    await q(sb.from('repair_lines').insert({ order_id: O.o.id, kind: v.kind, part_id: v.part || null, description: v.description, qty: +v.qty || 1,
      unit_cost: +v.unit_cost || 0, unit_price: +v.unit_price || 0 })); await loadOrder(O.o.id); tabRepair(); };
  $$('[data-dl]').forEach(b => b.onclick = async () => { await q(sb.from('repair_lines').delete().eq('id', b.dataset.dl)); await loadOrder(O.o.id); tabRepair(); });
  $$('[data-used]').forEach(c => c.onchange = async () => { await q(sb.from('repair_lines').update({ used: c.checked }).eq('id', c.dataset.used)); toast('تم تسجيل القطعة'); });
  $('#tech').onchange = async e => { await q(sb.from('orders').update({ technician_id: e.target.value || null }).eq('id', O.o.id)); toast('تم التحويل للفني'); };
  $('#quote').onclick = async () => { await q(sb.from('orders').update({ quote: { type: 'repair', ...t, lines: O.lines.length, at: new Date().toISOString() },
      status: ['received', 'inspecting'].includes(O.o.status) ? 'awaiting_approval' : O.o.status }).eq('id', O.o.id));
    window.open(`report.html?id=${O.o.id}&doc=quote`, '_blank'); order(O.o.id, 'repair'); };
  $('#acc').onclick = async () => { await q(sb.from('orders').update({ customer_decision: 'accepted', status: O.o.status === 'awaiting_approval' ? 'in_repair' : O.o.status }).eq('id', O.o.id)); order(O.o.id, 'repair'); };
  $('#rej').onclick = async () => { const r = await ask('رفض العميل', [{ name: 'reason', label: 'سبب الرفض', type: 'textarea', required: true }]); if (!r) return;
    await q(sb.from('orders').update({ customer_decision: 'rejected', decision_reason: r.reason, status: 'rejected' }).eq('id', O.o.id)); order(O.o.id, 'repair'); };
  $('#re').onclick = async () => { const n = await q(sb.from('orders').insert({ flow: 'recheck', customer_id: O.o.customer_id, device_id: O.o.device_id, parent_order_id: O.o.id,
      received_condition: 'إعادة فحص بعد الإصلاح', powers_on: true, testable: true }).select().single()); toast('طلب إعادة الفحص ' + n.order_no); location.hash = '#/o/' + n.id; };
}

// ------------------------------------------------------------------ market & purchase pricing
async function tabPrice() {
  const d = O.o.devices || {}, s = settings();
  if (!d.product_type || !d.storage_gb) { $('#tab').innerHTML = '<div class="alert warn">حدد الموديل والسعة للجهاز أولاً (من الاستلام أو فحص USB).</div>'; return; }
  const mk = await q(sb.rpc('tx_market', { p_product: d.product_type, p_storage: d.storage_gb, p_condition: null }));
  const t = repairTotals(O.lines, 0);
  const testCost = O.results.reduce((a, r) => a + (Number(r.repair_cost) || 0), 0) + O.defects.reduce((a, x) => a + (Number(x.repair_cost) || 0), 0);
  const saved = O.o.quote?.type === 'purchase' ? O.o.quote.inputs : null;
  const inp = saved || { expected_sale: mk.avg || '', parts: t.partsCost || testCost || 0, labor: t.labor || 0, expenses: s.pricing.expenses,
    margin: s.pricing.margin, risk: s.pricing.risk, extra_margin: s.pricing.conservative_extra_margin };
  const isBuy = O.o.flow === 'purchase';
  $('#tab').innerHTML = `<div class="card"><h2>سعر السوق — ${esc(d.model_name || d.product_type)} ${d.storage_gb}GB</h2>
   ${mk.count ? `<div class="grid"><div class="stat"><span>أقل سعر موثق</span><b>${sar(mk.min)}</b></div><div class="stat"><span>متوسط السعر</span><b>${sar(mk.avg)}</b></div>
     <div class="stat"><span>أعلى سعر موثق</span><b>${sar(mk.max)}</b></div><div class="stat"><span>آخر تحديث</span><b style="font-size:18px">${esc(mk.last_update)}</b><span>${mk.count} سعر خلال ${mk.days} يوماً</span></div></div>
     <details style="margin-top:10px"><summary>المصادر</summary><table>${mk.sources.map(x => `<tr><td>${esc(x.source)}</td><td>${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">رابط</a>` : '—'}</td>
       <td>${sar(x.price)}</td><td>${L.condition[x.condition]}</td><td>${esc(x.date)}</td><td>موثوقية ${L.reliability[x.reliability]}</td></tr>`).join('')}</table></details>`
     : `<div class="alert warn">لا توجد بيانات سوق حديثة كافية، ويحتاج السعر إلى تحديث يدوي. ${isMgr() ? '<a href="#/market">أضف أسعاراً موثقة</a>' : 'اطلب من المدير إضافة أسعار.'}</div>`}</div>
   <div class="card"><h2>${isBuy ? 'محرك سعر الشراء' : 'سعر البيع المتوقع'}</h2><p class="muted small">سعر الشراء المقترح = سعر البيع المتوقع بعد الإصلاح − تكلفة القطع − أجرة الإصلاح − المصاريف − هامش الربح − مخصص المخاطر. أي تعديل يحدّث الأرقام فوراً.</p>
   <form id="pf" class="grid">${[['expected_sale', 'سعر البيع المتوقع بعد الإصلاح'], ['parts', 'تكلفة القطع'], ['labor', 'أجرة الإصلاح'], ['expenses', 'المصاريف'],
     ['margin', 'هامش الربح'], ['risk', 'مخصص المخاطر'], ['extra_margin', 'هامش إضافي للسعر المحافظ']].map(([k, l]) =>
     `<div class="f"><label>${l}</label><input name="${k}" type="number" step="any" value="${esc(inp[k] ?? '')}"></div>`).join('')}</form>
   <div class="g2" id="opts"></div></div>
   ${isBuy ? `<div class="card"><h2>قرار الشراء</h2>
     ${O.o.quote?.type === 'purchase' ? `<p class="small">عُرض على العميل ${sar(O.o.quote.offered)} في ${fmtDate(O.o.quote.at)}</p>` : ''}
     <div class="row"><button id="offer" class="sec">حفظ وعرض السعر على العميل</button><button id="yes" class="sec">العميل وافق</button><button id="no" class="danger">العميل رفض</button></div>
     ${O.o.customer_decision ? `<p>قرار العميل: <b>${O.o.customer_decision === 'accepted' ? 'موافق' : 'رافض'}</b> ${esc(O.o.decision_reason || '')}</p>` : ''}
     ${O.o.customer_decision === 'accepted' && O.o.status !== 'purchased' ? (isMgr() ? `<form id="ap" class="row" style="margin-top:10px"><div class="f"><label>قيمة الشراء الفعلية</label><input name="price" type="number" step="any" required value="${esc(O.o.quote?.offered ?? '')}"></div>
       <div class="f sp"><label>سبب اختلاف السعر عن المقترح (إن وجد)</label><input name="why" value="${esc(O.o.decision_reason || '')}"></div><button>اعتماد الشراء (مدير)</button></form>` : '<div class="alert info">بانتظار اعتماد المدير للشراء.</div>') : ''}
     ${O.o.status === 'purchased' ? `<div class="alert ok">تم الشراء بـ ${sar(O.o.actual_price)} واعتماد ${fmtDate(O.o.approved_at)} وأُضيف الجهاز للمخزون. <a href="report.html?id=${O.o.id}&doc=purchase" target="_blank">مستند الشراء</a></div>` : ''}</div>` : ''}`;
  const pf = $('#pf'); let cur;
  const calc = () => { const v = Object.fromEntries(new FormData(pf)); cur = { inputs: v, opts: purchaseOptions({ ...v, market_min: mk.count ? mk.min : null }) };
    $('#opts').innerHTML = isBuy ? Object.entries(cur.opts).map(([k, o]) => `<div class="opt ${k === 'medium' ? 'mid' : ''}"><h3>${o.label}</h3><p class="small muted">${o.note}</p>
      ${o.lines.map(([l, x]) => `<div class="row"><span>${l}</span><span>${x < 0 ? '− ' + sar(-x) : sar(x)}</span></div>`).join('')}
      <div class="row" style="border-top:1px solid var(--line);margin-top:6px;padding-top:6px"><b>السعر</b><span class="big">${sar(o.total)}</span></div></div>`).join('')
      : `<div class="opt mid"><h3>سعر البيع المتوقع</h3><span class="big">${sar(v.expected_sale)}</span><p class="small muted">يُكتب في شهادة الحالة وتقرير الفحص.</p></div>`; };
  pf.oninput = calc; calc();
  if (!isBuy) { const sv = document.createElement('button'); sv.textContent = 'حفظ سعر البيع المتوقع'; sv.className = 'sec'; $('#opts').after(sv);
    sv.onclick = async () => { await q(sb.from('orders').update({ quote: { type: 'sale', expected_sale: +cur.inputs.expected_sale || null, inputs: cur.inputs, at: new Date().toISOString() } }).eq('id', O.o.id)); toast('تم الحفظ'); }; return; }
  const snap = offered => ({ type: 'purchase', inputs: cur.inputs, suggested: { conservative: cur.opts.conservative.total, medium: cur.opts.medium.total, max: cur.opts.max.total },
    offered, expected_sale: +cur.inputs.expected_sale || 0, parts: +cur.inputs.parts || 0, labor: +cur.inputs.labor || 0, expenses: +cur.inputs.expenses || 0,
    market: mk.count ? { min: mk.min, avg: mk.avg, max: mk.max, count: mk.count, last: mk.last_update } : null, at: new Date().toISOString() });
  $('#offer').onclick = async () => { const r = await ask('السعر المعروض على العميل', [{ name: 'p', label: 'السعر', type: 'number', value: cur.opts.medium.total, required: true }]); if (!r) return;
    await q(sb.from('orders').update({ quote: snap(+r.p), status: ['received', 'inspecting'].includes(O.o.status) ? 'awaiting_approval' : O.o.status }).eq('id', O.o.id)); order(O.o.id, 'price'); };
  $('#yes').onclick = async () => { await q(sb.from('orders').update({ customer_decision: 'accepted' }).eq('id', O.o.id)); order(O.o.id, 'price'); };
  $('#no').onclick = async () => { const r = await ask('رفض الشراء', [{ name: 'why', label: 'سبب الرفض', type: 'textarea', required: true }]); if (!r) return;
    await q(sb.from('orders').update({ customer_decision: 'rejected', decision_reason: r.why, status: 'rejected' }).eq('id', O.o.id)); order(O.o.id, 'price'); };
  if ($('#ap')) $('#ap').onsubmit = async e => { e.preventDefault(); const v = Object.fromEntries(new FormData(e.target));
    const sug = O.o.quote?.suggested?.medium ?? cur.opts.medium.total;
    if (Math.abs(+v.price - sug) > 0.5 && !v.why.trim()) return toast('اكتب سبب اختلاف السعر عن المقترح', true);
    await q(sb.from('orders').update({ actual_price: +v.price, decision_reason: v.why || null, approved_by: me.id, status: 'purchased',
      quote: { ...(O.o.quote || snap(+v.price)), expected_sale: +cur.inputs.expected_sale || 0 } }).eq('id', O.o.id));
    await q(sb.from('devices').update({ in_stock: true }).eq('id', O.o.device_id));
    window.open(`report.html?id=${O.o.id}&doc=purchase`, '_blank'); order(O.o.id, 'price'); };
}

async function tabDocs() {
  const id = O.o.id;
  $('#tab').innerHTML = `<div class="card"><h2>التقارير والمستندات</h2><p class="muted">تُفتح جاهزة للطباعة، واحفظها PDF من نافذة الطباعة.</p>
   <div class="row"><button id="rep">إصدار تقرير الفحص (مع QR للتحقق)</button>
    <a class="btn sec" target="_blank" href="report.html?id=${id}&doc=receipt">إيصال الاستلام</a>
    <a class="btn sec" target="_blank" href="report.html?id=${id}&doc=certificate">شهادة حالة الجهاز</a>
    <a class="btn sec" target="_blank" href="report.html?id=${id}&doc=quote">عرض السعر</a>
    <a class="btn sec" target="_blank" href="report.html?id=${id}&doc=delivery">تقرير التسليم</a>
    ${O.o.status === 'purchased' ? `<a class="btn sec" target="_blank" href="report.html?id=${id}&doc=purchase">مستند الشراء</a>` : ''}</div>
   ${O.o.report_code ? `<p class="small">رمز التحقق: <b dir="ltr">${esc(O.o.report_code)}</b> · صدر ${fmtDate(O.o.report_issued_at)}</p>` : ''}</div>`;
  $('#rep').onclick = async () => { await q(sb.rpc('tx_issue_report', { p_order: id })); window.open(`report.html?id=${id}&doc=report`, '_blank'); order(id, 'docs'); };
}
async function tabLog() {
  $('#tab').innerHTML = `<div class="card"><h2>سجل الحالات</h2><table>${O.log.map(l => `<tr><td>${fmtDate(l.at)}</td><td>${esc(L.order[l.from_status] || '—')} ← ${esc(L.order[l.to_status])}</td></tr>`).join('')}</table></div>`;
}

// ------------------------------------------------------------------ device history
async function history() {
  view.innerHTML = `<h1>سجل الأجهزة</h1><form id="f" class="card row"><input name="s" placeholder="IMEI أو الرقم التسلسلي أو رقم الطلب" dir="ltr" required style="flex:1"><button>بحث</button></form><div id="res"></div>`;
  $('#f').onsubmit = async e => {
    e.preventDefault(); const s = new FormData(e.target).get('s').trim();
    let devs = await q(sb.from('devices').select('*').or(`imei.eq.${s},serial.eq.${s}`));
    if (!devs.length) { const o = (await sb.from('orders').select('device_id').eq('order_no', s).maybeSingle()).data; if (o?.device_id) devs = await q(sb.from('devices').select('*').eq('id', o.device_id)); }
    if (!devs.length) { $('#res').innerHTML = '<p class="muted">لا يوجد جهاز بهذا الرقم.</p>'; return; }
    const out = [];
    for (const d of devs) {
      const os = await q(sb.from('orders').select('*, customers(name), employee:profiles!orders_employee_id_fkey(full_name), technician:profiles!orders_technician_id_fkey(full_name)').eq('device_id', d.id).order('received_at'));
      const ids = os.map(o => o.id);
      const [res, lines, parts, photos] = ids.length ? await Promise.all([q(sb.from('test_results').select('order_id,status').in('order_id', ids)),
        q(sb.from('repair_lines').select('*').in('order_id', ids)), q(sb.from('part_history').select('*').in('order_id', ids)), q(sb.from('photos').select('order_id').in('order_id', ids))]) : [[], [], [], []];
      out.push(`<div class="card"><h2>${esc(d.model_name || d.product_type)} ${d.storage_gb || ''}GB · <span dir="ltr">${esc(d.imei || '')} ${esc(d.serial || '')}</span> ${d.in_stock ? pill('pass', 'في المخزون') : ''}</h2>
       <div class="scroll"><table><thead><tr><th>الطلب</th><th>التاريخ</th><th>العملية</th><th>الحالة</th><th>العميل</th><th>الموظف / الفني</th><th>أعطال</th><th>الصور</th><th>إصلاح</th><th>شراء</th><th>التقييم</th></tr></thead><tbody>
       ${os.map(o => { const rs = res.filter(r => r.order_id === o.id), ls = lines.filter(l => l.order_id === o.id);
         return `<tr class="click" data-id="${o.id}"><td dir="ltr">${esc(o.order_no)}</td><td>${fmtDate(o.received_at)}</td><td>${L.flow[o.flow]}</td><td>${L.order[o.status]}</td><td>${esc(o.customers?.name)}</td>
          <td>${esc(o.employee?.full_name || '')}${o.technician ? ' / ' + esc(o.technician.full_name) : ''}</td><td>${rs.filter(r => r.status === 'fail').length}</td>
          <td>${photos.filter(p => p.order_id === o.id).length}</td><td>${ls.length ? sar(repairTotals(ls, 0).subtotal) : '—'}</td><td>${o.actual_price ? sar(o.actual_price) : '—'}</td><td>${esc(L.technical[o.final_grade] || '—')}</td></tr>`; }).join('')}</tbody></table></div>
       ${parts.length ? `<p class="small">القطع: ${parts.map(p => `${L.part[p.part]}: ${L.partState[p.state]}`).join(' · ')}</p>` : ''}</div>`);
    }
    $('#res').innerHTML = out.join('');
    $$('tr.click').forEach(tr => tr.onclick = () => location.hash = '#/o/' + tr.dataset.id);
  };
}

// ------------------------------------------------------------------ parts & suppliers
async function parts() {
  const [sup, cat] = await Promise.all([q(sb.from('suppliers').select('*').order('name')), q(sb.from('parts_catalog').select('*, suppliers(name)').order('name'))]);
  const mName = pt => models.find(m => m.product_type === pt)?.marketing_name || (pt ? pt : 'كل الموديلات');
  const groups = {}; cat.forEach(p => { const k = p.part_key + '|' + (p.product_type || ''); (groups[k] = groups[k] || []).push(p); });
  view.innerHTML = `<div class="row"><h1>قطع الغيار والموردون</h1><div class="sp"></div>${isMgr() ? '<button id="np">+ قطعة</button><button class="sec" id="ns">+ مورد</button>' : ''}</div>
   <div class="card scroll"><table class="stack"><thead><tr><th>القطعة</th><th>الموديل</th><th>الجودة</th><th>المورد</th><th>سعر الشراء</th><th>سعر البيع</th><th>التركيب</th><th>الضمان</th><th>الكمية</th><th>آخر تحديث</th><th></th></tr></thead><tbody>
   ${cat.map(p => `<tr><td>${esc(p.name)}</td><td>${esc(mName(p.product_type))}</td><td>${L.quality[p.quality]}</td><td>${esc(p.suppliers?.name || '—')}</td><td>${sar(p.cost_price)}</td><td>${sar(p.sell_price)}</td>
     <td>${sar(p.install_fee)}</td><td>${p.warranty_days} يوم</td><td>${p.qty}</td><td>${fmtDate(p.updated_at)}</td><td>${isMgr() ? `<button class="sm sec" data-e="${p.id}">تعديل</button>` : ''} <button class="sm sec" data-h="${p.id}">السجل</button></td></tr>`).join('') || '<tr><td class="muted">لا توجد قطع بعد</td></tr>'}</tbody></table></div>
   <div class="card"><h2>مقارنة الموردين</h2>${Object.values(groups).filter(g => g.length > 1).map(g => `<h3>${esc(g[0].part_key)} · ${esc(mName(g[0].product_type))}</h3><table>${g.sort((a, b) => a.cost_price - b.cost_price)
     .map((p, i) => `<tr><td>${esc(p.suppliers?.name || '—')}</td><td>${L.quality[p.quality]}</td><td>${sar(p.cost_price)} ${i === 0 ? pill('pass', 'الأقل') : ''}</td><td>ضمان ${p.warranty_days} يوم</td><td>متوفر ${p.qty}</td></tr>`).join('')}</table>`).join('') || '<p class="muted">تظهر المقارنة عندما تتوفر نفس القطعة من أكثر من مورد.</p>'}</div>
   <div class="card"><h2>الموردون</h2><table>${sup.map(s => `<tr><td>${esc(s.name)}</td><td dir="ltr">${esc(s.phone || '')}</td><td>${esc(s.notes || '')}</td></tr>`).join('') || '<tr><td class="muted">—</td></tr>'}</table></div>`;
  const partForm = p => ask(p ? 'تعديل قطعة' : 'قطعة جديدة', [
    { name: 'name', label: 'اسم القطعة', value: p?.name, required: true },
    { name: 'part_key', label: 'نوع القطعة', type: 'select', options: { screen: 'شاشة', battery: 'بطارية', rear_camera: 'كاميرا خلفية', front_camera: 'كاميرا أمامية', charging_port: 'منفذ شحن', speaker: 'سماعة', microphone: 'مايك', face_id: 'Face ID', back_glass: 'ظهر', buttons: 'أزرار', board_repair: 'إصلاح لوحة', other: 'أخرى' }, value: p?.part_key },
    { name: 'product_type', label: 'الموديل المتوافق', type: 'select', options: { '': 'كل الموديلات', ...Object.fromEntries(models.map(m => [m.product_type, m.marketing_name])) }, value: p?.product_type || '' },
    { name: 'quality', label: 'درجة الجودة', type: 'select', options: L.quality, value: p?.quality },
    { name: 'supplier_id', label: 'المورد', type: 'select', options: { '': '—', ...Object.fromEntries(sup.map(s => [s.id, s.name])) }, value: p?.supplier_id || '' },
    { name: 'cost_price', label: 'سعر الشراء', type: 'number', value: p?.cost_price, required: true }, { name: 'sell_price', label: 'سعر البيع', type: 'number', value: p?.sell_price, required: true },
    { name: 'install_fee', label: 'أجرة التركيب', type: 'number', value: p?.install_fee ?? 0 }, { name: 'warranty_days', label: 'الضمان (أيام)', type: 'number', value: p?.warranty_days ?? 0 },
    { name: 'qty', label: 'الكمية المتاحة', type: 'number', value: p?.qty ?? 0 }]);
  const clean = v => ({ ...v, product_type: v.product_type || null, supplier_id: v.supplier_id || null, cost_price: +v.cost_price, sell_price: +v.sell_price,
    install_fee: +v.install_fee || 0, warranty_days: +v.warranty_days || 0, qty: +v.qty || 0 });
  if ($('#np')) $('#np').onclick = async () => { const v = await partForm(); if (v) { await q(sb.from('parts_catalog').insert(clean(v))); parts(); } };
  if ($('#ns')) $('#ns').onclick = async () => { const v = await ask('مورد جديد', [{ name: 'name', label: 'الاسم', required: true }, { name: 'phone', label: 'الجوال' }, { name: 'notes', label: 'ملاحظات', type: 'textarea' }]);
    if (v) { await q(sb.from('suppliers').insert(v)); parts(); } };
  $$('[data-e]').forEach(b => b.onclick = async () => { const v = await partForm(cat.find(p => p.id === b.dataset.e)); if (v) { await q(sb.from('parts_catalog').update(clean(v)).eq('id', b.dataset.e)); parts(); } });
  $$('[data-h]').forEach(b => b.onclick = async () => { const h = await q(sb.from('part_price_history').select('*').eq('part_id', b.dataset.h).order('changed_at', { ascending: false }));
    modal(`<h2>سجل تغير الأسعار</h2><table><tr><th>التاريخ</th><th>سعر الشراء</th><th>سعر البيع</th></tr>${h.map(x => `<tr><td>${fmtDate(x.changed_at)}</td><td>${sar(x.cost_price)}</td><td>${sar(x.sell_price)}</td></tr>`).join('')}</table>`); });
}

// ------------------------------------------------------------------ market prices
async function market() {
  const rows = await q(sb.from('market_listings').select('*').order('collected_at', { ascending: false }).limit(500));
  const mName = pt => models.find(m => m.product_type === pt)?.marketing_name || pt;
  view.innerHTML = `<div class="row"><h1>أسعار السوق السعودي</h1><div class="sp"></div>${isMgr() ? '<button id="add">+ سعر موثق</button>' : ''}</div>
   <div class="alert info">لا يخترع النظام أي سعر. كل سعر يُدخله المدير مع المصدر والرابط وتاريخ الجمع ودرجة الموثوقية. الأسعار الأقدم من ${settings().market_days} يوماً وذات الموثوقية المنخفضة لا تدخل في الحساب.</div>
   <div class="card scroll"><table class="stack"><thead><tr><th>الموديل</th><th>السعة</th><th>اللون</th><th>الحالة</th><th>السعر</th><th>المصدر</th><th>تاريخ الجمع</th><th>الموثوقية</th><th></th></tr></thead><tbody>
   ${rows.map(r => { const old = (Date.now() - new Date(r.collected_at)) / 864e5 > settings().market_days;
     return `<tr style="${old ? 'opacity:.55' : ''}"><td>${esc(mName(r.product_type))}</td><td>${r.storage_gb}GB</td><td>${esc(r.color || '')}</td><td>${L.condition[r.condition]}</td><td>${sar(r.price)}</td>
      <td>${r.source_url ? `<a href="${esc(r.source_url)}" target="_blank" rel="noopener">${esc(r.source_name)}</a>` : esc(r.source_name)}</td><td>${esc(r.collected_at)} ${old ? '(قديم)' : ''}</td>
      <td>${L.reliability[r.reliability]}</td><td>${isMgr() ? `<button class="sm danger" data-d="${r.id}">حذف</button>` : ''}</td></tr>`; }).join('') || '<tr><td class="muted">لا توجد أسعار بعد</td></tr>'}</tbody></table></div>`;
  if ($('#add')) $('#add').onclick = async () => {
    const v = await ask('سعر سوق موثق', [
      { name: 'product_type', label: 'الموديل', type: 'select', options: Object.fromEntries(models.map(m => [m.product_type, m.marketing_name])) },
      { name: 'storage_gb', label: 'السعة (GB)', type: 'number', required: true }, { name: 'color', label: 'اللون (اختياري)' },
      { name: 'condition', label: 'حالة الجهاز المعروض', type: 'select', options: L.condition, value: 'good' },
      { name: 'price', label: 'السعر', type: 'number', required: true }, { name: 'source_name', label: 'اسم المصدر', required: true },
      { name: 'source_url', label: 'رابط المصدر' }, { name: 'collected_at', label: 'تاريخ جمع السعر', type: 'date', value: new Date().toLocaleDateString('en-CA'), required: true },
      { name: 'reliability', label: 'درجة الموثوقية', type: 'select', options: L.reliability, value: 'medium' }]);
    if (!v) return; await q(sb.from('market_listings').insert({ ...v, storage_gb: +v.storage_gb, price: +v.price, color: v.color || null, source_url: v.source_url || null })); market();
  };
  $$('[data-d]').forEach(b => b.onclick = async () => { await q(sb.from('market_listings').delete().eq('id', b.dataset.d)); market(); });
}

// ------------------------------------------------------------------ settings (manager)
async function settingsView() {
  if (!isMgr()) { view.innerHTML = '<div class="alert warn">الإعدادات للمدير فقط</div>'; return; }
  const s = settings(), staff = await q(sb.from('profiles').select('*').order('created_at'));
  const num = (path, label, v) => `<div class="f"><label>${label}</label><input type="number" step="any" data-p="${path}" value="${esc(v)}"></div>`;
  view.innerHTML = `<h1>الإعدادات</h1><div class="g2">
   <form class="card" id="shopf"><h2>بيانات المحل</h2>${[['name', 'اسم المحل'], ['phone', 'الجوال'], ['address', 'العنوان'], ['cr_number', 'السجل التجاري'], ['vat_number', 'الرقم الضريبي']]
     .map(([k, l]) => `<div class="f"><label>${l}</label><input name="${k}" value="${esc(shop[k] || '')}"></div>`).join('')}<button>حفظ</button></form>
   <div class="card"><h2>الموظفون والصلاحيات</h2><p class="small">رمز الانضمام للمحل: <b dir="ltr">${esc(shop.join_code)}</b> — يعطيه المدير للموظف ليسجل ثم ينضم.</p>
    <table>${staff.map(p => `<tr><td>${esc(p.full_name)}</td><td><select data-r="${p.id}" ${p.id === me.id ? 'disabled' : ''}>${opts(L.role, p.role)}</select></td>
      <td><label class="row" style="margin:0"><input type="checkbox" data-a="${p.id}" ${p.active ? 'checked' : ''} ${p.id === me.id ? 'disabled' : ''} style="width:auto"> نشط</label></td></tr>`).join('')}</table>
    <p class="small" style="margin-top:12px">مفتاح برنامج الفحص (USB) لهذا المحل — ضعه في إعدادات البرنامج على كمبيوتر المحل:</p><code dir="ltr" style="word-break:break-all">${esc(shop.agent_key)}</code></div>
   <form class="card" id="rules"><h2>قواعد التقييم والتسعير</h2>
    <h3>تصنيف البطارية (الحد الأدنى %)</h3><div class="grid">${num('battery.excellent', 'ممتازة', s.battery.excellent)}${num('battery.very_good', 'جيدة جداً', s.battery.very_good)}
     ${num('battery.good', 'جيدة', s.battery.good)}${num('battery.weak', 'ضعيفة (أقل منها: تحتاج استبدالاً)', s.battery.weak)}</div>
    <h3>التسعير الافتراضي</h3><div class="grid">${num('pricing.expenses', 'المصاريف', s.pricing.expenses)}${num('pricing.margin', 'هامش الربح', s.pricing.margin)}
     ${num('pricing.risk', 'مخصص المخاطر', s.pricing.risk)}${num('pricing.conservative_extra_margin', 'هامش إضافي للمحافظ', s.pricing.conservative_extra_margin)}
     ${num('vat_rate', 'نسبة الضريبة %', s.vat_rate)}${num('market_days', 'صلاحية سعر السوق (يوم)', s.market_days)}</div>
    <h3>أوزان أقسام التقييم التقني</h3><div class="grid">${Object.entries(s.weights || {}).map(([k, v]) => num('weights.' + k, L.section[k] || k, v)).join('')}</div>
    <h3>التقييم النهائي والخارجي</h3><div class="grid">${num('final.external_weight', 'وزن الخارجي', s.final?.external_weight ?? .4)}${num('final.technical_weight', 'وزن التقني', s.final?.technical_weight ?? .6)}
     ${num('external.b_minor_count', 'عدد العيوب البسيطة لتصبح B', s.external?.b_minor_count ?? 3)}</div>
    <label class="row"><input type="checkbox" id="rp" ${s.require_photos ? 'checked' : ''} style="width:auto"> الصور الإلزامية مطلوبة</label>
    <button style="margin-top:10px">حفظ القواعد</button></form></div>`;
  $('#shopf').onsubmit = async e => { e.preventDefault(); await q(sb.from('shops').update(Object.fromEntries(new FormData(e.target))).eq('id', me.shop_id)); await loadMe(); toast('تم الحفظ'); };
  $$('[data-r]').forEach(x => x.onchange = async () => { await q(sb.from('profiles').update({ role: x.value }).eq('id', x.dataset.r)); toast('تم تحديث الصلاحية'); });
  $$('[data-a]').forEach(x => x.onchange = async () => { await q(sb.from('profiles').update({ active: x.checked }).eq('id', x.dataset.a)); toast('تم التحديث'); });
  $('#rules').onsubmit = async e => {
    e.preventDefault(); const ns = JSON.parse(JSON.stringify(shop.settings || {}));
    for (const k of ['battery', 'pricing', 'weights', 'final', 'external']) ns[k] = { ...(s[k] || {}), ...(ns[k] || {}) };
    $$('[data-p]').forEach(i => { const [a, b] = i.dataset.p.split('.'); const v = Number(i.value); if (b) ns[a][b] = v; else ns[a] = v; });
    ns.require_photos = $('#rp').checked;
    const B = ns.battery; if (!(B.excellent > B.very_good && B.very_good > B.good && B.good > B.weak)) return toast('حدود البطارية يجب أن تكون تنازلية', true);
    await q(sb.from('shops').update({ settings: ns }).eq('id', me.shop_id)); await loadMe(); toast('تم حفظ القواعد (مسجلة في سجل التدقيق)');
  };
}

async function audit() {
  if (!isMgr()) { view.innerHTML = '<div class="alert warn">للمدير فقط</div>'; return; }
  const [rows, staff] = await Promise.all([q(sb.from('audit_log').select('*').order('at', { ascending: false }).limit(300)), q(sb.from('profiles').select('id,full_name'))]);
  const nm = id => staff.find(s => s.id === id)?.full_name || (id ? 'مستخدم' : 'النظام / الجوال / USB');
  const T = { orders: 'الطلبات', test_results: 'نتائج الفحص', part_history: 'القطع', defects: 'العيوب', repair_lines: 'بنود الإصلاح', parts_catalog: 'قطع الغيار',
    suppliers: 'الموردون', market_listings: 'أسعار السوق', profiles: 'الموظفون', photo_overrides: 'تجاوز الصور', customers: 'العملاء', devices: 'الأجهزة', shops: 'إعدادات المحل' };
  const A = { INSERT: 'إضافة', UPDATE: 'تعديل', DELETE: 'حذف' };
  view.innerHTML = `<h1>سجل التدقيق</h1><div class="card scroll"><table><thead><tr><th>الوقت</th><th>المستخدم</th><th>العملية</th><th>الجدول</th><th>التغييرات</th></tr></thead><tbody>
   ${rows.map(r => { const ch = r.old_data && r.new_data ? Object.keys(r.new_data).filter(k => k !== 'updated_at' && JSON.stringify(r.new_data[k]) !== JSON.stringify(r.old_data[k])) : [];
     return `<tr><td>${fmtDate(r.at)}</td><td>${esc(nm(r.actor))}</td><td>${A[r.action]}</td><td>${T[r.table_name] || r.table_name}</td>
      <td class="small">${ch.map(k => `${esc(k)}: ${esc(JSON.stringify(r.old_data[k])).slice(0, 60)} ← ${esc(JSON.stringify(r.new_data[k])).slice(0, 60)}`).join('<br>')}</td></tr>`; }).join('')}</tbody></table></div>`;
}

boot();
