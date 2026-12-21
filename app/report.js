// TESTERA printable documents: receipt | report | certificate | quote | purchase | delivery
import { L, sar, repairTotals, testsFor } from './calc.js';
const CFG = window.TESTERA_CONFIG; let KEY = CFG.key; try { KEY = KEY || localStorage.getItem('testera_key'); } catch (e) {}
const sb = supabase.createClient(CFG.url, KEY);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const P = new URLSearchParams(location.search), id = P.get('id'), doc = P.get('doc') || 'report';
const dt = d => d ? new Date(d).toLocaleString('ar-SA', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const BASE = location.href.replace(/[^/]*$/, '');
const TITLES = { receipt: 'إيصال استلام جهاز', report: 'تقرير فحص جهاز', certificate: 'شهادة حالة الجهاز', quote: 'عرض سعر إصلاح', purchase: 'مستند شراء جهاز مستعمل', delivery: 'تقرير تسليم جهاز' };
const el = document.getElementById('doc');

async function get(p) { const { data, error } = await p; if (error) throw error; return data; }
async function main() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { el.innerHTML = 'سجّل الدخول في تيستيرا أولاً ثم افتح المستند.'; return; }
  const o = await get(sb.from('orders').select('*, customers(*), devices(*), employee:profiles!orders_employee_id_fkey(full_name), technician:profiles!orders_technician_id_fkey(full_name), approver:profiles!orders_approved_by_fkey(full_name)').eq('id', id).single());
  const shop = await get(sb.from('my_shop').select('*').single());
  const [cat, res, parts, photos, defects, lines] = await Promise.all([
    get(sb.from('test_catalog').select('*').order('sort')), get(sb.from('test_results').select('*').eq('order_id', id)),
    get(sb.from('part_history').select('*').eq('order_id', id)), get(sb.from('photos').select('*').eq('order_id', id).order('created_at')),
    get(sb.from('defects').select('*').eq('order_id', id)), get(sb.from('repair_lines').select('*').eq('order_id', id))]);
  const d = o.devices || {}, c = o.customers || {}, g = o.grade_detail || {};
  const vat = shop.settings?.vat_rate ?? 15, t = repairTotals(lines, vat);
  document.title = `${TITLES[doc]} ${o.order_no}`;
  const head = `<header><div class="logo"><b>TESTERA</b><span>تيستيرا · ${esc(shop.name)}</span><div class="legend">${esc(shop.address || '')} ${shop.phone ? '· ' + esc(shop.phone) : ''}
     ${shop.cr_number ? '· س.ت ' + esc(shop.cr_number) : ''} ${shop.vat_number ? '· الرقم الضريبي ' + esc(shop.vat_number) : ''}</div></div>
    <div><h1>${TITLES[doc]}</h1><div>رقم الطلب: <b dir="ltr">${esc(o.order_no)}</b></div>${doc === 'report' && o.report_code ? `<div>رقم التقرير: <b dir="ltr">${esc(o.report_code)}</b></div>` : ''}
     <div>التاريخ: ${dt(doc === 'report' ? o.report_issued_at : new Date())}</div></div><div id="qr"></div></header>`;
  const info = `<h2>بيانات العميل والجهاز</h2><div class="kv">
    <div><b>العميل</b>${esc(c.name)}</div><div><b>الجوال</b><span dir="ltr">${esc(c.phone)}</span></div>${c.national_id ? `<div><b>الهوية</b>${esc(c.national_id)}</div>` : ''}
    <div><b>الجهاز</b>${esc(d.model_name || d.product_type || '—')}</div><div><b>السعة</b>${d.storage_gb ? d.storage_gb + 'GB' : '—'}</div><div><b>اللون</b>${esc(d.color || '—')}</div>
    <div><b>IMEI</b><span dir="ltr">${esc(d.imei || '—')}</span></div><div><b>الرقم التسلسلي</b><span dir="ltr">${esc(d.serial || '—')}</span></div><div><b>iOS</b>${esc(d.ios_version || '—')}</div>
    <div><b>نوع العملية</b>${L.flow[o.flow]}</div><div><b>تاريخ الاستلام</b>${dt(o.received_at)}</div><div><b>الموظف</b>${esc(o.employee?.full_name || '—')}</div></div>`;
  const R = Object.fromEntries(res.map(r => [r.test_code, r]));
  const tests = testsFor(cat, o.flow, d.product_type);
  const testsHtml = [...new Set(tests.map(x => x.section))].map(s => `<h2>${L.section[s]}</h2><table><tr><th>الاختبار</th><th>النتيجة</th><th>المصدر</th><th>القراءة / الملاحظة</th></tr>
    ${tests.filter(x => x.section === s).map(x => { const r = R[x.code]; const st = r?.status || 'not_run';
      return `<tr><td>${esc(x.name_ar)}</td><td class="st ${st}">${L.status[st]}</td><td>${r ? L.source[r.source] : '—'}</td>
       <td>${esc([r?.value && x.code === 'bat_health' && r.value.pct != null ? r.value.pct + '%' : '', r?.value && x.code === 'bat_cycles' ? r.value.cycles + ' دورة' : '',
         r?.value && x.code === 'scr_touch' && r.value.coverage != null ? 'تغطية ' + r.value.coverage + '%' : '', r?.notes || ''].filter(Boolean).join(' · '))}</td></tr>`; }).join('')}</table>`).join('');
  const counts = ['pass', 'fail', 'review', 'not_run', 'unavailable'].map(s => `${L.status[s]}: ${tests.filter(x => (R[x.code]?.status || 'not_run') === s).length}`).join(' · ');
  const legend = `<p class="legend">${counts}. يفرّق التقرير بين: اختبار نُفذ ونجح، نُفذ وفشل، يدوي، لم يُنفذ، تعذر تنفيذه. لا تُعرض نتيجة لاختبار لم يُنفذ.</p>`;
  const partsHtml = `<h2>القطع المستبدلة</h2><table>${Object.entries(L.part).map(([k, v]) => { const p = parts.find(x => x.part === k);
     return `<tr><td>${v}</td><td>${p ? L.partState[p.state] : 'لم يُتحقق'}</td><td>${p ? L.source[p.source] : ''}</td><td>${esc(p?.notes || '')}</td></tr>`; }).join('')}</table>`;
  const grades = `<h2>التقييم</h2><div class="grades"><div><span>الخارجي</span><b>${esc(o.external_grade || '—')}</b><span>${esc(L.external[o.external_grade] || 'لم يُقيَّم')}</span></div>
    <div><span>التقني</span><b>${esc(L.technical[o.technical_grade] || '—')}</b></div><div><span>النهائي</span><b>${esc(L.technical[o.final_grade] || '—')}</b><span>البطارية: ${L.battery[g.battery_class] || '—'}</span></div></div>
    ${(g.critical || []).length ? `<div class="crit">عيوب حرجة: ${g.critical.map(esc).join(' · ')}</div>` : ''}${(g.reasons || []).length ? `<p>اختبارات بها خلل: ${g.reasons.map(esc).join(' · ')}</p>` : ''}`;
  const defectsHtml = defects.length ? `<h2>العيوب المحددة</h2><table><tr><th>النوع</th><th>الموقع</th><th>الشدة</th><th>الوصف</th><th>تكلفة الإصلاح</th><th>يؤثر على القيمة</th></tr>
    ${defects.map(x => `<tr><td>${L.defect[x.type]}</td><td>${esc(x.location || '')}</td><td>${L.severity[x.severity]}</td><td>${esc(x.description || '')}</td><td>${sar(x.repair_cost)}</td><td>${x.affects_value ? 'نعم' : 'لا'}</td></tr>`).join('')}</table>` : '<h2>العيوب المحددة</h2><p>لم يحدد الموظف عيوباً خارجية.</p>';
  let photosHtml = '';
  const usePh = photos.filter(p => doc === 'delivery' ? true : p.phase === 'before');
  if (usePh.length && ['report', 'certificate', 'receipt', 'delivery', 'purchase'].includes(doc)) {
    const { data: urls } = await sb.storage.from('testera-photos').createSignedUrls(usePh.map(p => p.path), 3600);
    const U = Object.fromEntries((urls || []).map(u => [u.path, u.signedUrl]));
    photosHtml = `<h2>الصور${doc === 'delivery' ? ' قبل الإصلاح وبعده' : ''}</h2><div class="photos">${usePh.map(p => `<figure><img src="${esc(U[p.path] || '')}" crossorigin="anonymous"><canvas data-ph="${p.id}"></canvas>
      <figcaption>${esc(p.slot)} · ${p.phase === 'after' ? 'بعد' : 'قبل'}</figcaption></figure>`).join('')}</div>`;
  }
  const linesHtml = lines.length ? `<h2>بنود الإصلاح</h2><table><tr><th>البيان</th><th>النوع</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr>
    ${lines.map(l => `<tr><td>${esc(l.description)}</td><td>${L.kind[l.kind]}</td><td>${l.qty}</td><td>${sar(l.unit_price)}</td><td>${sar((l.kind === 'discount' ? -1 : 1) * l.qty * l.unit_price)}</td></tr>`).join('')}
    <tr><td colspan="4">الصافي</td><td>${sar(t.subtotal)}</td></tr><tr><td colspan="4">الضريبة ${vat}%</td><td>${sar(t.vat)}</td></tr><tr><td colspan="4"><b>الإجمالي</b></td><td class="big">${sar(t.total)}</td></tr></table>` : '';
  const mk = o.quote?.market;
  const priceHtml = o.quote?.type === 'purchase' ? `<h2>السعر</h2><table>${mk ? `<tr><td>سعر السوق الموثق (أقل / متوسط / أعلى)</td><td>${sar(mk.min)} / ${sar(mk.avg)} / ${sar(mk.max)} · آخر تحديث ${esc(mk.last)}</td></tr>` : '<tr><td colspan="2">لا توجد بيانات سوق حديثة كافية وقت الفحص</td></tr>'}
    <tr><td>سعر الشراء المقترح (محافظ / متوسط / حد أعلى)</td><td>${sar(o.quote.suggested?.conservative)} / ${sar(o.quote.suggested?.medium)} / ${sar(o.quote.suggested?.max)}</td></tr>
    ${o.quote.offered != null ? `<tr><td>السعر المعروض على العميل</td><td>${sar(o.quote.offered)}</td></tr>` : ''}</table>`
    : o.quote?.type === 'sale' ? `<h2>السعر</h2><p>سعر البيع المتوقع: <b>${sar(o.quote.expected_sale)}</b></p>` : '';
  const sign = (a, b) => `<div class="sign"><div>${a}</div><div>${b}</div></div>`;
  const foot = `<footer>صدر بواسطة نظام TESTERA. النتائج مبنية على اختبارات فعلية وقت الفحص، ولا يستخدم النظام الذكاء الاصطناعي. ${o.report_code ? 'تحقق من صحة التقرير عبر رمز QR.' : ''}</footer>`;

  let body = '';
  if (doc === 'receipt') body = info + `<h2>حالة الاستلام</h2><p>${esc(o.received_condition || '—')}</p><p><b>ملاحظات العميل:</b> ${esc(o.customer_notes || '—')}</p>
    <p>الجهاز يعمل: ${o.powers_on ? 'نعم' : 'لا'} · قابل للفحص: ${o.testable ? 'نعم' : 'لا'}</p>${photosHtml}${sign('توقيع العميل', 'توقيع الموظف المستلم')}`;
  else if (doc === 'report') body = info + grades + testsHtml + legend + partsHtml + defectsHtml + photosHtml + linesHtml + priceHtml + sign('الموظف الفاحص: ' + esc(o.employee?.full_name || ''), 'اعتماد المحل');
  else if (doc === 'certificate') body = info + grades + `<h2>الملخص</h2><table>${Object.entries(g.sections || {}).map(([k, s]) => `<tr><td>${L.section[k] || k}</td><td class="st ${s.status === 'pass' ? 'pass' : s.status === 'fail' ? 'fail' : s.status === 'review' ? 'review' : 'not_run'}">${
      { pass: 'سليم', fail: 'يوجد خلل', review: 'يحتاج مراجعة', partial: 'مكتمل جزئياً', not_tested: 'لم يُفحص' }[s.status]}</td></tr>`).join('')}</table>` + partsHtml + defectsHtml + priceHtml + photosHtml;
  else if (doc === 'quote') body = info + (o.customer_notes ? `<h2>وصف العطل من العميل</h2><p>${esc(o.customer_notes)}</p>` : '') +
    `<h2>الأعطال المؤكدة</h2><ul>${res.filter(r => r.status === 'fail').map(r => `<li>${esc(cat.find(x => x.code === r.test_code)?.name_ar)} ${r.notes ? '— ' + esc(r.notes) : ''}</li>`).join('') || '<li>—</li>'}</ul>
     <h2>تحتاج مراجعة فني</h2><ul>${res.filter(r => r.status === 'review').map(r => `<li>${esc(cat.find(x => x.code === r.test_code)?.name_ar)}</li>`).join('') || '<li>—</li>'}</ul>` + linesHtml + sign('موافقة العميل', 'الموظف');
  else if (doc === 'purchase') body = (o.status !== 'purchased' ? '<div class="crit">لم يعتمد المدير الشراء بعد — هذا المستند غير نهائي</div>' : '') + info + grades +
    `<h2>بيانات الشراء</h2><table><tr><td>قيمة الشراء الفعلية</td><td class="big">${sar(o.actual_price)}</td></tr><tr><td>اعتمد الشراء</td><td>${esc(o.approver?.full_name || '—')} · ${dt(o.approved_at)}</td></tr>
     ${o.decision_reason ? `<tr><td>ملاحظة / سبب اختلاف السعر</td><td>${esc(o.decision_reason)}</td></tr>` : ''}</table>` + priceHtml + defectsHtml +
    `<p>يقر البائع بأن الجهاز ملكه وخالٍ من أي التزامات، وأنه سجّل الخروج من حساب iCloud.</p>` + sign('توقيع البائع (العميل)', 'توقيع المدير');
  else if (doc === 'delivery') body = info + `<h2>الإصلاح</h2><p>الفني: ${esc(o.technician?.full_name || '—')}</p>` + linesHtml + grades + photosHtml + sign('استلمت الجهاز: العميل', 'سلّم الجهاز: الموظف');
  el.innerHTML = head + body + foot;

  if (doc === 'report' && o.report_code) { try { new QRCode(document.getElementById('qr'), { text: `${BASE}verify.html?c=${o.report_code}`, width: 96, height: 96 }); } catch (e) {} }
  // draw defect shapes over photos
  for (const cv of document.querySelectorAll('canvas[data-ph]')) {
    const img = cv.previousElementSibling, ds = defects.filter(x => x.photo_id === cv.dataset.ph);
    if (!ds.length) continue;
    const go = () => { cv.width = img.clientWidth * 2; cv.height = img.clientHeight * 2; const x = cv.getContext('2d'); x.strokeStyle = x.fillStyle = '#ff2d55'; x.lineWidth = 4;
      for (const d of ds) for (const s of d.shapes || []) { const a = [s.x1 * cv.width, s.y1 * cv.height, s.x2 * cv.width, s.y2 * cv.height]; x.beginPath();
        if (s.t === 'circle') { x.ellipse((a[0] + a[2]) / 2, (a[1] + a[3]) / 2, Math.abs(a[2] - a[0]) / 2 + 1, Math.abs(a[3] - a[1]) / 2 + 1, 0, 0, 7); x.stroke(); }
        else if (s.t === 'rect') x.strokeRect(a[0], a[1], a[2] - a[0], a[3] - a[1]);
        else if (s.t === 'arrow') { x.moveTo(a[0], a[1]); x.lineTo(a[2], a[3]); x.stroke(); }
        else if (s.t === 'text') { x.font = 'bold 22px sans-serif'; x.fillText(s.text, a[0], a[1]); } } };
    img.complete ? go() : img.addEventListener('load', go);
  }
}
main().catch(e => { el.textContent = 'تعذر تحميل المستند: ' + e.message; });
