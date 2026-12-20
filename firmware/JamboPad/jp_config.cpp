#include "jp_config.h"
#include <string.h>

namespace jp {

static uint8_t clampU8(int v, int lo, int hi) { return (uint8_t)(v < lo ? lo : v > hi ? hi : v); }
static uint16_t clampU16(int v, int lo, int hi) { return (uint16_t)(v < lo ? lo : v > hi ? hi : v); }

// ------------------------------------------------------------------ scales (JAMbo: Core/Model/Scales.swift)

// bit k: k semitones above the root (checked against the step lists in tests/host)
const uint16_t SCALE_MASKS[SCALE_COUNT] = {
    0xAB5,      // Major          0 2 4 5 7 9 11
    0x5AD,      // Minor          0 2 3 5 7 8 10
    0x6AD,      // Dorian         0 2 3 5 7 9 10
    0x5AB,      // Phrygian       0 1 3 5 7 8 10
    0xAD5,      // Lydian         0 2 4 6 7 9 11
    0x6B5,      // Mixolydian     0 2 4 5 7 9 10
    0x56B,      // Locrian        0 1 3 5 6 8 10
    0x9AD,      // Harmonic minor 0 2 3 5 7 8 11
    0x295,      // Pent major     0 2 4 7 9
    0x4A9,      // Pent minor     0 3 5 7 10
    0xFFF,      // Chromatic
};

int scaleSteps(uint16_t mask, uint8_t steps[12]) {
    int n = 0;
    for (int k = 0; k < 12; k++) if (mask & (1u << k)) steps[n++] = (uint8_t)k;
    if (n == 0) { steps[0] = 0; n = 1; }
    return n;
}

int keysNote(const Layer &l, int root, uint16_t mask, int octave, int row, int col, int &kind, bool allNotes) {
    int vr = 3 - row;                                   // rows counted from the bottom
    int base = 12 * (octave + 1);
    int note;
    if (!allNotes && l.layout == KEYS_IN_KEY) {
        uint8_t steps[12];
        int n = scaleSteps(mask | 1, steps);            // the root is always in
        int k = vr * l.rowStep + col;
        note = base + root + 12 * (k / n) + steps[k % n];
        kind = k % n == 0 ? 2 : 1;
    } else {
        // Keep all 16 pitches in MIDI range, preserving the intervals and key.
        while (base + 3 * l.rowStep + 3 > 127) base -= 12;
        note = base + vr * l.rowStep + col;
        int rel = (note + 12 - root) % 12;
        kind = rel == 0 ? 2 : (mask & (1u << rel)) ? 1 : 0;
    }
    return note < 0 || note > 127 ? -1 : note;
}

// ------------------------------------------------------------------ byte layout

// These records are entirely byte fields in wire order and must stay packed.
static_assert(sizeof(Layer) == 8 && sizeof(Control) == 8 && sizeof(Keys) == 4,
              "profile wire record size");
static constexpr size_t PROFILE_RECORDS_AT = offsetof(Profile, layer);
static constexpr size_t PROFILE_RECORD_BYTES = LAYERS * 8 + CONTROLS * 8 + 6;
static_assert(offsetof(Profile, keys) + sizeof(Keys) == PROFILE_RECORDS_AT + PROFILE_RECORD_BYTES,
              "profile byte records must be contiguous");

static constexpr int SENS_BYTE_FIELDS = offsetof(Sensitivity, atMode) - offsetof(Sensitivity, attackMs) + 1;
static_assert(SENS_BYTE_FIELDS == 11, "packed sensitivity byte fields");

void serializeProfile(const Profile &p, uint8_t *o) {
    int i = 0;
    o[i++] = FORMAT_VERSION;
    for (int k = 0; k < NAME_LEN; k++) o[i++] = (uint8_t)p.name[k] & 0x7F;
    const Sensitivity &s = p.sens;
    o[i++] = s.onThreshold & 0xFF;  o[i++] = s.onThreshold >> 8;
    o[i++] = s.offThreshold & 0xFF; o[i++] = s.offThreshold >> 8;
    o[i++] = s.fullScale & 0xFF;    o[i++] = s.fullScale >> 8;
    memcpy(o + i, reinterpret_cast<const uint8_t *>(&s) + offsetof(Sensitivity, attackMs), SENS_BYTE_FIELDS); i += SENS_BYTE_FIELDS;
    o[i++] = s.atThreshold & 0xFF;  o[i++] = s.atThreshold >> 8;
    o[i++] = s.atIntervalMs;
    memcpy(o + i, s.padGain, sizeof s.padGain); i += sizeof s.padGain;
    memcpy(o + i, reinterpret_cast<const uint8_t *>(&p) + PROFILE_RECORDS_AT, PROFILE_RECORD_BYTES);
}

bool deserializeProfile(const uint8_t *in, Profile &p) {
    if (in[0] != FORMAT_VERSION) return false;
    int i = 1;
    for (int k = 0; k < NAME_LEN; k++) p.name[k] = (char)(in[i++] & 0x7F);
    Sensitivity &s = p.sens;
    s.onThreshold = in[i] | in[i + 1] << 8; i += 2;
    s.offThreshold = in[i] | in[i + 1] << 8; i += 2;
    s.fullScale = in[i] | in[i + 1] << 8; i += 2;
    memcpy(reinterpret_cast<uint8_t *>(&s) + offsetof(Sensitivity, attackMs), in + i, SENS_BYTE_FIELDS); i += SENS_BYTE_FIELDS;
    s.atThreshold = in[i] | in[i + 1] << 8; i += 2;
    s.atIntervalMs = in[i++];
    memcpy(s.padGain, in + i, sizeof s.padGain); i += sizeof s.padGain;
    memcpy(reinterpret_cast<uint8_t *>(&p) + PROFILE_RECORDS_AT, in + i, PROFILE_RECORD_BYTES);
    sanitize(p);
    return true;
}

void serializeDevice(const Device &d, uint8_t *o) {
    o[0] = FORMAT_VERSION;
    o[1] = d.side;
    o[2] = d.active;
    o[3] = d.thru;
    o[4] = d.controlsOut;
    o[5] = (d.ble ? 1 : 0) | (d.sideAssigned ? 2 : 0);
}

bool deserializeDevice(const uint8_t *in, Device &d) {
    if (in[0] != FORMAT_VERSION) return false;
    d.side = in[1] == SIDE_LEFT ? SIDE_LEFT : SIDE_RIGHT;
    d.active = in[2] < PROFILES ? in[2] : 0;
    d.thru = in[3] <= THRU_CLOCK_ONLY ? in[3] : (uint8_t)THRU_CLOCK;
    d.controlsOut = in[4] ? 1 : 0;
    d.ble = in[5] & 1;
    d.sideAssigned = in[5] & 2;
    return true;
}

static uint8_t migratePadColor(uint8_t color) {
    color %= 48;
    if (!(color & 15)) return 0;
    return color < 16 ? color : 32 | (color & 15);
}

void sanitize(Profile &p) {
    for (int k = 0; k < NAME_LEN; k++) {
        char c = p.name[k];
        if (c != 0 && (c < 32 || c > 126)) p.name[k] = '_';
    }
    Sensitivity &s = p.sens;
    s.onThreshold = clampU16(s.onThreshold, 20, 1000);
    s.offThreshold = clampU16(s.offThreshold, 10, s.onThreshold - 5);
    s.fullScale = clampU16(s.fullScale, s.onThreshold + 20, 1023);
    s.attackMs = clampU8(s.attackMs, 1, 40);
    if (s.curve >= CURVE_COUNT) s.curve = CURVE_LINEAR;
    s.velMin = clampU8(s.velMin, 1, 127);
    s.velMax = clampU8(s.velMax, s.velMin, 127);
    s.fixedVelocity = clampU8(s.fixedVelocity, 1, 127);
    for (int k = 0; k < 5; k++) s.custom[k] = clampU8(s.custom[k], 0, 127);
    if (s.atMode > AT_POLY) s.atMode = AT_OFF;
    s.atThreshold = clampU16(s.atThreshold, s.onThreshold, s.fullScale - 10);
    s.atIntervalMs = clampU8(s.atIntervalMs, 2, 100);
    for (int k = 0; k < PADS; k++) s.padGain[k] = clampU8(s.padGain[k], 50, 200);
    for (int L = 0; L < LAYERS; L++) {
        Layer &l = p.layer[L];
        if (l.type > LAYER_KEYS) l.type = LAYER_OFF;
        l.channel &= 0x0F;
        if (l.layout > KEYS_IN_KEY) l.layout = KEYS_CHROMATIC;
        l.rowStep = clampU8(l.rowStep, 1, 12);
        l.rootColor &= 0x0F;
        if (L < 3 && l.pressedColor == 0x80) {
            l.scaleColor &= 15;
            l.outColor = clampU8(l.outColor, 0, 112);
        } else {
            l.scaleColor &= 15; l.outColor &= 15; l.pressedColor &= 15;
        }
    }
    if (p.layer[0].type == LAYER_OFF) p.layer[0].type = LAYER_CUSTOM;     // there is always a layer
    for (int c = 0; c < CONTROLS; c++) {
        Control &x = p.ctl[c];
        x.channel &= 0x0F;
        x.number &= 0x7F;
        if (c >= CTL_KNOB0) {
            if (x.type != MSG_OFF) x.type = MSG_CC;                         // knobs send CC
            if (x.mode > KNOB_RELSIGN) x.mode = KNOB_ABS;
            x.a &= 0x7F; x.b &= 0x7F;
            x.c = clampU8(x.c, 1, 16);
            x.d = 0;
        } else if (c >= CTL_BUTTON0) {
            if (x.type > MSG_ACTION) x.type = MSG_OFF;
            if (x.type == MSG_ACTION) {
                if (x.number >= ACT_COUNT) x.number = ACT_LAYER;
                int most = x.number == ACT_PROFILE ? PROFILES : LAYERS;
                x.a = x.a < most ? x.a : 0;
            } else {
                x.a = 0;
            }
            const bool action = x.type == MSG_ACTION;
            if (x.mode > (action && supportsButtonMode(x.number) ? MODE_SWITCH : MODE_TOGGLE))
                x.mode = MODE_MOMENTARY;
            const bool bank = action && x.number == ACT_LAYER;
            if (bank && !(x.d & 1)) x.mode = MODE_TOGGLE;  // 0.8.5 Bank was always latched
            const bool eligible = action ? supportsButtonMode(x.number) : x.type == MSG_NOTE || x.type == MSG_CC;
            x.d = (action ? (uint8_t)bank : x.d & 14) | (eligible ? x.d & ALLOW_MODE_SWITCH : 0);
            if (c != CTL_BUTTON0 + PAD_BANK_BUTTON || x.b > MODE_SWITCH) x.b = 0;
            x.c = 0;
        } else {
            if (x.type > MSG_PC) x.type = MSG_OFF;
            if (x.mode > MODE_TOGGLE) x.mode = MODE_MOMENTARY;
            x.a = migratePadColor(x.a);
            x.b = migratePadColor(x.b);
            x.c = migratePadColor(x.c);
            x.d = 0;
        }
    }
    if (p.ledMode > LED_BOTH) p.ledMode = LED_BOTH;
    if (p.startLayer >= LAYERS || p.layer[p.startLayer].type == LAYER_OFF) p.startLayer = 0;
    p.keys.root %= 12;
    if (p.keys.scale >= SCALE_COUNT) p.keys.scale = 0;
    p.keys.octave = clampU8(p.keys.octave, 0, 7);
    p.keys.followHost = p.keys.followHost ? 1 : 0;
}

// ------------------------------------------------------------------ 8-to-7 packing

size_t packedSize(size_t n) { return n + (n + 6) / 7; }

size_t pack7(const uint8_t *in, size_t n, uint8_t *out) {
    size_t o = 0;
    for (size_t i = 0; i < n; i += 7) {
        size_t len = n - i < 7 ? n - i : 7;
        uint8_t hi = 0;
        for (size_t k = 0; k < len; k++) hi |= (uint8_t)((in[i + k] >> 7) << k);
        out[o++] = hi;
        for (size_t k = 0; k < len; k++) out[o++] = in[i + k] & 0x7F;
    }
    return o;
}

size_t unpack7(const uint8_t *in, size_t n, uint8_t *out) {
    size_t o = 0;
    while (n) {
        size_t len = n < 8 ? n : 8;
        uint8_t hi = *in++;
        if (len < 2 || (hi >> (len - 1))) return 0;
        n -= len;
        while (--len) {
            out[o++] = (*in++ & 0x7F) | ((hi & 1) << 7);
            hi >>= 1;
        }
    }
    return o;
}

// ------------------------------------------------------------------ geometry
// RIGHT (as the unit comes): knobs on the left (knob 1 bottom-left), pads (pad 1 bottom-left),
// buttons in a column on the right edge. LEFT: the same turned by 180 degrees.

void padPosition(Side side, int pad, int &row, int &col) {
    row = 3 - pad / 4;
    col = pad % 4;
    if (side == SIDE_LEFT) { row = 3 - row; col = 3 - col; }
}

int padAt(Side side, int row, int col) {
    if (side == SIDE_LEFT) { row = 3 - row; col = 3 - col; }
    return (3 - row) * 4 + col;
}

void knobPosition(Side side, int knob, int &row, int &col) {
    row = 3 - knob / 2;
    col = knob % 2;
    if (side == SIDE_LEFT) { row = 3 - row; col = 1 - col; }
}

int knobAt(Side side, int row, int col) {
    if (side == SIDE_LEFT) { row = 3 - row; col = 1 - col; }
    return (3 - row) * 2 + col;
}

int buttonSlot(Side side, int button) { return side == SIDE_LEFT ? BUTTONS - 1 - button : button; }
int buttonAt(Side side, int slot) { return side == SIDE_LEFT ? BUTTONS - 1 - slot : slot; }

// ------------------------------------------------------------------ defaults
// JAMbo (docs/jambo.md): knobs = its 4x4 knob grid, CC row * 4 + column, on channel 1 for LEFT and 2 for RIGHT.
// The left unit holds columns 1–2. Left unit: layers SEQ (ch 2), KEYS (ch 4), MUTE (ch 5),
// TRACK (ch 6), picked by its top four buttons; its other buttons notes 4..9 on ch 2. Right unit:
// one layer, notes 36..51 and buttons notes 0..9 on ch 3. Channels below are 0-based.

void defaultDevice(Device &d) {
    d.side = SIDE_RIGHT;
    d.active = 0;
    d.thru = THRU_CLOCK;
    d.controlsOut = 0;
    d.ble = 1;
    d.sideAssigned = false;
}

static void customLayer(Profile &p, Side side, int L, uint8_t ch, uint8_t idle, uint8_t host) {
    p.layer[L] = Layer{LAYER_CUSTOM, ch, KEYS_CHROMATIC, 4, 0, 0, 0, 0};
    for (int pad = 0; pad < PADS; pad++) {
        int row, col;
        padPosition(side, pad, row, col);
        Control &x = p.ctl[L * PADS + pad];
        x.type = MSG_NOTE; x.channel = ch; x.number = (uint8_t)(36 + (3 - row) * 4 + col);
        x.mode = MODE_MOMENTARY;
        x.a = idle; x.b = 1; x.c = host;
    }
}

void defaultProfile(Profile &p, Side side) {
    memset(&p, 0, sizeof p);
    const char *name = side == SIDE_LEFT ? "JAMbo L" : "JAMbo R";
    strncpy(p.name, name, NAME_LEN);
    Sensitivity &s = p.sens;
    s.onThreshold = 150;
    s.offThreshold = 80;
    s.fullScale = 960;
    s.attackMs = 9;
    s.curve = CURVE_LINEAR;
    s.velMin = 1;
    s.velMax = 127;
    s.fixedVelocity = 100;
    const uint8_t custom[5] = {0, 32, 64, 96, 127};
    memcpy(s.custom, custom, 5);
    s.atMode = AT_OFF;
    s.atThreshold = 300;
    s.atIntervalMs = 10;
    for (int k = 0; k < PADS; k++) s.padGain[k] = 100;

    // every bank OFF to begin with (pads OFF), then the ones the side uses
    for (int L = 0; L < LAYERS; L++) {
        p.layer[L] = Layer{LAYER_OFF, 0, KEYS_CHROMATIC, 4, 5, 1, 0, 7};
        for (int pad = 0; pad < PADS; pad++) p.ctl[L * PADS + pad] = Control{MSG_OFF, 0, 0, 0, 0, 1, 5, 0};
    }
    if (side == SIDE_LEFT) {
        customLayer(p, side, 0, 1, 0, 5);                           // SEQ: steps, yellow from the app
        p.layer[1] = Layer{LAYER_KEYS, 3, KEYS_CHROMATIC, 4, 5, 1, 0, 7};   // KEYS: root yellow, scale white
        customLayer(p, side, 2, 4, 0, 2);                           // MUTE: red from the app
        customLayer(p, side, 3, 5, 0, 1);                           // TRACK: white from the app
    } else {
        customLayer(p, side, 0, 2, 0, 5);
    }
    uint8_t ch = side == SIDE_LEFT ? 1 : 2;
    for (int b = 0; b < BUTTONS; b++) {
        int slot = buttonSlot(side, b);
        Control &x = p.ctl[CTL_BUTTON0 + b];
        if (side == SIDE_LEFT && slot < 4) {
            x = Control{MSG_ACTION, 0, ACT_LAYER, MODE_TOGGLE, (uint8_t)slot, 0, 0, 1};
        } else {
            x = Control{MSG_NOTE, ch, (uint8_t)slot, MODE_MOMENTARY, 0, 0, 0, 0};
        }
    }
    for (int k = 0; k < KNOBS; k++) {
        int row, col;
        knobPosition(side, k, row, col);
        int gridCol = (side == SIDE_LEFT ? 0 : 2) + col;
        p.ctl[CTL_KNOB0 + k] = Control{MSG_CC, (uint8_t)(side == SIDE_RIGHT), (uint8_t)(row * 4 + gridCol), KNOB_ABS, 0, 127, 1, 0};
    }
    p.ledMode = LED_BOTH;
    p.startLayer = 0;
    p.keys = Keys{0, 0, 3, 1};      // C major, octave 3 (as JAMbo), follow the app
}

// ------------------------------------------------------------------ velocity

// Exact 16-bit samples of sqrt(x), expm1(3*x)/expm1(3) and log10(1+9*x).
// Beyond the first 12 samples, signed third differences fit in four bits.
static const uint16_t CURVE_START[3][12] = {
    {0, 5838, 8257, 10112, 11677, 13055, 14301, 15447, 16513, 17515, 18462, 19364},
    {0, 83, 167, 254, 343, 434, 527, 623, 720, 821, 923, 1028},
    {0, 1964, 3801, 5526, 7153, 8692, 10151, 11540, 12864, 14130, 15341, 16502}
};
static const uint8_t CURVE_DELTA[3][58] = {
    {84, 38, 66, 33, 33, 48, 47, 16, 32, 47, 240, 17,
     0, 241, 242, 0, 242, 63, 45, 0, 0, 0, 241, 1,
     47, 30, 225, 242, 16, 31, 31, 31, 0, 240, 226, 17,
     46, 46, 31, 46, 31, 15, 241, 32, 45, 240, 1, 31,
     240, 241, 226, 1, 240, 17, 30, 47, 255, 2},
    {240, 32, 30, 0, 16, 46, 15, 1, 31, 0, 225, 17,
     240, 32, 46, 46, 31, 240, 226, 242, 241, 1, 241, 16,
     16, 46, 0, 0, 241, 242, 241, 242, 16, 241, 241, 211,
     3, 31, 241, 242, 17, 47, 47, 31, 1, 32, 31, 1,
     17, 63, 62, 0, 48, 47, 0, 227, 228, 3},
    {22, 52, 34, 3, 4, 2, 228, 243, 243, 243, 32, 225,
     3, 0, 1, 1, 0, 226, 242, 226, 17, 240, 242, 63,
     255, 1, 63, 239, 2, 0, 0, 16, 15, 1, 47, 30,
     240, 2, 46, 15, 241, 241, 1, 31, 240, 226, 1, 225,
     1, 225, 242, 225, 242, 16, 31, 15, 210, 2}
};

void buildVelocityLut(const Sensitivity &s, uint8_t lut[128]) {
    const unsigned span = s.velMax - s.velMin;
    int sample = 0, slope = 0, curvature = 0;
    lut[0] = 0;
    for (unsigned i = 0; i <= 126; ++i) {
        unsigned num = i, den = 126;
        switch (s.curve) {
            case CURVE_FIXED: lut[i + 1] = s.fixedVelocity; continue;
            case CURVE_SOFT: case CURVE_EXP: case CURVE_LOG: {
                const int curve = s.curve == CURVE_SOFT ? 0 : s.curve == CURVE_EXP ? 1 : 2;
                if (i < 12) {
                    sample = CURVE_START[curve][i];
                    if (i == 11) {
                        slope = sample - CURVE_START[curve][10];
                        curvature = slope - (CURVE_START[curve][10] - CURVE_START[curve][9]);
                    }
                } else {
                    const unsigned offset = i - 12;
                    const int bits = (CURVE_DELTA[curve][offset / 2] >> (4 * (offset & 1))) & 15;
                    curvature += (bits ^ 8) - 8;
                    slope += curvature;
                    sample += slope;
                }
                num = sample; den = 65535;
                break;
            }
            case CURVE_HARD: num = i * i; den = 126 * 126; break;
            case CURVE_SCURVE: num = i * i * (378 - 2 * i); den = 126 * 126 * 126; break;
            case CURVE_CUSTOM: {
                unsigned k = i * 4 / 126, part = i * 4 % 126;
                num = s.custom[k] * (126 - part);
                if (part) num += s.custom[k + 1] * part;
                den = 127 * 126;
                break;
            }
        }
        lut[i + 1] = s.velMin + (num * span + den / 2) / den;
    }
}

uint8_t linearVelocity(const Sensitivity &s, int pad, uint16_t peak) {
    long p = (long)peak * s.padGain[pad] / 100;
    long v = (p - s.onThreshold) * 127 / (s.fullScale - s.onThreshold);
    return clampU8((int)v, 1, 127);
}

uint8_t pressureLevel(const Sensitivity &s, int pad, uint16_t raw) {
    long p = (long)raw * s.padGain[pad] / 100;
    if (p <= s.atThreshold) return 0;
    long v = (p - s.atThreshold) * 127 / (s.fullScale - s.atThreshold);
    return clampU8((int)v, 0, 127);
}

// The first three banks' unused KEYS color bytes carry the three optional CC mappings.
uint16_t specialMapping(const Profile &p, Side side, uint8_t action) {
    const uint8_t mode = action - ACT_SEQ;
    const Layer &l = p.layer[mode];
    if (l.pressedColor == 0x80) return (uint16_t)l.scaleColor << 8 | l.outColor;
    return (uint16_t)((side == SIDE_LEFT ? 10 : 13) + mode) << 8 | 36;
}

// ------------------------------------------------------------------ colours

static const uint32_t PALETTE[16] = {
    0x000000, 0xFFFFFF, 0xFF0000, 0xFF4000, 0xFF8000, 0xFFC000, 0x80FF00, 0x00FF00,
    0x00FF80, 0x00FFFF, 0x0080FF, 0x0000FF, 0x4000FF, 0x8000FF, 0xFF00FF, 0xFF0080,
};

uint32_t paletteRgb(uint8_t index, uint8_t level) {
    uint32_t c = PALETTE[index & 15];
    if (index >= 16) level = index < 32 ? DIM_LED : 127;
    if (level > 127) level = 127;
    uint32_t r = ((c >> 16) & 0xFF) * level / 127, g = ((c >> 8) & 0xFF) * level / 127, b = (c & 0xFF) * level / 127;
    return r << 16 | g << 8 | b;
}

}  // namespace jp
