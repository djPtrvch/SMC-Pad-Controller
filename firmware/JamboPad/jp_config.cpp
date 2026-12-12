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

int keysNote(const Layer &l, int root, uint16_t mask, int octave, int row, int col, int &kind) {
    int vr = 3 - row;                                   // rows counted from the bottom
    int base = 12 * (octave + 1) + root;
    int note;
    if (l.layout == KEYS_IN_KEY) {
        uint8_t steps[12];
        int n = scaleSteps(mask | 1, steps);            // the root is always in
        int k = vr * l.rowStep + col;
        note = base + 12 * (k / n) + steps[k % n];
        kind = k % n == 0 ? 2 : 1;
    } else {
        // Keep all 16 pitches in MIDI range, preserving the intervals and key.
        while (base + 3 * l.rowStep + 3 > 127) base -= 12;
        note = base + vr * l.rowStep + col;
        int rel = ((note - root) % 12 + 12) % 12;
        kind = rel == 0 ? 2 : (mask & (1u << rel)) ? 1 : 0;
    }
    return note < 0 || note > 127 ? -1 : note;
}

// ------------------------------------------------------------------ byte layout

void serializeProfile(const Profile &p, uint8_t *o) {
    int i = 0;
    o[i++] = FORMAT_VERSION;
    for (int k = 0; k < NAME_LEN; k++) o[i++] = (uint8_t)p.name[k] & 0x7F;
    const Sensitivity &s = p.sens;
    o[i++] = s.onThreshold & 0xFF;  o[i++] = s.onThreshold >> 8;
    o[i++] = s.offThreshold & 0xFF; o[i++] = s.offThreshold >> 8;
    o[i++] = s.fullScale & 0xFF;    o[i++] = s.fullScale >> 8;
    o[i++] = s.attackMs;
    o[i++] = s.curve;
    o[i++] = s.velMin;
    o[i++] = s.velMax;
    o[i++] = s.fixedVelocity;
    for (int k = 0; k < 5; k++) o[i++] = s.custom[k];
    o[i++] = s.atMode;
    o[i++] = s.atThreshold & 0xFF;  o[i++] = s.atThreshold >> 8;
    o[i++] = s.atIntervalMs;
    for (int k = 0; k < PADS; k++) o[i++] = s.padGain[k];
    for (int L = 0; L < LAYERS; L++) {
        const Layer &l = p.layer[L];
        o[i++] = l.type; o[i++] = l.channel; o[i++] = l.layout; o[i++] = l.rowStep;
        o[i++] = l.rootColor; o[i++] = l.scaleColor; o[i++] = l.outColor; o[i++] = l.pressedColor;
    }
    for (int c = 0; c < CONTROLS; c++) {
        const Control &x = p.ctl[c];
        o[i++] = x.type; o[i++] = x.channel; o[i++] = x.number; o[i++] = x.mode;
        o[i++] = x.a; o[i++] = x.b; o[i++] = x.c; o[i++] = x.d;
    }
    o[i++] = p.ledMode;
    o[i++] = p.startLayer;
    o[i++] = p.keys.root; o[i++] = p.keys.scale; o[i++] = p.keys.octave; o[i++] = p.keys.followHost;
}

