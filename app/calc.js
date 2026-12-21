// TESTERA — pure calculation functions (no network, no AI). Tested by calc.test.mjs
export const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

// Purchase price: expected sale after repair - parts - labor - expenses - margin - risk
export function purchaseOptions(i) {
  const v = k => Number(i[k]) || 0;
  const base = { parts: v('parts'), labor: v('labor'), expenses: v('expenses'), risk: v('risk') };
  const build = (label, sale, margin, note) => {
    const lines = [
      ['سعر البيع المتوقع بعد الإصلاح', sale],
      ['تكلفة القطع', -base.parts],
      ['أجرة الإصلاح', -base.labor],
      ['المصاريف', -base.expenses],
      ['هامش الربح', -margin],
      ['مخصص المخاطر', -base.risk],
    ];
    const total = Math.max(0, r2(lines.reduce((s, l) => s + l[1], 0)));
    return { label, note, sale, margin, lines, total };
  };
  const exp = v('expected_sale');
  const low = i.market_min != null && Number(i.market_min) > 0 ? Math.min(Number(i.market_min), exp) : exp;
  return {
    conservative: build('سعر شراء محافظ', low, v('margin') + v('extra_margin'),
      i.market_min != null ? 'على أساس أقل سعر سوقي موثق مع هامش إضافي' : 'لا يوجد سعر سوقي موثق: على أساس السعر المتوقع مع هامش إضافي'),
    medium: build('سعر شراء متوسط', exp, v('margin'), 'المعادلة الأساسية بالهامش المعتمد'),
    max: build('الحد الأعلى للشراء', exp, r2(v('margin') / 2), 'نصف هامش الربح: لا تتجاوز هذا الرقم'),
  };
}

// Repair calculator
export function repairTotals(lines, vatRate) {
  const t = { partsCost: 0, partsPrice: 0, labor: 0, other: 0, discount: 0, costTotal: 0 };
  for (const l of lines || []) {
    const q = Number(l.qty) || 0, p = (Number(l.unit_price) || 0) * q, c = (Number(l.unit_cost) || 0) * q;
    if (l.kind === 'part') { t.partsPrice += p; t.partsCost += c; }
    else if (l.kind === 'labor') { t.labor += p; t.costTotal += c; }
    else if (l.kind === 'other') { t.other += p; t.costTotal += c; }
    else if (l.kind === 'discount') t.discount += Math.abs(p);
  }
  t.costTotal += t.partsCost;
  const net = Math.max(0, t.partsPrice + t.labor + t.other - t.discount);
  t.subtotal = r2(net);
  t.vat = r2(net * (Number(vatRate) || 0) / 100);
  t.total = r2(net + t.vat);
  t.margin = r2(net - t.costTotal);
  for (const k of Object.keys(t)) t[k] = r2(t[k]);
  return t;
}

export function batteryClass(pct, service, rules) {
  if (service) return 'replace';
  if (pct == null || pct === '' || isNaN(pct)) return 'unverifiable';
  pct = Number(pct);
  if (pct >= rules.excellent) return 'excellent';
  if (pct >= rules.very_good) return 'very_good';
  if (pct >= rules.good) return 'good';
  if (pct >= rules.weak) return 'weak';
  return 'replace';
}

// Which tests apply to a flow / model
export const QUICK = ['dev_activation','dev_findmy','bat_health','scr_touch','scr_colors','cam_rear','cam_front',
  'aud_speaker','aud_mic','sen_faceid','con_cell','port_charge','btn_power'];
export function testsFor(catalog, flow, productType) {
  const fam = productType ? Number((productType.match(/iPhone(\d+)/) || [])[1]) : null;
  return catalog.filter(t => {
    if (flow === 'quick' && !QUICK.includes(t.code)) return false;
    if (t.min_product && fam != null) {
      const minFam = Number((t.min_product.match(/iPhone(\d+)/) || [])[1]);
      if (fam < minFam) return false;
    }
    return true;
  });
}

// Mandatory photos
export const PHOTO_SLOTS = [
  ['front','الواجهة الأمامية كاملة'], ['screen_off','الشاشة وهي مطفأة'], ['screen_on','الشاشة وهي تعمل'],
  ['back','الغطاء الخلفي'], ['right','الجهة اليمنى'], ['left','الجهة اليسرى'], ['top','الحافة العلوية'],
  ['bottom','الحافة السفلية'], ['cameras','الكاميرات الخلفية عن قرب'], ['corners','زوايا الجهاز الأربع'],
  ['port','منفذ الشحن'],
];
export function missingPhotos(photos, overrides, phase = 'before') {
  const have = new Set((photos || []).filter(p => p.phase === phase).map(p => p.slot));
  const ok = new Set((overrides || []).filter(o => o.phase === phase).map(o => o.slot));
  return PHOTO_SLOTS.filter(([s]) => !have.has(s) && !ok.has(s));
}

