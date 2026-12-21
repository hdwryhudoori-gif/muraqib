#!/usr/bin/env python3
"""
TESTERA | تيستيرا — USB diagnostic agent — runs on the shop's mini PC / laptop.
In TESTERA press "فحص عبر USB" on an order, then plug the iPhone in.
The agent reads what iOS officially exposes over USB (lockdown, diagnostics relay,
crash reports) and sends it to that order. It never asks for an Apple ID, never
bypasses Activation Lock, and sends "null" for anything it could not read.

Requirements:  pip install -r requirements.txt
Windows: install iTunes (or "Apple Devices") so the USB driver exists.
Linux:   sudo apt install usbmuxd
"""
import json
import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone

import requests

try:
    from pymobiledevice3.lockdown import create_using_usbmux
    from pymobiledevice3.services.diagnostics import DiagnosticsService
    from pymobiledevice3.services.crash_reports import CrashReportsManager
    from pymobiledevice3.usbmux import list_devices
except ImportError:
    print("pymobiledevice3 غير مثبت. شغّل: pip install -r requirements.txt")
    sys.exit(1)

AGENT_VERSION = "1.0.0"


# ---------------------------------------------------------------- config
def load_config():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json")
    cfg = {}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            cfg = json.load(f)
    url = os.getenv("SUPABASE_URL", cfg.get("supabase_url", "")).rstrip("/")
    key = os.getenv("SUPABASE_ANON_KEY", cfg.get("supabase_key", ""))
    agent_key = os.getenv("TESTERA_AGENT_KEY", cfg.get("agent_key", ""))
    if not url or not key or not agent_key:
        print("ضع supabase_url و supabase_key (العام) و agent_key (من إعدادات تيستيرا) في config.json")
        sys.exit(1)
    return url, key, agent_key


def rpc(url, key, fn, payload):
    r = requests.post(f"{url}/rest/v1/rpc/{fn}", json=payload, timeout=30,
                      headers={"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    if r.status_code >= 300:
        raise RuntimeError(f"{fn}: {r.status_code} {r.text[:200]}")
    return r.json()


# ---------------------------------------------------------------- reading
def safe(fn, default=None):
    try:
        return fn()
    except Exception as e:  # noqa: BLE001
        return default if default is not None else {"_error": str(e)}


def read_storage_gb(lockdown):
    total = safe(lambda: lockdown.get_value(domain="com.apple.disk_usage", key="TotalDiskCapacity"), 0)
    if not isinstance(total, int) or total <= 0:
        return None
    gb = total / 1e9
    for size in (64, 128, 256, 512, 1024, 2048):
        if gb <= size * 1.05:
            return size
    return round(gb)


def read_battery(lockdown):
    diag = DiagnosticsService(lockdown)
    data = safe(lambda: diag.get_battery(), {})
    if not data or "_error" in data:
        data = safe(lambda: diag.ioregistry(name="AppleSmartBattery"), {}) or {}
    design = data.get("DesignCapacity")
    raw_max = data.get("AppleRawMaxCapacity") or data.get("NominalChargeCapacity")
    bd = data.get("BatteryData") or {}
    design = design or bd.get("DesignCapacity")
    raw_max = raw_max or bd.get("MaximumCapacity")
    health = round(raw_max / design * 100, 1) if design and raw_max else None
    if health is not None:
        health = min(health, 100.0)
    temp = data.get("Temperature")
    return {
        "health_pct": health,
        "cycle_count": data.get("CycleCount") or bd.get("CycleCount"),
        "design_mah": design,
        "max_mah": raw_max,
        "temperature_c": round(temp / 100, 1) if isinstance(temp, (int, float)) else None,
        "service_flag": bool(data.get("PermanentFailureStatus") or bd.get("PermanentFailureStatus")),
        "raw": {k: v for k, v in data.items() if isinstance(v, (int, float, str, bool))},
    }


PANIC_RE = re.compile(r"panic-(?:full|base)-(\d{4}-\d{2}-\d{2})")


def read_panics(lockdown):
    cutoff = datetime.now() - timedelta(days=30)
    names, count = [], 0
    try:
        crm = CrashReportsManager(lockdown)
        for path in crm.ls("/", depth=2):
            name = os.path.basename(str(path))
            m = PANIC_RE.search(name)
            if m and datetime.strptime(m.group(1), "%Y-%m-%d") >= cutoff:
                count += 1
                names.append(name)
    except Exception as e:  # noqa: BLE001
        return {"count": None, "names": [], "_error": str(e)}
    return {"count": count, "names": names[:20]}


def read_device():
    lockdown = create_using_usbmux()
    v = lockdown.all_values
    find_my = safe(lambda: lockdown.get_value(domain="com.apple.fmip", key="IsAssociated"), None)
    battery = read_battery(lockdown)
    panics = read_panics(lockdown)
    return {
        "udid": v.get("UniqueDeviceID"),
        "serial": v.get("SerialNumber"),
        "imei": v.get("InternationalMobileEquipmentIdentity"),
        "product_type": v.get("ProductType"),
        "model_number": (v.get("ModelNumber") or "") + (v.get("RegionInfo") or ""),
        "color": str(v.get("DeviceEnclosureColor") or v.get("DeviceColor") or ""),
        "ios_version": v.get("ProductVersion"),
        "activation_state": v.get("ActivationState"),
        "passcode_set": bool(v.get("PasswordProtected")),
        "find_my": find_my if isinstance(find_my, bool) else None,
        "storage_gb": read_storage_gb(lockdown),
        "battery": battery,
        "panics": panics,
    }


# ---------------------------------------------------------------- main loop
def clean(d):
    """Drop internal error markers so the server records 'unavailable' rather than a guess."""
    b = d["battery"]
    b.pop("raw", None)
    return d


def main():
    url, key, agent_key = load_config()
    print("📱 TESTERA agent جاهز. اضغط «فحص عبر USB» في الطلب ثم وصّل الآيفون …")
    while True:
        try:
            job = rpc(url, key, "tx_agent_next", {"p_key": agent_key})
        except Exception as e:  # noqa: BLE001
            print("⚠️ تعذر الاتصال بالخادم:", e)
            time.sleep(5)
            continue
        if not job:
            time.sleep(2)
            continue
        try:
            devices = list_devices()
        except Exception:  # noqa: BLE001
            devices = []
        if not devices:
            print(f"⏳ الطلب {job['order_no']} ينتظر توصيل الآيفون …", end="\r")
            time.sleep(2)
            continue
        print(f"\n🔎 فحص الطلب {job['order_no']} …")
        try:
            d = clean(read_device())
        except Exception as e:  # noqa: BLE001
            print("❌ تعذر قراءة الجهاز:", e, "\n   افتح قفل الجوال واضغط «وثوق» (Trust) ثم أعد التوصيل.")
            time.sleep(4)
            continue
        res = rpc(url, key, "tx_agent_submit", {"p_key": agent_key, "p_order": job["id"], "d": d})
        b = d["battery"]
        print(f"✅ تم: {d.get('product_type')} | بطارية {b.get('health_pct')}% ({res.get('battery_class')}) | "
              f"دورات {b.get('cycle_count')} | إعادة تشغيل مفاجئة {d['panics'].get('count')}")
        time.sleep(3)


if __name__ == "__main__":
    main()
