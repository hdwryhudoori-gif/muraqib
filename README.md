# فاحص — نظام فحص الآيفون

## 1) قاعدة البيانات
تم تشغيل schema.sql على مشروع Supabase: hzngiutxdjbkptcvpbhm
أضف أسعار السوق للأجهزة المستعملة في جدول market_prices (لازمة لوضعي الشراء والبيع).

## 2) برنامج الفحص (على كمبيوتر المحل)
1. ثبّت Python 3.10+  (وفي ويندوز: برنامج Apple Devices أو iTunes)
2. pip install -r agent/requirements.txt
3. انسخ agent/config.example.json إلى agent/config.json وضع فيه المفتاح العام (Project Settings > API Keys > publishable)
4. python agent/fahes_agent.py
5. وصّل الآيفون، افتح قفله واضغط «وثوق».

## 3) شاشة الآيباد
افتح ipad/index.html (أو ارفعه على GitHub Pages) وضع الرابط والمفتاح العام في الإعدادات.