// Labels
export const L = {
  status: { pass: 'سليم', fail: 'يوجد خلل', review: 'يحتاج مراجعة فني', not_run: 'لم يتم الاختبار', unavailable: 'تعذر الاختبار تقنياً' },
  source: { auto: 'آلي (USB)', interactive: 'تفاعلي', manual: 'يدوي' },
  section: { device: 'معلومات الجهاز', battery: 'البطارية', screen: 'الشاشة واللمس', camera: 'الكاميرات',
    audio: 'الصوت والمايكروفونات', sensors: 'المستشعرات والميزات', connectivity: 'الاتصالات', buttons: 'الأزرار والمداخل', parts: 'القطع المستبدلة' },
  flow: { purchase: 'شراء جهاز مستعمل', presale: 'فحص شامل قبل البيع', repair: 'فحص صيانة وتشخيص', certificate: 'شهادة حالة الجهاز',
    quick: 'فحص سريع', recheck: 'إعادة فحص بعد الإصلاح' },
  order: { received: 'مستلم', inspecting: 'قيد الفحص', awaiting_approval: 'ينتظر موافقة العميل', in_repair: 'قيد الإصلاح',
    awaiting_parts: 'ينتظر قطع الغيار', ready: 'جاهز', delivered: 'تم التسليم', closed: 'مغلق', cancelled: 'ملغي',
    purchased: 'تم الشراء', rejected: 'مرفوض' },
  battery: { excellent: 'ممتازة', very_good: 'جيدة جداً', good: 'جيدة', weak: 'ضعيفة', replace: 'تحتاج استبدالاً', unverifiable: 'تعذر التحقق' },
  technical: { excellent: 'ممتاز', very_good: 'جيد جداً', good: 'جيد', needs_repair: 'يحتاج صيانة', unfit: 'غير صالح للبيع قبل الإصلاح' },
  external: { 'A+': 'A+ ممتاز جداً', A: 'A ممتاز', B: 'B جيد جداً', C: 'C جيد', D: 'D يحتاج إصلاحاً' },
  partState: { genuine: 'أصلية موثقة', replaced_verified: 'مستبدلة موثقة', unknown_part_msg: 'رسالة قطعة غير معروفة', unknown: 'غير معروفة', unverifiable: 'تعذر التحقق' },
  part: { screen: 'الشاشة', battery: 'البطارية', rear_camera: 'الكاميرا الخلفية', front_camera: 'الكاميرا الأمامية', other: 'قطع أخرى' },
  defect: { screen_crack: 'كسر شاشة', screen_scratch: 'خدوش شاشة', screen_spots: 'بقع أو احتراق', back_crack: 'كسر خلفي',
    back_scratch: 'خدوش خلفية', frame_dent: 'ضربات إطار', frame_bend: 'انبعاج', lens_scratch: 'خدوش عدسات', drop_marks: 'آثار سقوط',
    liquid_signs: 'آثار سوائل ظاهرة', port_damage: 'منفذ شحن متضرر', wear: 'آثار استخدام', other: 'عيوب أخرى' },
  severity: { minor: 'بسيط', moderate: 'متوسط', severe: 'شديد' },
  quality: { genuine: 'أصلية موثقة', high: 'بديلة عالية الجودة', economy: 'اقتصادية', used: 'مستعملة', unavailable: 'غير متوفرة' },
  role: { manager: 'مدير', employee: 'موظف', technician: 'فني' },
  condition: { new: 'جديد', excellent: 'ممتاز', good: 'جيد', fair: 'مقبول', damaged: 'متضرر' },
  reliability: { high: 'عالية', medium: 'متوسطة', low: 'منخفضة' },
  kind: { part: 'قطعة', labor: 'أجرة فني', other: 'مصاريف أخرى', discount: 'خصم' },
};
export const NEXT = {
  received: ['inspecting','cancelled'], inspecting: ['awaiting_approval','ready','rejected','cancelled'],
  awaiting_approval: ['in_repair','awaiting_parts','rejected','cancelled'], awaiting_parts: ['in_repair','cancelled'],
  in_repair: ['ready','awaiting_parts'], ready: ['delivered'], delivered: ['closed'], rejected: ['closed','delivered'],
  purchased: ['closed'], closed: [], cancelled: [],
};
export const sar = n => n == null || n === '' || isNaN(n) ? '—' : Number(n).toLocaleString('ar-SA', { maximumFractionDigits: 2 }) + ' ر.س';