bool deserializeProfile(const uint8_t *in, Profile &p) {
    if (in[0] != FORMAT_VERSION) return false;
    int i = 1;
    for (int k = 0; k < NAME_LEN; k++) p.name[k] = (char)(in[i++] & 0x7F);
    Sensitivity &s = p.sens;
    s.onThreshold = in[i] | in[i + 1] << 8; i += 2;
    s.offThreshold = in[i] | in[i + 1] << 8; i += 2;
    s.fullScale = in[i] | in[i + 1] << 8; i += 2;
    s.attackMs = in[i++];
    s.curve = in[i++];
    s.velMin = in[i++];
    s.velMax = in[i++];
    s.fixedVelocity = in[i++];
    for (int k = 0; k < 5; k++) s.custom[k] = in[i++];
    s.atMode = in[i++];
    s.atThreshold = in[i] | in[i + 1] << 8; i += 2;
    s.atIntervalMs = in[i++];
    for (int k = 0; k < PADS; k++) s.padGain[k] = in[i++];
    for (int L = 0; L < LAYERS; L++) {
        Layer &l = p.layer[L];
        l.type = in[i++]; l.channel = in[i++]; l.layout = in[i++]; l.rowStep = in[i++];
        l.rootColor = in[i++]; l.scaleColor = in[i++]; l.outColor = in[i++]; l.pressedColor = in[i++];
    }
    for (int c = 0; c < CONTROLS; c++) {
        Control &x = p.ctl[c];
        x.type = in[i++]; x.channel = in[i++]; x.number = in[i++]; x.mode = in[i++];
        x.a = in[i++]; x.b = in[i++]; x.c = in[i++]; x.d = in[i++];
    }
    p.ledMode = in[i++];
    p.startLayer = in[i++];
    p.keys.root = in[i++]; p.keys.scale = in[i++]; p.keys.octave = in[i++]; p.keys.followHost = in[i++];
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
    d.thru = in[3] <= THRU_ALL ? in[3] : (uint8_t)THRU_CLOCK;
    d.controlsOut = in[4] ? 1 : 0;
    d.ble = in[5] & 1;
    d.sideAssigned = in[5] & 2;
    return true;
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
            if (x.mode > MODE_TOGGLE) x.mode = MODE_MOMENTARY;
            if (x.type == MSG_ACTION) {
                if (x.number >= ACT_COUNT) x.number = ACT_LAYER;
                int most = x.number == ACT_PROFILE ? PROFILES : LAYERS;
                x.a = x.a < most ? x.a : 0;
            } else {
                x.a = 0;
            }
            const bool bank = x.type == MSG_ACTION && x.number == ACT_LAYER;
            if (bank && !x.d) x.mode = MODE_TOGGLE;  // 0.8.5 Bank was always latched
            x.d = x.type == MSG_ACTION ? (uint8_t)bank : x.d & 14;
            x.b = x.c = 0;
        } else {
            if (x.type > MSG_PC) x.type = MSG_OFF;
            if (x.mode > MODE_TOGGLE) x.mode = MODE_MOMENTARY;
            x.a %= 48; x.b %= 48; x.c %= 48; x.d = 0;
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
    for (size_t i = 0; i < n; i += 8) {
        size_t len = n - i < 8 ? n - i : 8;
        if (len < 2) break;
        uint8_t hi = in[i];
        for (size_t k = 1; k < len; k++) out[o++] = (uint8_t)((in[i + k] & 0x7F) | (((hi >> (k - 1)) & 1) << 7));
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

// Sampled at the exact 127 LUT positions. Values (denominator 65535) reproduce
// the original 7-bit rounding for every supported velocity range.
static const uint16_t CURVE_SAMPLES[3][127] = {
    {
        0, 5838, 8257, 10112, 11677, 13055, 14301, 15447, 16513, 17515, 18462, 19364,
        20225, 21050, 21845, 22612, 23353, 24072, 24770, 25449, 26110, 26755, 27384, 28000,
        28602, 29192, 29770, 30337, 30893, 31440, 31977, 32506, 33027, 33539, 34043, 34540,
        35030, 35513, 35990, 36460, 36925, 37384, 37837, 38284, 38727, 39165, 39597, 40026,
        40449, 40868, 41283, 41694, 42101, 42504, 42903, 43298, 43690, 44078, 44463, 44845,
        45223, 45599, 45971, 46340, 46707, 47070, 47431, 47789, 48144, 48497, 48847, 49195,
        49540, 49883, 50223, 50561, 50897, 51231, 51563, 51892, 52220, 52545, 52868, 53190,
        53509, 53827, 54142, 54456, 54768, 55079, 55387, 55694, 55999, 56303, 56605, 56905,
        57204, 57501, 57796, 58091, 58383, 58674, 58964, 59252, 59539, 59825, 60109, 60392,
        60674, 60954, 61233, 61510, 61787, 62062, 62336, 62609, 62881, 63151, 63420, 63689,
        63956, 64222, 64486, 64750, 65013, 65274, 65535,
    },
    {
        0, 83, 167, 254, 343, 434, 527, 623, 720, 821, 923, 1028,
        1136, 1246, 1358, 1474, 1592, 1713, 1837, 1964, 2094, 2228, 2364, 2504,
        2647, 2793, 2943, 3097, 3254, 3415, 3580, 3749, 3923, 4100, 4281, 4467,
        4658, 4853, 5052, 5257, 5466, 5681, 5900, 6125, 6355, 6591, 6833, 7080,
        7334, 7593, 7859, 8131, 8410, 8695, 8987, 9286, 9593, 9907, 10228, 10557,
        10894, 11240, 11593, 11955, 12326, 12706, 13095, 13493, 13901, 14318, 14746, 15184,
        15633, 16092, 16563, 17045, 17538, 18043, 18561, 19091, 19634, 20189, 20759, 21341,
        21938, 22550, 23176, 23817, 24474, 25146, 25835, 26540, 27262, 28002, 28759, 29535,
        30329, 31143, 31976, 32829, 33703, 34598, 35514, 36453, 37414, 38398, 39406, 40438,
        41495, 42578, 43686, 44822, 45984, 47175, 48395, 49644, 50922, 52232, 53573, 54947,
        56354, 57794, 59270, 60780, 62328, 63912, 65535,
    },
    {
        0, 1964, 3801, 5526, 7153, 8692, 10151, 11540, 12864, 14130, 15341, 16502,
        17619, 18693, 19728, 20727, 21692, 22625, 23529, 24404, 25254, 26079, 26881, 27660,
        28420, 29159, 29880, 30582, 31268, 31937, 32592, 33232, 33857, 34469, 35069, 35655,
        36230, 36794, 37347, 37889, 38421, 38943, 39456, 39960, 40455, 40941, 41420, 41890,
        42353, 42808, 43257, 43698, 44132, 44560, 44982, 45397, 45807, 46211, 46608, 47001,
        47389, 47771, 48148, 48520, 48886, 49249, 49608, 49961, 50310, 50655, 50996, 51333,
        51666, 51995, 52320, 52642, 52960, 53274, 53585, 53893, 54197, 54499, 54797, 55092,
        55384, 55672, 55958, 56242, 56522, 56800, 57075, 57347, 57617, 57884, 58149, 58411,
        58671, 58929, 59184, 59437, 59688, 59936, 60183, 60427, 60669, 60909, 61148, 61384,
        61618, 61850, 62081, 62309, 62536, 62761, 62985, 63206, 63426, 63644, 63860, 64075,
        64288, 64500, 64710, 64918, 65126, 65331, 65535,
    },
};

void buildVelocityLut(const Sensitivity &s, uint8_t lut[128]) {
    const unsigned span = s.velMax - s.velMin;
    lut[0] = 0;
    for (unsigned i = 0; i <= 126; ++i) {
        unsigned num = i, den = 126;
        switch (s.curve) {
            case CURVE_FIXED: lut[i + 1] = s.fixedVelocity; continue;
            case CURVE_SOFT: case CURVE_EXP: case CURVE_LOG: {
                const int curve = s.curve == CURVE_SOFT ? 0 : s.curve == CURVE_EXP ? 1 : 2;
                num = CURVE_SAMPLES[curve][i]; den = 65535;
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
