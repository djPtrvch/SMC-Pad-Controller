#include "app_config.h"
#include "system/includes.h"
#include "smcpad_board.h"
#include "usb_midi.h"
#include "ble_midi.h"
#include "ble_smcpad.h"

extern void jp_start(u32), jp_tick(u32), jp_pad(int, u16, u32);
extern void jp_ble_reset(void);
extern u8 smcpad_hw_button_pop(u16 *);
extern s16 smcpad_hw_pad_delta(u8);
extern void jp_knob(int, int), jp_buttons(u16, u32), jp_input(int, const u8 *, unsigned);
static OS_SEM wake;
static struct ble_midi_dec decoder;
static struct ble_midi_enc encoder;
static u32 generation;
static s32 count[8];
static u8 pending[512];
static unsigned pending_len;

SMCPAD_RAM_CODE static void notify_task(void) { os_sem_post(&wake); }
static void usb_message(u8 cable, const u8 *m, u32 n) {
    if (!cable && *m != 0xf0) jp_input(0, m, n);
}
static void usb_sysex(u8 cable, u8 byte) { if (!cable) jp_input(0, &byte, 1); }
static void ble_message(void *ctx, const u8 *m, u32 n) {
    if (*m != 0xf0) jp_input(1, m, n);
}
static void ble_sysex(void *ctx, u8 byte) { jp_input(1, &byte, 1); }
static void flush_midi(void) {
    if (!pending_len) pending_len = ble_midi_enc_take(&encoder, pending);
    if (pending_len && !ble_smcpad_midi_send(pending, pending_len)) pending_len = 0;
}
void jp_send_midi(const u8 *m, int n) {
    usb_midi_send_msg(1, m, n);
    if (*m == 0xf0) {
        const u8 midi_hello = m[4] == 0x41 && n == 16;
        if (!midi_hello) {
            ble_smcpad_sinco_reply(m, n);
            if (m[4] != 0x65 && m[4] != 0x67 && m[4] != 0x68 && m[4] != 0x69 &&
                m[4] != 0x6c && m[4] != 0x6d && m[4] != 0x6f) return;
        }
    }
    if (ble_smcpad_midi_ready()) {
        // Keep these short JAMbo events in a single packet, including the F7 timestamp.
        if (*m == 0xf0 && encoder.len + n + 3 > encoder.max) {
            flush_midi();
            if (encoder.len + n + 3 > encoder.max) return;
        }
        if (!ble_midi_enc_add(&encoder, smcpad_hw_ms(), m, n)) {
            flush_midi();
            ble_midi_enc_add(&encoder, smcpad_hw_ms(), m, n);
        }
    }
}
static void task(void *unused) {
    static u8 buf[512];
    u8 calibrated = 0;
    u16 buttons = 0;
    generation = ble_smcpad_conn_gen() - 1;
    jp_start(smcpad_hw_ms());
    smcpad_hw_fast_wake(1);
    for (;;) {
        os_sem_pend(&wake, 1);
        clr_wdt();
        smcpad_hw_notified();
        u32 now = smcpad_hw_ms();
        if (generation != ble_smcpad_conn_gen()) {
            generation = ble_smcpad_conn_gen();
            pending_len = 0;
            jp_ble_reset();
            ble_midi_enc_init(&encoder, ble_smcpad_payload_max());
            ble_midi_dec_init(&decoder, ble_message, ble_sysex, NULL);
        }
        while (smcpad_hw_button_pop(&buttons)) jp_buttons(buttons, now);
        jp_buttons(buttons, now);
        if (!calibrated && smcpad_hw_pad_calibrated()) {
            smcpad_hw_pad_begin();
            calibrated = 1;
        }
        if (calibrated) {
            for (int p = 0; p < 16; ++p) {
                int delta = smcpad_hw_pad_delta(p);
                jp_pad(p, delta < 0 ? 0 : delta > 1023 ? 1023 : delta, now);
            }
        }
        for (int k = 0; k < 8; ++k) {
            int steps = (smcpad_hw_knob_count(k) - count[k]) / 2;
            if (steps) { count[k] += steps * 2; jp_knob(k, steps); }
        }
        usb_midi_poll(usb_message);
        u32 len;
        u8 type;
        for (unsigned i = 0; i < 8 && (len = ble_smcpad_rx_pop(&type, buf, sizeof(buf))); ++i) {
            if (type == BLE_SMCPAD_RX_MIDI) ble_midi_dec_packet(&decoder, buf, len);
            else if (type == BLE_SMCPAD_RX_SINCO) jp_input(2, buf, len);
        }
        jp_tick(now);
        flush_midi();
        ble_smcpad_poll(now);
        smcpad_hw_sync_sdk_adc();
    }
}
void smcpad_start(void) {
    static u8 started;
    if (started) return;
    started = 1;
    os_sem_create(&wake, 0);
    smcpad_hw_init(notify_task);
    ble_smcpad_set_notify(notify_task);
    usb_midi_set_rx_notify(notify_task);
    usb_midi_set_sysex_hook(usb_sysex);
    os_task_create(task, NULL, 2, 768, 0, "smcpad");
}
