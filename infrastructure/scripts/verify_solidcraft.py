"""Verify the pinned SolidCraft engine against FORMGRID's reference geometry.

Runs the real engine (no mocks) on packages/cad-adapter/fixtures/reference/*.json and checks:
  1. the build succeeds and every timeline feature is error-free;
  2. measured bbox and volume equal the analytic values;
  3. the native .sc design saves and re-opens;
  4. a parameter change on the saved design re-measures correctly (parametric round trip);
  5. STEP and GLB export produce non-empty files.

Usage:  python -I infrastructure/scripts/verify_solidcraft.py [--cli PATH] [--keep DIR]
CLI lookup: --cli, then $SOLIDCRAFT_CLI, then the solidcraft wheel's cached solidcraft-cli
for SOLIDCRAFT_VERSION. Exit code 0 only when every check passes.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

SOLIDCRAFT_VERSION = "0.69.1"  # pinned; see docs/engine-integration/solidcraft/README.md
ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "packages" / "cad-adapter" / "fixtures" / "reference"
TOL = 1e-6


def find_cli(explicit: str | None) -> str:
    candidates = [explicit, os.environ.get("SOLIDCRAFT_CLI")]
    exe = "solidcraft-cli.exe" if os.name == "nt" else "solidcraft-cli"
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Caches"
    else:
        base = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache")
    candidates.append(str(base / "solidcraft" / "cli" / SOLIDCRAFT_VERSION / exe))
    candidates.append(shutil.which("solidcraft-cli"))
    for c in candidates:
        if c and Path(c).is_file():
            return c
    sys.exit(
        "solidcraft-cli not found. Install the pinned engine with:\n"
        f"  uv tool run --from solidcraft=={SOLIDCRAFT_VERSION} solidcraft --version\n"
        "or set SOLIDCRAFT_CLI to its path."
    )


class Verifier:
    def __init__(self, cli: str, work: Path) -> None:
        self.cli, self.work, self.failures = cli, work, 0
        # Headless rendering must not touch the GPU: the .sc preview crashes some drivers
        # (Intel UHD 620 / Vulkan, observed in Phase 0) and production workers have no GPU.
        self.env = dict(os.environ, SOLIDCRAFT_GPU="cpu")

    def run(self, *args: str) -> None:
        proc = subprocess.run([self.cli, *args], env=self.env, capture_output=True, text=True,
                              encoding="utf-8", timeout=300)
        if proc.returncode != 0:
            raise RuntimeError(f"solidcraft-cli {args[0]} exited {proc.returncode}: "
                               f"{proc.stderr.strip()[:2000]}")

    def measure(self, design: Path) -> dict:
        out = self.work / (design.stem + "-eval.json")
        self.run("eval", "--in", str(design), "--json-out", str(out), "--quiet")
        return json.loads(out.read_text(encoding="utf-8"))

    def check(self, name: str, ok: bool, detail: str) -> None:
        print(f"  [{'PASS' if ok else 'FAIL'}] {name}: {detail}")
        if not ok:
            self.failures += 1

    def expect_body(self, label: str, report: dict, bbox_max: list[float], volume: float) -> None:
        self.check(f"{label} features", all(t["error"] is None for t in report["timeline"]),
                   ", ".join(t["name"] for t in report["timeline"]))
        self.check(f"{label} single closed body",
                   report["body_count"] == 1 and report["bodies"][0]["closed"],
                   f"bodies={report['body_count']}")
        body = report["bodies"][0]
        got_max = body["bbox"]["max"]
        self.check(f"{label} bbox", all(math.isclose(a, b, abs_tol=TOL)
                                        for a, b in zip(got_max, bbox_max)),
                   f"max={got_max} expected={bbox_max}")
        self.check(f"{label} volume", math.isclose(body["volume_mm3"], volume, abs_tol=1e-3),
                   f"{body['volume_mm3']:.3f} mm3 expected {volume:.3f}")

    def nonempty(self, label: str, path: Path) -> None:
        size = path.stat().st_size if path.is_file() else 0
        self.check(label, size > 0, f"{path.name} {size} bytes")


def enclosure_volume(length: float, width=80.0, height=40.0, wall=3.0, hole_d=3.2) -> float:
    outer = length * width * height
    cavity = (length - 2 * wall) * (width - 2 * wall) * (height - wall)
    holes = 4 * math.pi * (hole_d / 2) ** 2 * wall
    return outer - cavity - holes


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cli")
    ap.add_argument("--keep", help="keep outputs in this directory")
    args = ap.parse_args()
    cli = find_cli(args.cli)
    work = Path(args.keep).resolve() if args.keep else Path(tempfile.mkdtemp(prefix="fg-sc-"))
    work.mkdir(parents=True, exist_ok=True)
    v = Verifier(cli, work)
    print(f"solidcraft-cli: {cli}\nwork dir: {work}")

    print("Reference: rectangular box (10 x 5 x 2 mm)")
    box_sc = work / "box.sc"
    v.run("run", str(FIXTURES / "box.json"), "--save", str(box_sc), "--param-check", "strict",
          "--quiet")
    v.expect_body("box", v.measure(box_sc), [10, 5, 2], 100.0)

    print("Reference: open-top enclosure (120 x 80 x 40 mm, 3 mm wall, 4 x M3 holes)")
    enc_sc, enc_step, enc_glb = work / "enclosure.sc", work / "enclosure.step", work / "enclosure.glb"
    v.run("run", str(FIXTURES / "open-top-enclosure.json"), "--save", str(enc_sc),
          "--out", str(enc_step), "--out", str(enc_glb), "--param-check", "strict", "--quiet")
    v.expect_body("enclosure", v.measure(enc_sc), [120, 80, 40], enclosure_volume(120))
    v.nonempty("STEP export", enc_step)
    v.nonempty("GLB export", enc_glb)

    print("Parametric round trip: re-open enclosure.sc, set length = 135 mm")
    r2 = work / "enclosure-r2.sc"
    v.run("run", "--in", str(enc_sc), "--param", "length=135 mm", "--save", str(r2), "--quiet")
    v.expect_body("enclosure r2", v.measure(r2), [135, 80, 40], enclosure_volume(135))

    print("PASSED" if v.failures == 0 else f"FAILED ({v.failures} checks)")
    if not args.keep:
        shutil.rmtree(work, ignore_errors=True)
    return 0 if v.failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
