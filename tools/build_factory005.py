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
VERSION = "0.9.14"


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

    # Latch each WS2812 frame with at least 300 us of continuous low even at 8 MHz.
    logic = board / "smcpad_logic.h"
    text = replace(logic.read_text(), "SMCPAD_WS_TAIL          2", "SMCPAD_WS_TAIL          302")
    # Reset before data as well as after it, including the first write after SPI init.
    text = replace(text, "SMCPAD_WS_LEAD          2", "SMCPAD_WS_LEAD          302")
    # A 5/8 duty cycle keeps T1H below 1 us as the LSB clock divider rounds.
    logic.write_text(replace(text, "SMCPAD_WS_ONE           0xFC", "SMCPAD_WS_ONE           0xF8"))
    hw = board / "smcpad_hw.c"
    text = replace(hw.read_text(), "    if (p == 0) {\n        JL_PORTA->OUT &= ~A_BLED_COM0;\n"
                   "    } else if (p == 1) {\n        JL_PORTC->OUT &= ~C_BLED_COM1;\n    } else {\n"
                   "        JL_PORTC->OUT &= ~C_BLED_COM2;\n    }\n", "")
    # Program the segment lines with all common lines off. Leave an empty phase blank.
    text = replace(text, "    JL_PORTA->OUT &= ~clr;                              /* lit segments low */", """
    if (clr) {
        JL_PORTA->OUT &= ~clr;
        if (p == 0) JL_PORTA->OUT &= ~A_BLED_COM0;
        else JL_PORTC->OUT &= ~(p == 1 ? C_BLED_COM1 : C_BLED_COM2);
    }""")
    # Keep ordered debounced edges even if the task is busy processing MIDI.
    text = replace(text, "    u16 last_buttons;", """    volatile u8 edge_read, edge_write;
    u16 edges[32];""")
    text = replace(text, "    if (moved || changed) {", """    if (changed) {
        u8 write = km.edge_write;
        u8 next = (write + 1) & 31;
        if (next != km.edge_read) {
            km.edges[write] = km.db.state;
            km.edge_write = next;
        }
    }
    if (moved || changed) {""")
    text = replace(text, "u16 smcpad_hw_buttons(void)", """u8 smcpad_hw_button_pop(u16 *state)
{
    u8 read = km.edge_read;
    if (read == km.edge_write) {
        local_irq_disable();
        u16 current = km.db.state;
        u8 empty = read == km.edge_write;
        local_irq_enable();
        if (empty) {
            if (*state == current) return 0;
            *state = current;
            return 1;
        }
    }
    *state = km.edges[read];
    km.edge_read = (read + 1) & 31;
    return 1;
}

u16 smcpad_hw_buttons(void)""")
    # Only transfer when staged colors or their effective current limit changed.
    text = replace(text, "static u8 ws_busy;", "static u8 ws_busy, ws_dirty;")
    text = replace(text, "    ws_busy = 0;\n    smcpad_hw_rgb_show",
                   "    ws_busy = 0;\n    ws_dirty = 1;\n    smcpad_hw_rgb_show")
    text = replace(text, "    if (led < SMCPAD_NUM_RGB) {\n        ws_rgb[led] = rgb & 0xffffff;",
                   "    rgb &= 0xffffff;\n    if (led < SMCPAD_NUM_RGB && ws_rgb[led] != rgb) {\n"
                   "        ws_rgb[led] = rgb;\n        ws_dirty = 1;")
    text = replace(text, "    ws_brightness = b;",
                   "    if (ws_brightness != b) ws_dirty = 1;\n    ws_brightness = b;")
    text = replace(text, "    if (ws_busy && !(JL_SPI1->CON & SPI_PND)) {",
                   "    if (!ws_dirty) return 1;\n    if (ws_busy && !(JL_SPI1->CON & SPI_PND)) {")
    text = replace(text, "    smcpad_ws_encode(ws_buf, ws_rgb, ws_brightness);",
                   "    smcpad_ws_encode(ws_buf, ws_rgb, ws_brightness);\n    ws_dirty = 0;")
    text = replace(text, "u8 smcpad_hw_rgb_show(void)",
                   "void smcpad_hw_rgb_refresh(void) { ws_dirty = 1; }\n\nu8 smcpad_hw_rgb_show(void)")
    # Preserve a complete transfer across runtime LSB clock changes.
    text = replace(text, "static void smcpad_clock_enter(void)\n{\n}", """static void smcpad_clock_enter(void)
{
    if (hw_up && ws_busy)
        while (!(JL_SPI1->CON & SPI_PND)) {}
}""")
    text = replace(text, "    JL_SPI1->CON |= SPI_CLR_PND;\n    JL_SPI1->ADR = (u32)ws_buf;",
                   """    local_irq_disable();
    JL_SPI1->CON |= SPI_CLR_PND;
    JL_SPI1->ADR = (u32)ws_buf;""")
    text = replace(text, "    ws_busy = 1;\n    return 1;", "    ws_busy = 1;\n    local_irq_enable();\n    return 1;")
    start = text.index("            struct smcpad_pad_ev e;")
    end = text.index("        } else if (pads.phase", start)
    text = text[:start] + """            // Keep calibration and baseline tracking. The engine owns hit detection.
            smcpad_pad_sample(&pad_state[pad], &pad_cfg, pads.polarity, res, NULL);
""" + text[end:]
    text = replace(text, "u16 smcpad_hw_pad_baseline(u8 pad)", """s16 smcpad_hw_pad_delta(u8 pad)
{
    s16 raw = pads.raw[pad] - (s16)(pad_state[pad].baseline_q4 >> 4);
    return pads.polarity > 0 ? raw : -raw;
}

u16 smcpad_hw_pad_baseline(u8 pad)""")
    hw.write_text(text)
    implementation = board / "smcpad_logic.c"
    text = replace(implementation.read_text(), "            *vel = smcpad_velocity(c, p->peak);",
                   "            if (vel) *vel = smcpad_velocity(c, p->peak);")
    text = replace(text, "    if (delta >= p->pressure)", "    if (!vel) return SMCPAD_EV_NONE;\n    if (delta >= p->pressure)")
    # A single contrary sample subtracts one frame instead of discarding the
    # entire debounce window. Clean presses still require the same 16 frames.
    text = replace(text, "        } else {\n            d->cnt[i] = 0;\n        }",
                   "        } else if (d->cnt[i]) {\n            --d->cnt[i];\n        }")
    implementation.write_text(text)
    with TemporaryDirectory() as work:
        led_test = Path(work) / "test_factory_led_wire"
        subprocess.run(["cc", "-std=c99", "-Wall", "-Wextra", "-Werror", "-DSMCPAD_HOST_TEST",
                        "-I", board, ROOT / "tests/host/test_factory_led_wire.c",
                        board / "smcpad_logic.c", "-o", led_test], check=True)
        subprocess.run([led_test], check=True)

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
    text = replace(text, "buf[SINCO_MAX_PKT]", "buf[2048]")
    # A full profile (1,789 bytes) plus 90 RX ring headers can exceed 2 KiB.
    text = replace(text, "BLE_RX_RING               2048", "BLE_RX_RING               4096")
    # Retain the MIDI UUID and the JieLi manufacturer data. The complete name
    # fits in the 31-byte scan response alongside the existing vendor field.
    start = text.index("    const char *gap_name", text.index("static int make_set_adv_data(void)\n{"))
    end = text.index("    if (offset > ADV_RSP_PACKET_MAX)", start)
    text = text[:start] + text[end:]
    rsp = "    if (offset > ADV_RSP_PACKET_MAX) {\n        puts(\"***rsp_data overflow!!!!!!"
    name = ("    const char *gap_name = ble_comm_get_gap_name();\n"
            "    offset += make_eir_packet_data(&buf[offset], offset, HCI_EIR_DATATYPE_COMPLETE_LOCAL_NAME,\n"
            "                                   (void *)gap_name, strlen(gap_name));\n")
    text = replace(text, rsp, name + rsp)
    text = replace(text, "static int smcpad_event_packet_handler(int event, u8 *packet, u16 size, u8 *ext_param);",
                   "extern const char *jp_device_name(void);\n"
                   "static void adv_config_set(void);\n"
                   "static int smcpad_event_packet_handler(int event, u8 *packet, u16 size, u8 *ext_param);")
    text = replace(text, "    ble_comm_set_config_name(SMCPAD_DEVICE_NAME, 0);\n", "")
    text = replace(text, "    ret |= make_set_adv_data();", "    ble_comm_set_config_name(jp_device_name(), 0);\n"
                   "    ret |= make_set_adv_data();")
    text = replace(text, "            con_handle = 0;\n            link_encrypted", "            con_handle = 0;\n"
                   "            adv_config_set();\n            link_encrypted")
    text = replace(text, "    ble_module_enable((u8)en);",
                   "    if (en && !con_handle) adv_config_set();\n    ble_module_enable((u8)en);")
    text = replace(text, "static void enable_in_app_core(int en)", r"""static u8 peer[7], blocked_peer[7], handoff;
static u16 handoff_timer;
static void finish_handoff(void *unused)
{
    handoff = 0;
    handoff_timer = 0;
}
static void switch_peer_in_app_core(int unused)
{
    if (!handoff || !con_handle) {
        handoff = 0;
        return;
    }
    if (handoff_timer) sys_timeout_del(handoff_timer);
    memcpy(blocked_peer, peer, sizeof peer);
    handoff = 1;
    handoff_timer = sys_timeout_add(NULL, finish_handoff, 15000);
    ble_comm_disconnect(con_handle);
}
void ble_smcpad_switch_peer(void)
{
    int msg[3] = {(int)switch_peer_in_app_core, 1, 0};
    if (!con_handle) return;
    handoff = 1;
    if (os_taskq_post_type("app_core", Q_CALLBACK, 3, msg)) handoff = 0;
}
u8 ble_smcpad_handoff_pending(void) { return handoff; }
static void enable_in_app_core(int en)""")
    text = replace(text, "        con_handle = little_endian_read_16(packet, 0);", r"""        con_handle = little_endian_read_16(packet, 0);
        // JieLi supplies the HCI LE Connection Complete event, with type and address at bytes 7–13.
        memcpy(peer, ext_param + 7, sizeof peer);
        peer[0] &= 1;
        peer_is_bonded = ble_list_check_addr_is_exist(peer + 1, peer[0]);
        u8 identity[6];
        if (ble_list_get_id_addr(peer + 1, peer[0], identity))
            memcpy(peer + 1, identity, sizeof identity);
        if (handoff) {
            if (!memcmp(peer + 1, blocked_peer + 1, 6)) {
                ble_comm_disconnect(con_handle);
                break;
            }
            if (handoff_timer) sys_timeout_del(handoff_timer);
            finish_handoff(NULL);
        }""")
    # The SDK passes HCI status in packet[2]: zero is success.
    text = replace(text, "link_encrypted = packet[2] ? 1 : 0;", "link_encrypted = packet[2] == 0;")
    text = replace(text, "if (packet[3] == LINK_ENCRYPTION_RECONNECT)",
                   "if (!packet[2] && packet[3] == LINK_ENCRYPTION_RECONNECT)")
    # A bonded central may restore encryption after writing the MIDI CCC.
    # Preserve its stored keys instead of requesting pairing in that window.
    text = replace(text, "static u8 link_encrypted, pair_asked;",
                   "static u8 peer_is_bonded;\nstatic u8 link_encrypted, pair_asked;")
    text = replace(text, "if (h && !link_encrypted && !pair_asked)",
                   "if (h && !peer_is_bonded && !link_encrypted && !pair_asked)")
    ble.write_text(text)
    header = board / "smcpad_board.h"
    text = replace(header.read_text(), "SMCPAD_BTN_DEBOUNCE_FRAMES 48",
                   "SMCPAD_BTN_DEBOUNCE_FRAMES 16")
    header.write_text(text)

    usb = args.sdk / "apps/common/device/usb/device/usb_midi.c"
    text = replace(usb.read_text(), "void usb_midi_get_product_str(u8 *ptr)",
                   "extern const char *jp_device_name(void);\n\nvoid usb_midi_get_product_str(u8 *ptr)")
    text = replace(text, "ascii_to_usb_string(ptr, SMCPAD_USB_PRODUCT, 64);",
                   "ascii_to_usb_string(ptr, jp_device_name(), 64);")
    usb.write_text(text)
    app = args.sdk / "apps/spp_and_le/examples/trans_data/app_spp_and_le.c"
    text = replace(app.read_text(), "static void spple_app_start()\n{",
                   "static void spple_app_start()\n{\n    extern void jp_init_identity(void);\n    jp_init_identity();")
    # The matrix goes straight to the JAMbo engine. Do not retain the SDK
    # demo's disconnect/soft-off actions for key drivers disabled on this board.
    text = replace(text, "        spple_key_event_handler(event);",
                   "#if TCFG_ADKEY_ENABLE || TCFG_IOKEY_ENABLE || TCFG_IRKEY_ENABLE\n"
                   "        spple_key_event_handler(event);\n"
                   "#endif")
    app.write_text(text)
    # Preserve boot initialization while omitting the SDK's verbose startup diagnostics.
    setup = args.sdk / "cpu/br25/setup.c"
    banner = (
        r'    log_i("\n~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~");' '\n'
        '    log_i("         setup_arch %s %s", __DATE__, __TIME__);\n'
        r'    log_i("~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\n");' '\n'
    )
    setup.write_text(replace(replace(setup.read_text(), banner, ""), "    clock_dump();\n", ""))
    header = board / "ble_smcpad.h"
    header.write_text(replace(header.read_text(), '"SMC-PAD"', '"JAMboPAD"'))
    # Fit the 005 partition by omitting RCSP debug console output.
    rcsp = args.sdk / "apps/common/third_party_profile/jieli/JL_rcsp"
    for path in (rcsp / "rcsp_bluetooth.c", rcsp / "rcsp_updata/rcsp_user_update.c"):
        text = replace(path.read_text(), "#define RCSP_DEBUG_EN", "/* RCSP debug output disabled. */")
        # This source guards the logging macros with the protocol flag.
        if path.name == "rcsp_user_update.c":
            text = replace(text, "#ifdef RCSP_BTMATE_EN\n#define rcsp_putchar",
                           "#ifdef RCSP_DEBUG_EN\n#define rcsp_putchar")
        path.write_text(text)

    for path, flag in (
        (rcsp / "rcsp_updata/rcsp_ch_loader_download.c", "LMP_CH_UPDATE_DEBUG_EN\t1"),
        (rcsp.parents[1] / "common/custom_cfg.c", "CUSTOM_CFG_DEBUG_EN 1"),
    ):
        path.write_text(replace(path.read_text(), flag, flag[:-1] + "0"))

    mk = board / "Makefile"
    sources = " ".join(str(BOARD / f"{name}.cpp") for name in ("jp_config", "jp_engine", "jp_board"))
    text = replace(mk.read_text(), "cpp_SRC_FILES :=", "cpp_SRC_FILES := " + sources)
    # Leave room for the stock resources in the smaller 005 OTA partition.
    text = replace(text, "--plugin-opt=-pi32v2-merge-max-offset=4096", "--plugin-opt=-pi32v2-merge-max-offset=8")
    text = replace(text, "--plugin-opt=-global-merge-on-const", "")
    text = replace(text, "--plugin-opt=-inline-threshold=5", "--plugin-opt=-inline-threshold=0")
    text = replace(text, "--plugin-opt=-inline-max-allocated-size=32", "--plugin-opt=-inline-max-allocated-size=10")
    # Merge short identical instruction tails in the release build.
    text = replace(text, "--gc-sections", "--gc-sections --plugin-opt=-tail-merge-size=1 --plugin-opt=-tail-merge-threshold=100")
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
    # The smaller stock code window also contains config.dat and md5.bin.
    if (len(app) + 3) // 4 * 4 + 0x1120 + 0x360 + 0x180 + 0x40 > 0x25A00:
        raise ValueError(f"JAMboPAD exceeds the factory OTA code partition: {len(app)} bytes")
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "app.bin").write_bytes(app)
    (args.output / "manifest.json").write_text(json.dumps({
        "version": VERSION, "sha256": hashlib.sha256(app).hexdigest(),
        "md5": hashlib.md5(app, usedforsecurity=False).hexdigest(),
    }) + "\n")


if __name__ == "__main__":
    main()
