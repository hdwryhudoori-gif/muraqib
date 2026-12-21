#!/usr/bin/env python3
"""
فاحص | Fahes agent — runs on the shop's mini PC / laptop.
Plug an iPhone in via USB → it reads the device automatically and uploads
the readings to Supabase. The iPad screen shows the result instantly.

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

AGENT_VERSION = "0.1.0"


# ---------------------------------------------------------------- config
def load_config():
    cfg = {}
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            cfg = json.load(f)
    cfg["supabase_url"] = os.getenv("SUPABASE_URL", cfg.get("supabase_url", "")).rstrip("/")
    cfg["supabase_key"] = os.getenv("SUPABASE_ANON_KEY", cfg.get("supabase_key", ""))
    cfg["shop_id"] = os.getenv("FAHES_SHOP_ID", cfg.get("shop_id")) or None
    if not cfg["supabase_url"] or not cfg["supabase_key"]:
        print("ضع supabase_url و supabase_key في config.json")
        sys.exit(1)
    return cfg


class Supa:
    def __init__(self, url, key):
        self.base = f"{url}/rest/v1"
        self.h = {
            "apikey": key,
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "Prefer": "return=representation",
        }

    def pending_scan(self, shop_id):
        """Latest scan the iPad created (mode chosen) in the last 15 minutes."""
        since = (datetime.now(timezone.utc) - timedelta(minutes=15)).isoformat()
        params = {
            "status": "eq.pending",
            "created_at": f"gte.{since}",
            "order": "created_at.desc",
            "limit": "1",
        }
        if shop_id:
            params["shop_id"] = f"eq.{shop_id}"
        r = requests.get(f"{self.base}/scans", headers=self.h, params=params, timeout=15)
        r.raise_for_status()
        rows = r.json()
        return rows[0] if rows else None

    def create_scan(self, shop_id, mode="repair"):
        r = requests.post(f"{self.base}/scans", headers=self.h,
                          json={"shop_id": shop_id, "mode": mode, "status": "pending"}, timeout=15)
        r.raise_for_status()
        return r.json()[0]

    def update_scan(self, scan_id, data):
        r = requests.patch(f"{self.base}/scans", headers=self.h,
                           params={"id": f"eq.{scan_id}"}, json=data, timeout=30)
        r.raise_for_status()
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
        "serial_number": v.get("SerialNumber"),
        "imei": v.get("InternationalMobileEquipmentIdentity"),
        "product_type": v.get("ProductType"),
        "model_name": v.get("DeviceName"),
        "color": str(v.get("DeviceEnclosureColor") or v.get("DeviceColor") or ""),
        "ios_version": v.get("ProductVersion"),
        "activation_state": v.get("ActivationState"),
        "passcode_set": bool(v.get("PasswordProtected")),
        "find_my_enabled": find_my if isinstance(find_my, bool) else None,
        "storage_gb": read_storage_gb(lockdown),
        "battery": battery,
        "panics": panics,
    }


# ---------------------------------------------------------------- main loop
def scan_once(supa, cfg):
    scan = supa.pending_scan(cfg["shop_id"]) or supa.create_scan(cfg["shop_id"])
    print(f"⏳ فحص جديد ({scan['mode']}) …")
    try:
        d = read_device()
    except Exception as e:  # noqa: BLE001
        supa.update_scan(scan["id"], {"status": "failed", "raw": {"error": str(e)}})
        print("❌ فشل القراءة:", e, "\n   تأكد إن الجوال مفتوح وضغطت «وثوق» (Trust).")
        return
    b = d["battery"]
    p = d["panics"]
    supa.update_scan(scan["id"], {
        "status": "scanning",
        "udid": d["udid"], "serial_number": d["serial_number"], "imei": d["imei"],
        "product_type": d["product_type"], "model_name": d["model_name"],
        "storage_gb": d["storage_gb"], "color": d["color"], "ios_version": d["ios_version"],
        "activation_state": d["activation_state"], "find_my_enabled": d["find_my_enabled"],
        "passcode_set": d["passcode_set"],
        "battery_health_pct": b["health_pct"], "battery_cycle_count": b["cycle_count"],
        "battery_design_mah": b["design_mah"], "battery_max_mah": b["max_mah"],
        "battery_temperature_c": b["temperature_c"], "battery_service_flag": b["service_flag"],
        "panic_count_30d": p.get("count"), "panic_signatures": p.get("names"),
        "agent_version": AGENT_VERSION,
        "raw": {"battery": b["raw"], "panics": p, "parts_flags": []},
    })
    print(f"✅ تم: {d['product_type']} | بطارية {b['health_pct']}% | دورات {b['cycle_count']}"
          f" | إعادة تشغيل مفاجئة {p.get('count')}")


def main():
    cfg = load_config()
    supa = Supa(cfg["supabase_url"], cfg["supabase_key"])
    print("📱 فاحص جاهز — وصّل الآيفون بالكيبل …")
    seen = set()
    while True:
        try:
            devices = {dev.serial for dev in list_devices()}
        except Exception:  # noqa: BLE001
            devices = set()
        for serial in devices - seen:
            time.sleep(2)  # let pairing settle
            scan_once(supa, cfg)
        seen = devices
        time.sleep(1.5)


if __name__ == "__main__":
    main()
