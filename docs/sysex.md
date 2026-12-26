# JAMboPAD SysEx protocol (format version 3)

Every message: `F0 7D 4A 50 <cmd> <data…> F7` (0x7D — non-commercial ID, `4A 50` — "JP"). All data bytes are 7-bit.
A reply is the command `| 0x40`, its first data byte is the status: 0 OK, 1 bad arguments, 2 storage error.
Implementations: firmware/JamboPad/jp_engine.cpp, web/src/protocol.ts.

## Commands (host → device)

| cmd | name | data | reply data |
|---|---|---|---|
| 01 | HELLO | — | status, fw major, minor, patch, format version, side, active profile, profile count, MIDI OUT thru, controls to MIDI OUT, layer, Bluetooth on, optional side confirmed (factory 0.8.4+) |
| 02 | GET_PROFILE | p | status, p, profile (packed, 1782 bytes) |
| 03 | SET_PROFILE | p, profile (packed) | status, p — applied at once if p is active; kept in RAM until SAVE |
| 04 | SAVE | — | status — writes the device settings and changed profiles to flash |
| 05 | SELECT | p | status, p — saved at once |
| 06 | SET_SIDE | 0 RIGHT, 1 LEFT | status, side — saved at once; profiles stay (FACTORY_RESET rebuilds them for the side) |
| 07 | MONITOR | 0/1 | status — events 60 and 61 while on |
| 08 | SET_RGB | legacy: pad, r, g, b (0..127); Factory 005: target, 0, 0, 0, palette | none — legacy: direct RGB, pad 127 clears overrides. Factory 005: direct LED test and trace (see diagnostics below) |
| 09 | BOOTLOADER | — | status, then the device restarts into DFU (USB 1209:0002) |
| 0A | FACTORY_RESET | — | status — 4 default profiles for the side, profile 1 active |
| 0B | IDENTIFY | 0/1 | status — while on, controls send event 62 instead of MIDI |
| 0C | SET_SCALE | root 0–11, mask bits 0–6, mask bits 7–11, octave 0–7 (127 keep) | none — from the app; used by KEYS layers when the profile follows the app |
| 0D | SET_MIDI_OUT | thru (0 DIRECT, 1 CLOCK + DIRECT, 2 ALL, 3 NOTES, 4 CLOCK ONLY), controls 0/1 | status — saved at once in device settings, independent of the active profile |
| 0E | SET_LAYER | bank 0–9 | status — the pads show this layer (not OFF layers) |
| 0F | SET_BLUETOOTH | 0/1 | status (sent before switching: off drops a Bluetooth connection) — saved |
| 11 | DIN_OUT | MIDI bytes, packed (see Packing) | none — firmware 0.7.0 and later; see MIDI OUT |
| 14 | SOLO | enabled 0/1, solo bits 0–6, 7–13, 14–15 | none — Factory 0.9.6+. Same transport as PROJECT. While enabled, MUTE pads display the solo mask in dim yellow. The pad continues to send its MUTE messages and JAMbo applies SOLO. |
| 15 | BT_SHORTCUT | 0 disable, 1 enable local right-side shortcut, 2 enable with left BT held, 3 consume the current left BT hold | none — Factory 0.9.7, MIDI transports only |
| 16 | EQ_PADS | 127 restores the pad bank. Eight color bytes (0 dim, 1 white, 2 yellow) assign the right block's top eight pads to EQ, in row order from the top left. Factory 0.9.15 also accepts a ninth byte (0) to blank the bottom eight pads and ignore new presses on them. | none — Factory 0.9.14+, MIDI transports only |

## Events (device → host)

| cmd | name | data |
|---|---|---|
| 60 | PRESSURE | 16 × (low 7 bits, high 3 bits) raw pressure 0..1023, physical pad order, every 33 ms |
| 61 | HIT | pad, peak low 7, peak high 3, linear velocity, output velocity |
| 62 | IDENTIFY | kind (0 pad, 1 button, 2 knob), physical index, value (velocity / 127 down, 0 up / 64 + delta) |
| 63 | PROFILE | p — selected on the device (PAD BANK + KNOB BANK held, then a pad of the top row) |
| 64 | LAYER | layer — changed on the device (a button with ACTION → LAYER) |
| 66 | BLUETOOTH | 0/1 — switched on the device (ACTION BLUETOOTH) or by SET_BLUETOOTH |
| 67 | SCALE | scale index 0–10, mask bits 0–6, mask bits 7–11 — picked on the device (a button with ACTION → SCALE held, then a pad) |
| 65 | ROOT | key note 0–11 — picked on the device (a button with ACTION → KEY NOTE held, then a pad) |
| 6B | MUTE_MODE | 0 inactive, 1 MUTE pads active. Sent when SOLO changes and when the pad enters or leaves MUTE during SOLO. |
| 6C | BT_SHORTCUT | 0/1 left BT up/down, 2 right PAD BANK shortcut, 3 former right EQ shortcut (removed in Factory 0.9.15 because the same button is Undo), 4 left BT + KNOB BANK (ARP, Factory 0.9.14+), 8–15 EQ bands 1–8 (Factory 0.9.14+), 32–63 or 65–96 right encoder 16 delta (value − 64). |
| 6D | KEY_NOTE | Factory 0.9.8. MIDI channel 0–15 and note 0–127. Sent immediately before the matching KEYS Note On or Note Off on USB/BLE-MIDI. A JAMbo host routes that note edge to the keyboard input ahead of programmable MIDI mappings. |

