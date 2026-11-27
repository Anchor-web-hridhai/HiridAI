#!/usr/bin/env python3
"""ANCHOR device agent: reports an endpoint's security posture to your ANCHOR server.

Standalone and dependency-free (Python 3.8+ standard library only). It is READ-ONLY: it inspects settings such
as disk encryption, firewall, antivirus, patch age and listening services, and sends a small JSON summary. It
does not read files, browser data, keystrokes or installed-software lists, and it never changes anything on the
machine. The machine identifier is hashed before it leaves the device.

Usage
    python anchor_agent.py --server http://anchor.example:8000 --token <enrolment token> --user you@company.com
    python anchor_agent.py --print                      # show exactly what would be sent, send nothing
    python anchor_agent.py --server ... --token ... --interval 3600   # keep reporting every hour

Platform support: Windows is the primary target. macOS and Linux collectors are best-effort and report
"unknown" (None) for anything they cannot determine rather than guessing.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import re
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from typing import Any, Optional

AGENT_VERSION = "1.0.0"
RISKY_PORTS = {23, 445, 3389, 5900}


def _run(cmd: list[str], timeout: int = 25) -> str:
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
        return (out.stdout or "").strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def _days_since(dt: Optional[datetime]) -> Optional[int]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return max(0, (datetime.now(timezone.utc) - dt).days)


def _hash_id(*parts: str) -> str:
    return hashlib.sha256("|".join(p for p in parts if p).encode("utf-8")).hexdigest()[:32]


# ------------------------------------------------------------------------ Windows
WIN_SCRIPT = r"""
$ErrorActionPreference = 'SilentlyContinue'
$r = [ordered]@{}
$os = Get-CimInstance Win32_OperatingSystem
$r.os_caption = $os.Caption
$r.os_version = $os.Version
if ($os.LastBootUpTime) { $r.boot = $os.LastBootUpTime.ToUniversalTime().ToString('o') }
try {
  $shell = New-Object -ComObject Shell.Application
  $r.bitlocker = $shell.NameSpace($env:SystemDrive).Self.ExtendedProperty('System.Volume.BitLockerProtection')
} catch {}
$fw = @(Get-NetFirewallProfile | ForEach-Object { [bool]$_.Enabled })
if ($fw.Count -gt 0) { $r.firewall = $fw }
$mp = Get-MpComputerStatus
if ($mp) { $r.av = [ordered]@{ enabled = [bool]$mp.AntivirusEnabled; realtime = [bool]$mp.RealTimeProtectionEnabled; signature_age_days = $mp.AntivirusSignatureAge } }
$upd = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\Results\Install').LastSuccessTime
if ($upd) { $r.last_update = ([datetime]$upd).ToString('o') }
else { $hf = Get-HotFix | Where-Object InstalledOn | Sort-Object InstalledOn -Descending | Select-Object -First 1; if ($hf) { $r.last_update = $hf.InstalledOn.ToUniversalTime().ToString('o') } }
$r.ports = @(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalAddress -notin '127.0.0.1','::1' } | Select-Object -ExpandProperty LocalPort -Unique)
$r.admin_count = @(Get-LocalGroupMember -Group Administrators).Count
$r | ConvertTo-Json -Depth 4 -Compress
"""


def _collect_windows() -> dict[str, Any]:
    out = _run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WIN_SCRIPT], timeout=60)
    try:
        raw = json.loads(out[out.index("{"):]) if "{" in out else {}
    except (ValueError, json.JSONDecodeError):
        raw = {}
    posture: dict[str, Any] = {"os": "windows", "os_version": str(raw.get("os_version") or platform.version())}
    if raw.get("os_caption"):
        posture["os_name"] = str(raw["os_caption"])
    bl = raw.get("bitlocker")
    if bl == 1:
        posture["disk_encrypted"] = True
    elif bl == 0:
        posture["disk_encrypted"] = False
    fw = raw.get("firewall")
    if isinstance(fw, list) and fw:
        posture["firewall_enabled"] = all(bool(x) for x in fw)
    av = raw.get("av")
    if isinstance(av, dict):
        posture["antivirus_enabled"] = bool(av.get("enabled") and av.get("realtime"))
    if raw.get("last_update"):
        try:
            posture["os_patch_age_days"] = _days_since(datetime.fromisoformat(raw["last_update"].replace("Z", "+00:00")))
        except ValueError:
            pass
    if raw.get("boot"):
        try:
            posture["days_since_boot"] = _days_since(datetime.fromisoformat(raw["boot"].replace("Z", "+00:00")))
        except ValueError:
            pass
    ports = raw.get("ports")
    if isinstance(ports, int):
        ports = [ports]
    if isinstance(ports, list):
        posture["exposed_services"] = sorted(int(p) for p in ports if int(p) in RISKY_PORTS)
    if isinstance(raw.get("admin_count"), int):
        posture["local_admin_count"] = raw["admin_count"]
    return posture


def _machine_id_windows() -> str:
    try:
        import winreg  # type: ignore

        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Cryptography") as k:
            return str(winreg.QueryValueEx(k, "MachineGuid")[0])
    except Exception:  # noqa: BLE001
        return ""


# -------------------------------------------------------------------------- macOS
def _collect_macos() -> dict[str, Any]:
    posture: dict[str, Any] = {"os": "macos", "os_version": platform.mac_ver()[0]}
    fv = _run(["fdesetup", "status"]).lower()
    if "filevault is on" in fv:
        posture["disk_encrypted"] = True
    elif "filevault is off" in fv:
        posture["disk_encrypted"] = False
    fw = _run(["/usr/libexec/ApplicationFirewall/socketfilterfw", "--getglobalstate"]).lower()
    if "enabled" in fw:
        posture["firewall_enabled"] = True
    elif "disabled" in fw:
        posture["firewall_enabled"] = False
    posture["antivirus_enabled"] = os.path.exists("/Library/Apple/System/Library/CoreServices/XProtect.bundle")
    try:
        posture["os_patch_age_days"] = _days_since(datetime.fromtimestamp(os.path.getmtime("/Library/Receipts/InstallHistory.plist"), timezone.utc))
    except OSError:
        pass
    boot = _run(["sysctl", "-n", "kern.boottime"])
    m = re.search(r"sec = (\d+)", boot)
    if m:
        posture["days_since_boot"] = _days_since(datetime.fromtimestamp(int(m.group(1)), timezone.utc))
    ports = {int(p) for p in re.findall(r":(\d+) \(LISTEN\)", _run(["lsof", "-iTCP", "-sTCP:LISTEN", "-nP"]))}
    posture["exposed_services"] = sorted(ports & RISKY_PORTS)
    return posture


def _machine_id_macos() -> str:
    out = _run(["ioreg", "-rd1", "-c", "IOPlatformExpertDevice"])
    m = re.search(r'"IOPlatformUUID" = "([^"]+)"', out)
    return m.group(1) if m else ""


# -------------------------------------------------------------------------- Linux
def _collect_linux() -> dict[str, Any]:
    posture: dict[str, Any] = {"os": "linux", "os_version": platform.release()}
    lsblk = _run(["lsblk", "-no", "TYPE"])
    if lsblk:
        posture["disk_encrypted"] = "crypt" in lsblk.split()
    ufw = _run(["ufw", "status"]).lower()
    if "status: active" in ufw:
        posture["firewall_enabled"] = True
    elif "status: inactive" in ufw:
        posture["firewall_enabled"] = False
    elif _run(["systemctl", "is-active", "firewalld"]) == "active":
        posture["firewall_enabled"] = True
    for stamp in ("/var/lib/apt/periodic/update-success-stamp", "/var/log/dpkg.log", "/var/log/pacman.log"):
        try:
            posture["os_patch_age_days"] = _days_since(datetime.fromtimestamp(os.path.getmtime(stamp), timezone.utc))
            break
        except OSError:
            continue
    try:
        with open("/proc/uptime") as fh:
            posture["days_since_boot"] = int(float(fh.read().split()[0]) // 86400)
    except OSError:
        pass
    ports = {int(p) for p in re.findall(r":(\d+)\s", _run(["ss", "-ltnH"]))}
    posture["exposed_services"] = sorted(ports & RISKY_PORTS)
    return posture


def _machine_id_linux() -> str:
    for p in ("/etc/machine-id", "/var/lib/dbus/machine-id"):
        try:
            with open(p) as fh:
                return fh.read().strip()
        except OSError:
            continue
    return ""


# ----------------------------------------------------------------------- shared
def collect(user: Optional[str] = None) -> dict[str, Any]:
    """Gather posture for this machine. Returns the exact JSON document that ``checkin`` sends."""
    system = platform.system().lower()
    if system == "windows":
        posture, mid = _collect_windows(), _machine_id_windows()
    elif system == "darwin":
        posture, mid = _collect_macos(), _machine_id_macos()
    else:
        posture, mid = _collect_linux(), _machine_id_linux()
    host = socket.gethostname()
    posture = {k: v for k, v in posture.items() if v is not None}
    return {
        "agent_version": AGENT_VERSION,
        "device_id": _hash_id(mid or host, host),
        "hostname": host,
        "platform": {"darwin": "macos"}.get(system, system),
        "user": (user or os.environ.get("USERNAME") or os.environ.get("USER") or "").strip() or None,
        "collected_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "posture": posture,
    }


def checkin(server: str, token: str, report: dict[str, Any], timeout: int = 20) -> dict[str, Any]:
    req = urllib.request.Request(
        server.rstrip("/") + "/api/agent/checkin",
        data=json.dumps(report).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}", "User-Agent": f"anchor-agent/{AGENT_VERSION}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 - server is operator-supplied
        return json.loads(resp.read().decode("utf-8"))


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description="ANCHOR device agent (read-only posture reporter)")
    ap.add_argument("--server", help="ANCHOR server URL, e.g. http://anchor.example:8000")
    ap.add_argument("--token", help="enrolment token created in ANCHOR (Sources > Devices)")
    ap.add_argument("--user", help="the person who uses this device (their work email)")
    ap.add_argument("--interval", type=int, default=0, help="keep running and report every N seconds")
    ap.add_argument("--print", action="store_true", dest="dry", help="print the report and exit without sending")
    args = ap.parse_args(argv)

    if args.dry:
        print(json.dumps(collect(args.user), indent=2))
        return 0
    if not (args.server and args.token):
        ap.error("--server and --token are required (or use --print)")
    while True:
        report = collect(args.user)
        try:
            res = checkin(args.server, args.token, report)
            print(f"[anchor-agent] {res.get('message', 'reported')}")
        except urllib.error.HTTPError as exc:
            print(f"[anchor-agent] server rejected the report (HTTP {exc.code}); check the enrolment token", file=sys.stderr)
            if not args.interval:
                return 2
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            print(f"[anchor-agent] cannot reach {args.server}: {getattr(exc, 'reason', exc)}", file=sys.stderr)
            if not args.interval:
                return 3
        if not args.interval:
            return 0
        time.sleep(max(60, args.interval))


if __name__ == "__main__":
    raise SystemExit(main())

# a.k.k. — Adhyayan Kiran Kumar
