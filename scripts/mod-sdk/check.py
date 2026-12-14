"""Capture CTMOD samples with the Studio renderer in a fresh browser context."""
import argparse
import base64
from pathlib import Path
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("mod", type=Path)
parser.add_argument("out", type=Path, help="New report directory")
parser.add_argument("--studio", default="https://mhsong282828221212123123123.github.io/CT-dashcam-studio-WEB/")
parser.add_argument("--chromium", help="Optional local Chromium executable")
args = parser.parse_args()
if not args.mod.is_file() or args.mod.stat().st_size > 50 * 1024**2:
    parser.error("Expected a MOD file up to 50 MiB")
args.out.mkdir(parents=True, exist_ok=False)
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=args.chromium)
    page = browser.new_page(service_workers="block")
    page.goto(args.studio.rstrip("/") + "/?lang=ko")
    page.get_by_text("통계 수집 거부", exact=True).first.click()
    page.locator('button[aria-label="오버레이"]').first.click()
    page.get_by_text("MOD 관리", exact=True).first.click()
    page.locator('input[type=file][accept*="ctmod"]').set_input_files(args.mod)
    check = page.locator("[data-qa-open]")
    error = page.locator('[role=dialog] [role=alert]')
    check.or_(error).first.wait_for()
    if error.count():
        raise SystemExit(error.first.inner_text())
    check.click()
    report = page.locator("[data-qa-report]")
    report.locator("canvas[data-qa-speed]").last.wait_for()
    page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
    for index, canvas in enumerate(report.locator("canvas").all()):
        speed = canvas.get_attribute("data-qa-speed")
        name = "speed-" + speed if speed else "asset-" + str(index - 3)
        data = canvas.evaluate("c => c.toDataURL('image/png').split(',')[1]")
        (args.out / (name + ".png")).write_bytes(base64.b64decode(data))
    summary = report.inner_text()
    (args.out / "report.txt").write_text(summary, encoding="utf-8")
    print(summary)
    browser.close()