## Packing

8-bit data is sent as groups of up to 7 bytes: first a byte with the high bits (bit k = byte k's bit 7), then the 7 bytes' low 7 bits. 1559 bytes → 1782.

## Profile (1559 bytes)

| offset | size | field |
|---|---|---|
| 0 | 1 | format version (3) |
| 1 | 12 | name, ASCII, 0-padded |
| 13 | 2 | on threshold (LE, raw 0..1023, 150) |
| 15 | 2 | off threshold (80) |
| 17 | 2 | full scale — raw peak for velocity 127 (960) |
| 19 | 1 | attack window, ms (9) |
| 20 | 1 | curve: 0 LINEAR, 1 SOFT, 2 HARD, 3 EXP, 4 LOG, 5 S-CURVE, 6 FIXED, 7 CUSTOM |
| 21 | 1 | velocity min (1) |
| 22 | 1 | velocity max (127) |
| 23 | 1 | fixed velocity (100) |
| 24 | 5 | custom curve: output at input 0, 25, 50, 75, 100 % |
| 29 | 1 | aftertouch: 0 OFF, 1 CHANNEL, 2 POLY |
| 30 | 2 | aftertouch threshold (raw, 300) |
| 32 | 1 | aftertouch interval, ms (10) |
| 33 | 16 | pad gain, % 50..200 (100), physical pad order |
| 49 | 10 × 8 | pad banks ("layers"): type (0 OFF, 1 CUSTOM, 2 KEYS), channel, layout (0 CHROMATIC, 1 IN KEY), row step, root colour, scale colour, out-of-scale colour, pressed colour |
| 129 | 178 × 8 | controls: bank L's pads at L·16 + pad (physical), buttons 160–169, knobs 170–177 |
| 1553 | 1 | LED mode: 0 LOCAL, 1 HOST, 2 BOTH |
| 1554 | 1 | start bank |
| 1555 | 4 | KEYS: root 0–11, scale (index, list below), octave 0–7, follow the app 0/1 |

Control (8 bytes): type (0 OFF, 1 NOTE, 2 CC, 3 PC, 4 ACTION — buttons only; knobs — OFF or CC), channel 0–15, number, mode, a, b, c, d.
- pad: mode 0 MOMENTARY / 1 TOGGLE; a idle colour, b pressed colour, c host colour (palette 0–15).
- button: mode 0 MOMENTARY / 1 TOGGLE; ACTION: number 0 PAD BANK (a = bank 0–9), 1 OCTAVE UP, 2 OCTAVE DOWN (KEYS), 4 BLUETOOTH (on / off; lit while on), 5 PROFILE (a = profile 0–3, all the settings), 6 SCALE (held: the 11 lowest pads, from the bottom-left as the unit sits, are the scales in the list order below; a tap picks one, event 67), 3 KEY NOTE (held: the three lower rows of pads are C … B as the unit sits, from the bottom-left; a tap picks the key note, event 65).
- knob: mode 0 ABSOLUTE, 1 RELATIVE OFFSET 64, 2 RELATIVE 2'S COMPLEMENT, 3 RELATIVE SIGNED BIT; a min, b max (a > b — inverted), c speed (steps per detent, 1–16).

Palette: 0 off, 1 white, 2 red, 3 orange-red, 4 orange, 5 yellow, 6 lime, 7 green, 8 mint, 9 cyan, 10 sky, 11 blue, 12 indigo, 13 violet, 14 magenta, 15 pink. A host note/CC with value v lights the pad in its host colour at brightness v/127.

## KEYS

Scales (JAMbo's Scales.swift): 0 Major, 1 Minor, 2 Dorian, 3 Phrygian, 4 Lydian, 5 Mixolydian, 6 Locrian, 7 Harmonic minor, 8 Pentatonic major, 9 Pentatonic minor, 10 Chromatic; as a 12-bit mask (bit k = k semitones above the root).
Rows are counted from the bottom of the unit as it sits (vr = 0..3), columns from the left. C3 is MIDI note 48.
- CHROMATIC: note = 12 · (octave + 1) + vr · row step + column; in the scale if its interval from the root is in the mask; the root is lit in the root colour, other scale notes in the scale colour, the rest in the out-of-scale colour (default off; they still play).
- IN KEY: degree k = vr · row step + column; note = 12 · (octave + 1) + root + 12 · ⌊k / n⌋ + steps[k mod n] (n notes in the scale).

## Velocity

Linear velocity x = (peak · gain/100 − on) · 127 / (full − on), clamped 1..127. Output = min + f(u) · (max − min), u = (x − 1)/126, rounded:
LINEAR u, SOFT √u, HARD u², EXP (e^{3u} − 1)/(e^3 − 1), LOG ln(1 + 9u)/ln 10, S-CURVE 3u² − 2u³, CUSTOM — linear between the 5 points (÷127), FIXED — the fixed velocity.
Aftertouch: (raw · gain/100 − threshold) · 127 / (full − threshold), 0..127.

## Device settings (store key 30, 6 bytes)

format version, side, active profile, MIDI OUT thru, controls to MIDI OUT, Bluetooth flags. Bit 0 is Bluetooth on (1 by default), bit 1 records an explicit side selection (factory 0.8.4+). Profiles — store keys 31–34.

## Geometry

Physical numbering (open-smc-pad, matches the photo of the unit): knobs on the left (1–8 = 0–7, row by row from the bottom), pads 0 = bottom-left, rows upwards, buttons in a column on the right edge, top to bottom: BT, PAD BANK, KNOB BANK, ◀, ▶, PLAY, PAUSE, REC, SHIFT, NOTE REPEAT. LEFT = the unit turned by 180°. Check on the device with IDENTIFY.

## MIDI OUT (3.5 mm)

Factory 005 uses UART1 TX on PC5 at 31 250 baud (8N1), with a single board transmit path. TRS A/B is the physical tip/ring wiring and cannot be changed here.

| Mode | Bytes sent to the jack |
| --- | --- |
| 0 DIRECT (legacy OFF) | Explicit DIN_OUT packets and optional pad messages, no thru |
| 1 CLOCK + DIRECT (legacy CLOCK) | DIN_OUT, optional pad messages, and F8, FA, FB, FC from USB or BLE-MIDI |
| 2 ALL | Previous unfiltered thru behaviour, including DIN_OUT and optional pad messages |
| 3 NOTES (0.9.5+) | Explicit DIN_OUT packets of whole Note On/Off messages and optional pad notes |
| 4 CLOCK ONLY (0.9.5+) | F8, FA, FB, FC from USB or BLE-MIDI only |

DIN_OUT is `F0 7D 4A 50 11 <packed MIDI bytes> F7` (see Packing). It sends whole messages with no reply. In NOTES mode each packet must contain exactly one complete three-byte Note On/Off message with its status byte. Malformed packets are ignored. Ordinary Note/CC feedback on the MIDI port is separate from the explicit DIN_OUT route. In JAMbo, choose the pad’s MIDI OUT as the track output to use that route.


## Bluetooth

Each side exposes a BLE-MIDI port and a Web Bluetooth settings service. Factory 005 streams SysEx over BLE-MIDI, including `DIN_OUT` and controller state. The legacy Arduino/open-smc-pad BLE-MIDI library does not carry SysEx. The configurator uses the separate settings service:

- service 4a50c0f1-0b1e-4d1a-9a7d-7d4a50000001, characteristic 4a50c0f1-0b1e-4d1a-9a7d-7d4a50000002 (write, write without response, notify);
- the same SysEx as over USB, as plain bytes in pieces of up to 20 bytes both ways (fits any ATT MTU).

Factory 005 supports Bluetooth OTA through the factory loader and the test configurator. The legacy USB bootloader uses DFU.

## Состояние JAMbo для специальных режимов, 0.8.6

Для USB MIDI и BLE MIDI используется заголовок `F0 7D 4A 50` и окончание
`F7`. Все поля внутри сообщения семибитные.

| Команда | Направление | Данные |
| --- | --- | --- |
| `13` | JAMbo → JAMboPAD | `tracks selection mute0 mute1 mute2 playhead length step0 step1 step2` |
| `68` | JAMboPAD → JAMbo | Абсолютная октава 0–7 |
| `69` | JAMboPAD → JAMbo | Новая длина секвенции, 1–16 |

`13` передаёт один согласованный снимок видимой страницы секвенсора и
дорожек текущего проекта. `tracks` — количество доступных дорожек в порядке
отображения, до 16. `selection` — индекс выбранной дорожки с нуля, либо 127.
`length` — число шагов на текущей странице в пределах длины секвенции, 0–16.
`playhead` — индекс шага на текущей странице с нуля, либо 127 при остановке
или воспроизведении другой страницы. Маски Mute и включённых шагов
передаются частями по 7, 7 и 2 бита, младшая часть первой. Нулевой бит
соответствует первому пэду. Снимок применяется целиком, без ответа.

Формат профиля 3 и его длина сохранены. Цвета пэдов 0–15 сохраняют прежнюю
яркость для соответствующего состояния, 17–31 задают тусклый цвет, 33–47 —
яркий. Индексы с нулевым младшим полубайтом полностью выключают цвет.
У действия Bank байт `d = 1` отмечает сохранённый выбор Momentary/Toggle.
Старые назначения Bank с `d = 0` читаются как Toggle, поскольку 0.8.5
переключала банк с фиксацией. Каналы и CC из сохранённых профилей не меняются.


### 0.8.7

Без снимка `13` специальные режимы отправляют MIDI-назначения всех 16
пэдов. Mute и Tracks оставляют пэды тёмными до получения данных. После
снимка пэды отсутствующих дорожек полностью выключены и не отправляют MIDI.

У обычных кнопок байт `d` использует бит 1 для включения светодиода в покое,
бит 2 для отключения при нажатии и бит 3 для отключения при обратной связи.
Нулевой байт сохраняет поведение прежних профилей. Светодиоды кнопок
одноцветные. Действия подсвечиваются автоматически.

### 0.8.8

Sequencer, Mute и Tracks отправляют стандартный CC со значением 127
при нажатии и 0 для завершения команды. Номера идут от нижнего левого
пэда вверх в ориентации контроллера. По умолчанию это CC 36–51 на
каналах 11–13 для LEFT и 14–16 для RIGHT соответственно.

Размер и версия профиля сохранены. Для этих трёх режимов в трёх первых
записях банков переиспользуются бывшие байты цветов клавиатуры:
`pressedColor = 0x80` отмечает индивидуальные `scaleColor` (канал 0–15)
и `outColor` (первый CC 0–112). Без маркера используются заводские
назначения соответствующей стороны. Обычные сообщения профиля сохраняются.

Без снимка `13` значение CC от 64 зажигает подтверждённый активный шаг,
Mute или выбранную дорожку. Ноль гасит пэд. Снимок `13` имеет приоритет
и дополнительно отображает неактивные существующие элементы, границы
последовательности и Playhead.

### 0.8.9

JAMbo передаёт снимок `13` при изменении видимого состояния и при
переподключении MIDI. Номера дорожек и биты масок следуют экранному порядку.
Команды изменения октавы `68` и длины `69` применяются в JAMbo к выбранной
дорожке и видимой странице соответственно.

В Sequencer настроенный CC передаёт 127 при нажатии и 0 при отпускании.
Значение 1 завершает удержание без переключения шага, когда первый пэд
использован для жеста длины или контроллер выходит из режима. Mute и Tracks
сохраняют пару 127/0. Короткое нажатие шага применяется при отпускании,
поворот ручки во время удержания меняет Parameter Lock через существующий
маппинг энкодера.

### 0.9.0

Позиции специальных режимов на LEFT и RIGHT нумеруются сверху вниз,
слева направо, после поворота. Значения начальных CC и каналы в профиле
сохраняются. В режимах Sequencer, Mute и Tracks состояние подсветки
берётся из снимка JAMbo; обычная MIDI-обратная связь действует в банках.

JAMbo может добавлять к `13` один байт контекста (0–126) для текущей
дорожки, редактируемого паттерна и страницы. Контроллер запоминает его
при удержании пэда 1 и передаёт вторым байтом `69`. При несовпадении
контекста команда не применяется. Прежние форматы пакетов поддерживаются.

Для диагностики Factory 005 конфигуратор отправляет
`08 <target> 00 00 00 <palette>`. Цель 0–15 — логический индекс, 16 —
все пэды, 127 — восстановление обычной подсветки. Тест действует
12 секунд. Цель 126 включает или выключает трассировку на 60 секунд.
Событие `6A` передаёт входной фронт, физический и логический индексы,
режим, MIDI и запрошенный RGB с индексом в цепочке SPI; в диагностике
также передаётся содержимое полученных снимков `13`.

### 0.9.1

Байт `mode` кнопки, назначенной на режим пэдов, принимает значения
0 (Momentary), 1 (Toggle) и 2 (Switch). Switch выбирает режим кнопки
и отменяет предыдущие зафиксированные режимы. Повторное нажатие
активной кнопки Switch сохраняет выбор. Формат и размер профиля прежние.
При загрузке профиля коды тусклых цветов пэдов 17–31 преобразуются в
соответствующие насыщенные 33–47. Диагностическая команда `08` сохраняет
тусклые тестовые образцы.

Два контроллера могут использовать одинаковые канал и диапазон CC для
Sequencer. Конфигуратор предупреждает о пересечении с другим контроллером.

### 0.9.2

Если первый шаг активен и удерживается, первый тап по другому доступному
пэду передаётся обычной парой CC (127/0), чтобы JAMbo мог скопировать шаг.
Повторный тап за 400 мс отменяет удержание первого шага (CC 1) и посылает
прежнюю команду длины `69`. JAMbo отменяет копию этой ячейки перед сменой
длины. Тап вне длины по-прежнему используется только для жеста длины.

### 0.9.4

После байта контекста страницы снимок `13` может содержать три байта
вспышек дорожек (`flash0 flash1 flash2`, по 7, 7 и 2 бита в экранном
порядке). Бит установлен на время вспышки дорожки в JAMbo. Пэд режима
Tracks временно становится ярче, сохраняя белый или жёлтый оттенок.
Форматы с 10 и 11 байтами остаются допустимыми и сбрасывают маску вспышек.
JAMbo посылает расширенный снимок только контроллерам с версией 0.9.4+.

### Factory 005 0.9.9

Формат профиля 3 и длина 1559 байт сохраняются. В записи боковой кнопки бит 4
поля `d` разрешает переключение режима сочетанием с Bluetooth. У действия
Pad Bank бит 0 по-прежнему отличает явно сохранённый режим банка от старого
профиля. Поле `b` физической Pad Bank (индекс 1) хранит режим выбора гаммы
на левом блоке независимо от обычного назначения кнопки. Ноль означает
Momentary, 1 — Toggle, 2 — Switch. В прежних профилях оба новых поля нулевые.
Номера действий MIX и MASTER — 11 и 12.

| Событие | Данные |
| --- | --- |
| `6C` | Значение 3 переключает окно EQ. Существующие значения Bluetooth, PATTERNS и темпа сохраняются. |
| `6E` | Индекс профиля, физическая кнопка (0–9), новый режим (0–2). Событие отправляется после сохранения в USB MIDI и сервис настроек Bluetooth. |
| `6F` | Страница (0 MIX, 1 MASTER), режим (0 Momentary, 1 Toggle, 2 Switch), состояние (0/1), индекс физической кнопки. Для Switch передаётся только состояние 1. USB MIDI и BLE-MIDI. |

Номера событий ROOT и SCALE и их полезная нагрузка сохраняются. При выборе
тоники или гаммы номер 0 соответствует левому нижнему пэду. Далее номера
растут вправо и переходят на следующий ряд вверх.

### Активная страница JAMbo (Factory 005 0.9.11)

В снимке `13` с 14 байтами бит 6 последнего байта отмечает состояние
страницы. Биты 2–5 задают страницу: 0 — дорожка, 11 — MIX, 12 — MASTER.
Биты 0–1 по-прежнему относятся к маске вспышек дорожек. JAMbo отправляет
поле только пэдам с версией 0.9.11 и новее. При наличии поля подсветка
действий MIX и MASTER в режиме Switch следует странице JAMbo, включая
выбор дорожки с экрана или через MIDI. При подключении прежней версии JAMbo
прошивка подсвечивает последнее локально выбранное действие Switch.

### Factory 005 0.9.12

При HELLO через BLE MIDI контроллер возвращает первые десять полей ответа:
до `controlsOut` включительно. Этот ответ помещается в один пакет BLE MIDI.
На USB и Bluetooth-сервисе настроек сохраняется полный ответ.

Команда `SET_RGB` принимает цели 17–23 для диагоналей сетки в порядке
возрастания суммы номера ряда и колонки. Цель 127 возвращает обычную
подсветку. Программатор показывает эту анимацию после подтверждения
запрошенной версии прошивки на перезагрузившемся контроллере.
