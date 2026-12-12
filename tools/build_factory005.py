"""Build the JAMboPAD ELF in a disposable AC63 SDK tree prepared by Uber's apply.py."""
import argparse
import hashlib
import json
from tempfile import TemporaryDirectory
from pathlib import Path
import shutil
import subprocess
from uuid import UUID

ROOT = Path(__file__).resolve().parents[1]
BOARD = Path("apps/spp_and_le/board/br25")


def replace(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"Unexpected SDK source at {old!r}")
    return text.replace(old, new)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sdk", type=Path)
    parser.add_argument("compiler_bin", type=Path)
    parser.add_argument("postbuild", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    board = args.sdk / BOARD
    for name in ("jp_config.cpp", "jp_config.h", "jp_engine.cpp", "jp_engine.h"):
        shutil.copyfile(ROOT / "firmware/JamboPad" / name, board / name)
    for name in ("bt_button.h", "jp_board.cpp", "smcpad_app.c"):
        shutil.copyfile(ROOT / "firmware/factory005" / name, board / name)

    # Replace the vendor configuration service with the existing JAMboPAD service.
    # RCSP, BLE MIDI and their handles are independent of this part of the table.
    profile = board / "ble_smcpad_profile.h"
    text = profile.read_text()
    start = text.index("    // 0x0011 PRIMARY_SERVICE")
    end = text.index("    // 0x0017 PRIMARY_SERVICE", start)
    service = UUID("4a50c0f1-0b1e-4d1a-9a7d-7d4a50000001").bytes[::-1]
    char = UUID("4a50c0f1-0b1e-4d1a-9a7d-7d4a50000002").bytes[::-1]
    rows = (bytes.fromhex("18 00 02 00 11 00 00 28") + service,
            bytes.fromhex("1b 00 02 00 12 00 03 28 1c 13 00") + char,
            bytes.fromhex("16 00 1c 03 13 00") + char,
            bytes.fromhex("0a 00 0a 01 14 00 02 29 00 00"))
    profile.write_text(text[:start] + "".join("    " + ", ".join(hex(b) for b in row)
                                              + ",\n" for row in rows) + text[end:])
    # AUTO_READ_CCC in the JieLi stack looks at value handle + 1.
    text = profile.read_text()
    profile.write_text(replace(text, "ATT_CHARACTERISTIC_ae42_01_CLIENT_CONFIGURATION_HANDLE 0x0016",
                               "ATT_CHARACTERISTIC_ae42_01_CLIENT_CONFIGURATION_HANDLE 0x0014"))
    ble = board / "ble_smcpad.c"
    text = replace(ble.read_text(), "ATT_CHARACTERISTIC_ae42_01_VALUE_HANDLE",
                   "ATT_CHARACTERISTIC_ae41_01_VALUE_HANDLE")
    ble.write_text(replace(text, "buf[SINCO_MAX_PKT]", "buf[2048]"))
    header = board / "ble_smcpad.h"
    header.write_text(replace(header.read_text(), '"SMC-PAD"', '"JAMboPAD"'))
    mk = board / "Makefile"
    sources = " ".join(str(BOARD / f"{name}.cpp") for name in ("jp_config", "jp_engine", "jp_board"))
    text = replace(mk.read_text(), "cpp_SRC_FILES :=", "cpp_SRC_FILES := " + sources)
    mk.write_text(replace(text, "CXXFLAGS :=", "CXXFLAGS := -DJAMBO_FACTORY_005 -std=c++11 -fno-rtti -fno-exceptions"))
    subprocess.run(["make", f"TOOL_DIR={args.compiler_bin.resolve()}", "pre_build"], cwd=board, check=True)
    subprocess.run(["make", "-j4", f"TOOL_DIR={args.compiler_bin.resolve()}",
                    "../../../../cpu/br25/tools/sdk.elf"], cwd=board, check=True)

    elf = args.sdk / "cpu/br25/tools/sdk.elf"
    compiler = args.compiler_bin.resolve()
    sections = subprocess.check_output([compiler / "objdump", "-h", elf], text=True)
    if not any(row.split()[1:2] == [".text"] and int(row.split()[3], 16) == 0x1E00120
               for row in sections.splitlines()):
        raise ValueError("Unexpected BR25 XIP address")
    with TemporaryDirectory() as work:
        raw = Path(work) / "raw.bin"
        trimmed = Path(work) / "trimmed.bin"
        app = bytearray()
        for name in ("text", "data", "data_code", "overlay_aec", "overlay_wav", "overlay_ape",
                     "overlay_flac", "overlay_m4a", "overlay_amr", "overlay_dts", "overlay_fm",
                     "overlay_mp3", "overlay_wma"):
            subprocess.run([compiler / "objcopy", "-O", "binary", "-j", f".{name}", elf, raw],
                           check=True)
            data = raw
            if name.startswith("overlay_"):
                subprocess.run([args.postbuild / "remove_tailing_zeros", "-i", raw,
                                "-o", trimmed, "-mark", "ff"], check=True)
                data = trimmed
            app.extend(data.read_bytes())
    # Factory OTA's smaller code window, including the stock directory and cfg_tool.
    if len(app) + 0x1120 + 0x360 > 0x25A00:
        raise ValueError("JAMboPAD exceeds the factory OTA code partition")
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "app.bin").write_bytes(app)
    (args.output / "manifest.json").write_text(json.dumps({
        "version": "0.8.3", "sha256": hashlib.sha256(app).hexdigest(),
        "md5": hashlib.md5(app, usedforsecurity=False).hexdigest(),
    }) + "\n")


if __name__ == "__main__":
    main()
