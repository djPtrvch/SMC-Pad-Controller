// Russian / English. The interface is written in English; after each render translateTree() swaps
// the texts it knows (whole phrases first, then the patterns of composed texts). The drawing of the
// units (SVG) keeps the names printed on the device and the MIDI labels.

export type Lang = 'en' | 'ru';

const KEY = 'jambopad.lang';
export let lang: Lang = (() => {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'en' || v === 'ru') return v;
  } catch { /* no storage */ }
  return typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('ru') ? 'ru' : 'en';
})();

export function setLang(l: Lang) {
  lang = l;
  try { localStorage.setItem(KEY, l); } catch { /* no storage */ }
  document.documentElement.lang = l;
}

const RU: Record<string, string> = {
  ADVANCED: 'ДОПОЛНИТЕЛЬНО', Dim: 'Тусклый', Bright: 'Яркий',
  KEYBOARD: 'КЛАВИАТУРА', SEQUENCER: 'СЕКВЕНСОР', MUTE: 'МЬЮТ', TRACKS: 'ДОРОЖКИ',
  'Button LED': 'Светодиод кнопки',
  'No color': 'Без цвета',
  'Choose an action': 'Выберите действие',
  'Waiting for the Bluetooth loader': 'Ожидание Bluetooth-загрузчика',
  'Hold Bluetooth for one second to turn it on or off, or for three seconds to switch devices.':
    'Удерживайте Bluetooth одну секунду для включения или выключения и три секунды для смены устройства.',
  'CONNECT USB': 'ПОДКЛЮЧИТЬ ПО USB',
  'CONNECT BLUETOOTH': 'ПОДКЛЮЧИТЬ ПО BLUETOOTH',
  'Not connected': 'Не подключён',
  'Firmware version': 'Версия прошивки',
  'Engineering': 'Инженерный раздел',
  'Pad diagnostics': 'Диагностика пэдов',
  'Test LEDs': 'Проверить светодиоды',
  'Trace controls': 'Трассировка нажатий',
  'Restore lights and stop trace': 'Восстановить подсветку и завершить трассировку',
  'LED test lasts 12 seconds. Control trace lasts 60 seconds.': 'Тест светодиодов длится 12 секунд. Трассировка длится 60 секунд.',
  'All 16 pads': 'Все 16 пэдов',
  'Dim red': 'Тусклый красный',
  'Bright red': 'Яркий красный',
  'Dim green': 'Тусклый зелёный',
  'Bright green': 'Яркий зелёный',
  'Dim blue': 'Тусклый синий',
  'Bright blue': 'Яркий синий',
  'Dim white': 'Тусклый белый',
  'Bright white': 'Яркий белый',
  'Bright yellow': 'Яркий жёлтый',
  'MIDI ports': 'MIDI-порты',
  'Connect the controller over Bluetooth to manage its firmware.': 'Подключите контроллер по Bluetooth, чтобы установить, обновить или восстановить прошивку.',
  'Controller for firmware operations': 'Контроллер для прошивки',
  'The pad did not answer over USB. Connect it over Bluetooth to check its firmware.': 'Контроллер не ответил по USB. Подключите его по Bluetooth, чтобы проверить прошивку.',
  'No JAMboPAD found over USB. Connect the controller over Bluetooth to check its firmware.': 'По USB не найден JAMboPAD. Подключите контроллер по Bluetooth, чтобы проверить прошивку.',
  'Checking controller and firmware compatibility': 'Проверка контроллера и совместимости прошивки',
  'Preparing controller for update': 'Подготовка контроллера к обновлению',
  'Hold the physical Bluetooth button to switch Bluetooth on or off.': 'Удерживайте физическую кнопку Bluetooth, чтобы включить или выключить Bluetooth.',
  'JAMboPAD did not answer over Bluetooth. For factory firmware 0.8.0, use FIND PADS over USB-C or update to 0.8.1.': 'JAMboPAD не ответил по Bluetooth. Для заводского загрузчика с JAMboPAD 0.8.0 используйте «НАЙТИ ПЭДЫ» через USB-C или обновитесь до 0.8.1.',
  'CONNECT JAMboPAD 0.8.0 WITH USB VERSION CHECK': 'ПОДКЛЮЧИТЬ JAMboPAD 0.8.0 С ПРОВЕРКОЙ ЧЕРЕЗ USB',
  'CONTINUE INSTALLATION': 'ПРОДОЛЖИТЬ УСТАНОВКУ',
  'Select Bluetooth device': 'Выбрать Bluetooth-устройство',
  'FIRST CC': 'НАЧАЛЬНЫЙ CC',
  'This CC range also matches assignments on the other controller.': 'Этот диапазон CC также используется на другом контроллере.',
  'This CC range overlaps another assignment.': 'Этот диапазон CC пересекается с другим назначением.',
  'Expected Bluetooth loader name: SMC Pad': 'Ожидаемое имя Bluetooth-загрузчика — SMC Pad',
  'Choose the controller side': 'Выберите сторону контроллера',
  'CHANGE SIDE': 'ИЗМЕНИТЬ СТОРОНУ',
  'Choose the factory loader to continue': 'Выберите заводской загрузчик для продолжения',
  'CHECK FACTORY LOADER (READ ONLY)': 'ПРОВЕРИТЬ ЗАВОДСКОЙ ЗАГРУЗЧИК БЕЗ ЗАПИСИ',
  'RESTORE FACTORY FIRMWARE': 'ВОССТАНОВИТЬ ЗАВОДСКУЮ ПРОШИВКУ',
  'Factory loader verified. Select the original 005 file to restore.': 'Заводской загрузчик подтверждён. Для восстановления выберите оригинальный файл 005.',
  'The controller did not confirm factory recovery mode': 'Контроллер не подтвердил заводской режим восстановления',
  'Checking factory loader before recovery': 'Проверка заводского загрузчика перед восстановлением',
  'Restore SMC-PAD_005? This reinstalls the factory presets.': 'Восстановить SMC-PAD_005? При этом будут записаны заводские пресеты.',
  'CHECK BLUETOOTH OTA (READ ONLY)': 'ПРОВЕРИТЬ BLUETOOTH OTA БЕЗ ЗАПИСИ',
  'COPY BLUETOOTH OTA LOG': 'КОПИРОВАТЬ ЖУРНАЛ BLUETOOTH OTA',
  'Bluetooth OTA log': 'Журнал Bluetooth OTA',
  'Bluetooth OTA diagnostic complete': 'Проверка Bluetooth OTA завершена',
  'Bluetooth Identify could not be restored. Tap IDENTIFY to enable it again.': 'Режим «Опознать» после переподключения не подтвердился. Нажмите «Опознать», чтобы включить его снова.',
  'Bluetooth OTA log copied': 'Журнал Bluetooth OTA скопирован',
  'Copy unavailable. Select the Bluetooth OTA log manually.': 'Не удалось скопировать журнал. Выделите текст журнала вручную.',
  'FACTORY 005 FIRMWARE': 'ПРОШИВКА ДЛЯ ЗАВОДСКОГО ЗАГРУЗЧИКА 005',
  'Turn on Bluetooth on one charged SMC-PAD and unplug USB. Select your official SMC-PAD_005.fwsc recovery file.': 'Включите Bluetooth на одном заряженном SMC-PAD и отсоедините USB. Выберите официальный файл восстановления SMC-PAD_005.fwsc.',
  'JAMboPAD (safe mode)': 'JAMboPAD (режим восстановления)',
  'Factory recovery file': 'Файл восстановления',
  'Factory recovery image verified': 'Заводской образ восстановления проверен',
  'Recovery file verified for this session. The browser could not save it.': 'Файл восстановления проверен. Браузер не смог сохранить его после закрытия страницы.',
  'Turn on Bluetooth on one charged SMC-PAD and unplug USB.': 'Включите Bluetooth на одном заряженном SMC-PAD и отсоедините USB.',
  'Select the original SMC-PAD_005.fwsc file': 'Выберите оригинальный файл SMC-PAD_005.fwsc',
  'Factory recovery mode': 'Режим заводского восстановления',
  'FIND FACTORY 005 LOADER OVER BLUETOOTH': 'НАЙТИ ЗАВОДСКОЙ ЗАГРУЗЧИК 005 ПО BLUETOOTH',
  'Factory loader verified over Bluetooth': 'Заводской загрузчик подтверждён по Bluetooth',
  'STOP WAITING FOR FACTORY LOADER': 'ЗАВЕРШИТЬ ОЖИДАНИЕ ЗАГРУЗЧИКА',
  'Stopped waiting for the factory loader': 'Ожидание заводского загрузчика завершено',
  'Select the Bluetooth device to try again.': 'Чтобы повторить, снова выберите Bluetooth-устройство.',
  'open-smc-pad USB bootloader': 'USB-загрузчик open-smc-pad',
  'Detecting controller firmware': 'Определение прошивки контроллера',
  'Preparing and verifying the JAMboPAD image': 'Подготовка и проверка образа JAMboPAD',
  'Advanced': 'Дополнительно',
  'CONNECT CONTROLLER': 'ПОДКЛЮЧИТЬ КОНТРОЛЛЕР',
  'Install JAMboPAD': 'Установить JAMboPAD',
  'Update JAMboPAD': 'Обновить JAMboPAD',
  'Firmware version on this page': 'Версия прошивки на этой странице',
  'Restore Stock': 'Восстановить заводскую прошивку',
  'Unsupported firmware for factory OTA': 'Эта версия прошивки не поддерживает обновление через заводской загрузчик 005',
  'This build has no JAMboPAD factory OTA image': 'В этой сборке конфигуратора отсутствует образ JAMboPAD для загрузчика 005',
  'Invalid JAMboPAD build manifest': 'Некорректный манифест сборки JAMboPAD',
  'JAMboPAD image checksum mismatch': 'Контрольная сумма образа JAMboPAD не совпала',
  'Controller firmware changed. Connect it again.': 'Прошивка контроллера изменилась. Подключите его снова.',
  'Transferring firmware': 'Передача прошивки',
  'Reconnecting to factory loader': 'Переподключение к заводскому загрузчику',
  'Verifying firmware after restart': 'Проверка версии после перезапуска',
  'Controller confirmed the installed firmware': 'Контроллер подтвердил установленную версию',
  'Firmware version after restart could not be verified': 'Версию прошивки после перезапуска не удалось подтвердить',

  // tabs, header
  DEVICE: 'УСТРОЙСТВО', LAYOUT: 'РАСКЛАДКА', VELOCITY: 'ЧУВСТВИТЕЛЬНОСТЬ', PROFILES: 'ПРОФИЛИ',
  SAVE: 'СОХРАНИТЬ', SAVED: 'СОХРАНЕНО', 'not connected': 'не подключено', offline: 'не подключён',
  // device page
  CONNECT: 'ПОДКЛЮЧЕНИЕ', 'FIND PADS': 'НАЙТИ ПЭДЫ', BLUETOOTH: 'BLUETOOTH', 'VIRTUAL PADS': 'ВИРТУАЛЬНЫЕ ПЭДЫ',
  'FIND PADS: USB cable (both pads at once: a USB-C hub with power). BLUETOOTH: settings without a cable.':
    'НАЙТИ ПЭДЫ — по кабелю USB (оба пэда сразу — через USB-C хаб с питанием). BLUETOOTH — настройка без кабеля.',
  'No other MIDI devices. Plug a pad in and tap FIND PADS again.': 'Других MIDI-устройств нет. Подключите пэд и снова нажмите НАЙТИ ПЭДЫ.',
  'LEFT UNIT': 'ЛЕВЫЙ БЛОК', 'RIGHT UNIT': 'ПРАВЫЙ БЛОК',
  'Not connected. Its profiles can still be edited and exported (PROFILES).': 'Не подключён. Его профили можно править и экспортировать (ПРОФИЛИ).',
  SIDE: 'СТОРОНА', LEFT: 'ЛЕВЫЙ', RIGHT: 'ПРАВЫЙ', BOTH: 'ОБА', SHOW: 'ПОКАЗАТЬ',
  'LEFT: turned by 180°, to the left of the other unit': 'ЛЕВЫЙ — повёрнут на 180°, стоит слева от второго блока',
  'Bluetooth MIDI and settings without a cable; off saves the battery': 'Bluetooth MIDI и настройка без кабеля; выключенный бережёт батарею',
  'MIDI OUT (3.5 mm)': 'MIDI OUT (3,5 мм)', 'FROM THE APP': 'ИЗ ПРИЛОЖЕНИЯ', CLOCK: 'КЛОК', ALL: 'ВСЁ', OFF: 'ВЫКЛ',
  NOTES: 'НОТЫ', 'CLOCK ONLY': 'ТОЛЬКО КЛОК', 'DIRECT': 'НАПРЯМУЮ', 'CLOCK + DIRECT': 'КЛОК + НАПРЯМУЮ',
  'Connect a pad to set its MIDI OUT mode.': 'Подключите пэд, чтобы настроить его MIDI OUT.',
  'Notes from tracks routed to the pad’s MIDI OUT.': 'Ноты дорожек, для которых выбран MIDI OUT этого пэда.',
  'MIDI clock and transport commands.': 'MIDI-клок и команды запуска, продолжения и остановки.',
  'Messages addressed to the pad’s MIDI OUT in JAMbo.': 'Сообщения, направленные на MIDI OUT этого пэда в JAMbo.',
  'MIDI clock, transport and messages addressed to the pad’s MIDI OUT.':
    'Клок, транспорт и сообщения, направленные на MIDI OUT этого пэда.',
  'Incoming MIDI, including LED feedback.': 'Входящие MIDI-сообщения, включая обратную связь подсветки.',
  'the pad’s own notes also go to MIDI OUT': 'собственные ноты пэда тоже идут в MIDI OUT',
  'PAD MESSAGES': 'СООБЩЕНИЯ ПЭДА', 'the pads, buttons and knobs also go to MIDI OUT': 'пэды, кнопки и ручки тоже идут в MIDI OUT',
  'TRS type A or B is the wiring inside the pad, not a setting: use the matching adapter (or a switchable one).':
    'Тип TRS A или B — это проводка внутри пэда, а не настройка: нужен переходник того же типа (или переключаемый).',
  DISCONNECT: 'ОТКЛЮЧИТЬ', 'UPDATE FIRMWARE': 'ОБНОВИТЬ ПРОШИВКУ', FIRMWARE: 'ПРОШИВКА',
  'RECONNECT BLUETOOTH': 'ПОДКЛЮЧИТЬ BLUETOOTH СНОВА',
  'Choose a controller': 'Выберите контроллер',
  'Controller disconnected': 'Контроллер отключился',
  'Controller reported an invalid side': 'Контроллер передал неизвестную сторону',
  'The right side already has a controller': 'К правой стороне уже подключён контроллер',
  'The left side already has a controller': 'К левой стороне уже подключён контроллер',
  'The pad restarts into its bootloader (the SHIFT light blinks). Tap CONNECT BOOTLOADER and pick “SMC-PAD bootloader”.':
    'Пэд перезапускается в загрузчик (мигает подсветка SHIFT). Нажмите ПОДКЛЮЧИТЬ ЗАГРУЗЧИК и выберите «SMC-PAD bootloader».',
  'CONNECT BOOTLOADER': 'ПОДКЛЮЧИТЬ ЗАГРУЗЧИК', CANCEL: 'ОТМЕНА',
  'PAD IN BOOTLOADER: WRITE FIRMWARE': 'ПЭД В ЗАГРУЗЧИКЕ: ЗАПИСАТЬ ПРОШИВКУ', 'FROM FILE…': 'ИЗ ФАЙЛА…',
  'A connected pad: UPDATE FIRMWARE in its card. A pad that does not start: hold SHIFT + PLAY while switching it on (bootloader), then WRITE FIRMWARE.':
    'Подключённый пэд — ОБНОВИТЬ ПРОШИВКУ в его карточке. Пэд не запускается — держите SHIFT + PLAY при включении (загрузчик), затем ЗАПИСАТЬ ПРОШИВКУ.',
  'Done: the pad restarts with the new firmware. Connect it again in a few seconds.': 'Готово: пэд перезапускается с новой прошивкой. Подключите его снова через несколько секунд.',
  'FIRST INSTALL (STOCK FIRMWARE)': 'ПЕРВАЯ УСТАНОВКА (ЗАВОДСКАЯ ПРОШИВКА)',
  'Once per pad. Replaces the stock firmware with the open-smc-pad bootloader, then writes JAMboPAD. Pad charged or on USB power, do not unplug it while writing. CHECK reads the pad and writes nothing.':
    'Один раз на пэд. Заменяет заводскую прошивку загрузчиком open-smc-pad, затем пишет JAMboPAD. Пэд заряжен или на питании USB, во время записи не отключать. ПРОВЕРКА только читает пэд и ничего не пишет.',
  CHECK: 'ПРОВЕРКА', INSTALL: 'УСТАНОВИТЬ', 'PAD RESTARTED: WRITE FIRMWARE': 'ПЭД ПЕРЕЗАПУЩЕН: ЗАПИСАТЬ ПРОШИВКУ',
  'SCAN PORTS': 'НАЙТИ ПОРТЫ', 'COPY DIAGNOSTIC LOG': 'СКОПИРОВАТЬ ЖУРНАЛ', 'Diagnostic log': 'Диагностический журнал',
  'MIDI input': 'Вход MIDI', 'MIDI output': 'Выход MIDI', 'MIDI inputs': 'Входы MIDI', 'MIDI outputs': 'Выходы MIDI',
  Automatic: 'Автоматически', Selected: 'Выбранный порт', None: 'нет', 'None detected': 'не обнаружены',
  'Unnamed port': 'Порт без имени', 'Unknown manufacturer': 'Неизвестный производитель', 'Unknown device': 'Неизвестное устройство',
  'Selected port is disconnected': 'Выбранный порт отключён', connected: 'подключён', disconnected: 'отключён',
  'Not checked yet': 'ещё не проверено', Available: 'доступен', 'Unavailable in this browser': 'недоступно в этом браузере',
  Yes: 'да', No: 'нет', Granted: 'разрешено', granted: 'разрешено', prompt: 'требуется разрешение', denied: 'запрещено',
  'Permission status unavailable': 'браузер не сообщает статус разрешения',
  'USB devices authorized for this site:': 'USB-устройства, доступные этому сайту:',
  'No connected USB devices with WebUSB permission for this site.': 'Нет подключённых USB-устройств, для которых этому сайту выдано разрешение WebUSB.',
  'Could not list authorized WebUSB devices.': 'Не удалось получить список USB-устройств, доступных этому сайту.',
  'Chrome lists only USB devices already authorized for this site. The stock pad can appear in MIDI without appearing here. WebUSB is used after the pad restarts into the bootloader.':
    'Chrome показывает здесь только USB-устройства, к которым сайту уже выдан доступ. Пэд с заводской прошивкой может быть виден в MIDI и отсутствовать в этом списке. WebUSB используется после перезапуска пэда в режиме загрузчика.',
  'Connect one powered stock SMC-PAD with a USB-C data cable. CHECK tries to find the service ports using SINCO. You can also select both ports manually.':
    'Подключите один включённый SMC-PAD с заводской прошивкой кабелем USB-C с передачей данных. ПРОВЕРКА ищет служебные порты по SINCO. Оба порта также можно выбрать вручную.',
  'OPEN 005 ISSUE DRAFT': 'ОТКРЫТЬ ЧЕРНОВИК ДЛЯ 005',
  'EXPORT FLASH DIAGNOSTICS': 'СЧИТАТЬ ДАННЫЕ FLASH', 'DOWNLOAD FLASH DIAGNOSTICS': 'СКАЧАТЬ ДАННЫЕ FLASH',
  'A flash export only reads the pad. It may include factory identifiers and personal settings. Share the file privately.':
    'Экспорт только читает данные пэда. В файл могут попасть заводские идентификаторы и личные настройки. Передавайте файл приватно.',
  'Looking for the stock pad using read-only SINCO queries…': 'Ищу заводской пэд запросами SINCO на чтение…',
  'Several MIDI pairs answered SINCO. Connect one stock pad or select both ports manually.':
    'SINCO ответил на нескольких парах MIDI-портов. Подключите один заводской пэд или выберите оба порта вручную.',
  'No MIDI pair answered SINCO. Check the USB cable or select both ports manually.':
    'Ни одна пара MIDI-портов не ответила на SINCO. Проверьте USB-кабель или выберите оба порта вручную.',
  'Reading flash for diagnostics. Keep the pad connected and this page open.':
    'Читаю flash для диагностики. Оставьте пэд подключённым, а эту страницу открытой.',
  'Some flash reads failed. The export records the available regions and the gaps.':
    'Некоторые участки flash не удалось прочитать. В файл включены доступные области и сведения о пропусках.',
  'Flash diagnostics are ready to download.': 'Данные flash готовы к скачиванию.',
  'Installer reference unavailable. The export will contain only data from the pad.':
    'Шаблон установщика недоступен. В файл войдут только данные пэда.',
  'This stock firmware version is unverified. Export diagnostics to help check compatibility.':
    'Эта версия заводской прошивки не проверена. Считайте данные flash для проверки совместимости.',
  'The installer range, staging header or image checksum is invalid.':
    'Неверный диапазон установщика, заголовок staging или контрольная сумма образа.',
  'The stock flash ranges do not match the layout verified for installation.':
    'Диапазоны заводской flash не совпадают с проверенной разметкой для установки.',
  'SINCO read is outside the 512 KiB flash.': 'Запрос SINCO выходит за пределы 512 КиБ flash.',
  'Chrome did not grant MIDI with SysEx.': 'Chrome не предоставил доступ к MIDI с SysEx.',
  'Diagnostic log copied.': 'Диагностический журнал скопирован.',
  'Could not copy automatically. Select and copy the log below.': 'Не удалось скопировать автоматически. Выделите и скопируйте журнал ниже.',
  'Compatibility confirmed for the selected ports.': 'Совместимость на выбранных портах подтверждена.',
  'INSTALL requires a successful CHECK on the selected ports.': 'Установка доступна после успешной проверки выбранных портов.',
  'Run CHECK successfully on the selected ports before installing.': 'Перед установкой выполните ПРОВЕРКУ выбранных портов.',
  'A firmware operation is already running.': 'Операция с прошивкой уже выполняется.',
  'Allow MIDI with SysEx in Chrome site settings and try again.': 'Разрешите MIDI с SysEx в настройках сайта Chrome и попробуйте снова.',
  'Choose a connected MIDI input and output for the stock pad, then run CHECK.': 'Выберите подключённые вход и выход MIDI заводского пэда, затем нажмите ПРОВЕРКА.',
  'The selected MIDI ports changed or disconnected. Reconnect the pad and run CHECK again.': 'Выбранные MIDI-порты изменились или отключились. Подключите пэд и повторите проверку.',
  'No valid SINCO reply. Check the selected ports and connect a powered stock SMC-PAD by USB.':
    'Нет корректного ответа SINCO. Проверьте выбранные порты и подключите включённый SMC-PAD с заводской прошивкой по USB.',
  'no app_dir_head in sector 0: not the layout this installer knows': 'В секторе 0 нет app_dir_head. Установщик не поддерживает эту разметку.',
  'Now switch the pad OFF and ON again. The installer replaces the stock firmware (a few seconds), then the SHIFT light blinks: the bootloader is waiting.':
    'Теперь выключите и снова включите пэд. Установщик заменит заводскую прошивку (несколько секунд), затем замигает SHIFT — загрузчик ждёт.',
  'check only: nothing was written': 'только проверка: ничего не записано', 'directory and cfg_tool.bin as expected': 'каталог и cfg_tool.bin такие, как нужно',
  'writing the installer and the staging area…': 'пишу установщик и промежуточную область…', 'read back OK': 'чтение после записи — совпадает', 'sector 0 OK': 'сектор 0 — готово',
  // layout
  'Tap a control to edit it. Changes go to the pads at once; SAVE writes them to their memory.':
    'Тапните элемент, чтобы настроить его. Изменения сразу уходят в пэды; СОХРАНИТЬ записывает их в память.',
  'Tap a control to edit it; tap a button that opens a bank to see and set up that bank. Changes go to the pads at once; SAVE writes them to their memory.':
    'Тапните элемент, чтобы настроить его; тап по кнопке банка показывает пэды этого банка. Изменения сразу уходят в пэды; СОХРАНИТЬ записывает их в память.',
  'IDENTIFY: touch a control on a pad — it lights up here. Check that the drawing matches the device.':
    'ОПОЗНАТЬ: нажмите элемент на пэде — он подсветится здесь. Проверьте, что схема совпадает с устройством.',
  IDENTIFY: 'ОПОЗНАТЬ', 'Virtual pad:': 'Виртуальный пэд:', HIT: 'УДАР', TURN: 'ПОВОРОТ', PRESS: 'НАЖАТЬ',
  'Allow Mode Switching': 'Разрешить переключение режима', 'Bluetooth + Pad Bank · Scale': 'Bluetooth + Pad Bank · Гамма',
  MESSAGE: 'СООБЩЕНИЕ', NOTE: 'НОТА', ACTION: 'ДЕЙСТВИЕ', CHANNEL: 'КАНАЛ', 'CC NUMBER': 'НОМЕР CC', PROGRAM: 'ПРОГРАММА',
  MODE: 'РЕЖИМ', MOMENTARY: 'МОМЕНТАЛЬНЫЙ', TOGGLE: 'ВКЛ-ВЫКЛ', SWITCH: 'ПЕРЕКЛЮЧЕНИЕ', 'LEFT CONTROLLER': 'ЛЕВЫЙ КОНТРОЛЛЕР', 'RIGHT CONTROLLER': 'ПРАВЫЙ КОНТРОЛЛЕР', MIN: 'МИН', MAX: 'МАКС', SPEED: 'СКОРОСТЬ',
  'min > max: inverted': 'мин > макс — наоборот', 'steps per click': 'шагов на щелчок',
  ABSOLUTE: 'АБСОЛЮТНЫЙ', 'REL OFFSET 64': 'ОТНОС. OFFSET 64', "REL 2'S COMPL.": 'ОТНОС. 2’S COMPL.', 'REL SIGNED BIT': 'ОТНОС. SIGNED BIT',
  'IDLE COLOR': 'ЦВЕТ В ПОКОЕ', 'PRESSED COLOR': 'ЦВЕТ ПРИ НАЖАТИИ', 'HOST COLOR': 'ЦВЕТ ОТ ПРИЛОЖЕНИЯ', 'when the app lights it': 'когда его зажигает приложение',
  BANK: 'БАНК', 'PAD BANK': 'БАНК ПЭДОВ', 'OCTAVE UP': 'ОКТАВА ВВЕРХ', 'OCTAVE DOWN': 'ОКТАВА ВНИЗ', 'KEY NOTE (HOLD)': 'ТОНИКА (УДЕРЖАНИЕ)', 'PROFILE (ALL SETTINGS)': 'ПРОФИЛЬ (ВСЕ НАСТРОЙКИ)', 'SCALE (HOLD)': 'ГАММА (УДЕРЖАНИЕ)', PROFILE: 'ПРОФИЛЬ',
  'the pads switch to this bank; its pads are set up below': 'пэды переключаются на этот банк; его пэды настраиваются ниже', 'NO BUTTON': 'НЕТ КНОПКИ',
  'Hold the button: the three lower rows of pads are C … B, the key note is lit; tap a pad to pick it. The pad tells the app.':
    'Держите кнопку: три нижних ряда пэдов — C … B, тоника подсвечена; тап по пэду выбирает её. Пэд сообщает её приложению.',
  'Hold the button: the 11 lowest pads are the scales (Major, Minor, Dorian, Phrygian, Lydian, Mixolydian, Locrian, Harm Minor, Pent Major, Pent Minor, Chromatic — from the bottom-left), the current one is lit; tap a pad to pick it. The pad tells the app.':
    'Держите кнопку: 11 нижних пэдов — гаммы (мажор, минор, дорийская, фригийская, лидийская, миксолидийская, локрийская, гармонический минор, пентатоника мажор, пентатоника минор, хроматическая — от левого нижнего), текущая подсвечена; тап по пэду выбирает её. Пэд сообщает её приложению.',
  'Who lights the pads and buttons. LOCAL: the pad itself — a pad lights while pressed. HOST: only the app (JAMbo shows the steps, mutes, the selected track). BOTH: the app, and a pressed pad flashes too. Banks with KEYS always light the scale themselves.':
    'Кто зажигает пэды и кнопки. В ПЭДЕ — сам пэд: пэд светится, пока нажат. ОТ ПРИЛОЖЕНИЯ — только приложение (JAMbo показывает шаги, mute, выбранную дорожку). ОБА — приложение, и нажатый пэд тоже вспыхивает. Банки с клавишами всегда подсвечивают гамму сами.',
  'Switches Bluetooth on and off; the button is lit while it is on.': 'Включает и выключает Bluetooth; кнопка горит, пока он включён.',
  'a bank of settings: layout, sensitivity, layers': 'банк настроек: раскладка, чувствительность, слои',
  TYPE: 'ТИП', CUSTOM: 'СВОЙ', KEYS: 'КЛАВИШИ', 'bank 1 is always there': 'банк 1 есть всегда',
  'set a button to ACTION → PAD BANK to pick it': 'чтобы открывать его, назначьте кнопке ДЕЙСТВИЕ → БАНК ПЭДОВ',
  'START BANK': 'СТАРТОВЫЙ БАНК', 'the pads show it after power-up and profile change': 'пэды показывают его после включения и смены профиля',
  'JAMbo: MIDI → NOTES': 'JAMbo: MIDI → NOTES', CHROMATIC: 'ХРОМАТИКА', 'IN KEY': 'В ГАММЕ',
  'only the notes of the scale': 'только ноты гаммы', 'all notes, the scale lit (as MPC)': 'все ноты, гамма подсвечена (как в MPC)',
  'ROW STEP': 'ШАГ РЯДА', 'scale degrees per row': 'ступеней гаммы на ряд', 'semitones per row (4 = MPC, 5 = fourths)': 'полутонов на ряд (4 — как MPC, 5 — кварты)',
  'ROOT COLOR': 'ЦВЕТ ТОНИКИ', 'SCALE COLOR': 'ЦВЕТ ГАММЫ', 'OUT OF SCALE': 'ВНЕ ГАММЫ', SCALE: 'ГАММА',
  'FOLLOW JAMbo': 'КАК В JAMbo', 'the app sends its scale, key note and octave': 'приложение присылает гамму, тонику и октаву',
  LOCAL: 'В ПЭДЕ', HOST: 'ОТ ПРИЛОЖЕНИЯ',
  // palette
  WHITE: 'БЕЛЫЙ', RED: 'КРАСНЫЙ', 'ORANGE-RED': 'КРАСНО-ОРАНЖЕВЫЙ', ORANGE: 'ОРАНЖЕВЫЙ', YELLOW: 'ЖЁЛТЫЙ', LIME: 'САЛАТОВЫЙ',
  GREEN: 'ЗЕЛЁНЫЙ', MINT: 'МЯТНЫЙ', CYAN: 'БИРЮЗОВЫЙ', SKY: 'ГОЛУБОЙ', BLUE: 'СИНИЙ', INDIGO: 'ИНДИГО', VIOLET: 'ФИОЛЕТОВЫЙ',
  MAGENTA: 'ПУРПУРНЫЙ', PINK: 'РОЗОВЫЙ',
  // scales
  Major: 'Мажор', Minor: 'Минор', Dorian: 'Дорийский', Phrygian: 'Фригийский', Lydian: 'Лидийский', Mixolydian: 'Миксолидийский',
  Locrian: 'Локрийский', 'Harm Minor': 'Гармонический минор', 'Pent Major': 'Пентатоника мажор', 'Pent Minor': 'Пентатоника минор', Chromatic: 'Хроматическая',
  // sensitivity
  'VELOCITY CURVE': 'КРИВАЯ СИЛЫ УДАРА', LINEAR: 'ЛИНЕЙНАЯ', SOFT: 'МЯГКАЯ', HARD: 'ЖЁСТКАЯ', EXP: 'ЭКСП', LOG: 'ЛОГ', 'S-CURVE': 'S-КРИВАЯ',
  FIXED: 'ПОСТОЯННАЯ', 'Drag the yellow points up and down.': 'Двигайте жёлтые точки вверх и вниз.',
  'FIXED VELOCITY': 'ПОСТОЯННАЯ СИЛА', 'VELOCITY MIN': 'СИЛА МИН', 'VELOCITY MAX': 'СИЛА МАКС', PADS: 'ПЭДЫ',
  'ON THRESHOLD': 'ПОРОГ НАЖАТИЯ', 'lower = more sensitive': 'ниже — чувствительнее', 'OFF THRESHOLD': 'ПОРОГ ОТПУСКАНИЯ',
  'FULL SCALE': 'ПОЛНАЯ СИЛА', 'peak for velocity 127': 'пик для силы 127', ATTACK: 'АТАКА', 'ms to find the peak': 'мс на поиск пика',
  'Connect a device to see live pressure.': 'Подключите пэд, чтобы видеть давление вживую.',
  'tap a pad above to pick it': 'выберите пэд тапом выше', 'AUTO CALIBRATE': 'АВТОКАЛИБРОВКА', FINISH: 'ГОТОВО',
  AFTERTOUCH: 'AFTERTOUCH', POLY: 'POLY', THRESHOLD: 'ПОРОГ', INTERVAL: 'ИНТЕРВАЛ', 'ms between messages': 'мс между сообщениями',
  'hit strength →': 'сила удара →', 'velocity →': 'сила (velocity) →',
  // profiles
  'On the device: hold PAD BANK + KNOB BANK and tap a pad of the top row to switch profiles 1–4.':
    'На пэде: держите PAD BANK + KNOB BANK и нажмите пэд верхнего ряда — профили 1–4.',
  ACTIVE: 'АКТИВНЫЙ', 'MAKE ACTIVE': 'СДЕЛАТЬ АКТИВНЫМ', EDITING: 'ПРАВИТСЯ', EDIT: 'ПРАВИТЬ', 'COPY TO…': 'КОПИРОВАТЬ В…',
  RESET: 'СБРОС', EXPORT: 'ЭКСПОРТ', IMPORT: 'ИМПОРТ', name: 'имя',
  // errors and questions
  'no answer from the device': 'устройство не отвечает', 'the port is gone': 'порт пропал', 'no firmware in this build of the page': 'в этой сборке страницы нет прошивки',
  'not a JAMboPAD profile': 'это не профиль JAMboPAD', 'unknown profile format': 'неизвестный формат профиля',
  'the installer images are not in this build of the page': 'в этой сборке страницы нет образов установщика', 'the installer images are damaged': 'образы установщика повреждены',
  'sector 0 did not read back as written: putting the original back': 'сектор 0 после записи не совпал, восстанавливаю исходный сектор',
  'not an SMC-PAD': 'это не SMC-PAD', 'restored the original sector 0': 'исходный сектор 0 восстановлен',
  'read-back mismatch in free flash (sector 0 untouched, nothing to undo)': 'после записи в свободную память данные не совпали (сектор 0 не тронут, отменять нечего)',
  'COULD NOT RESTORE SECTOR 0 — do not switch the pad off; keep this page open and ask': 'НЕ УДАЛОСЬ ВОССТАНОВИТЬ СЕКТОР 0 — не выключайте пэд, не закрывайте страницу и напишите разработчику',
  'Install the bootloader over the stock firmware? Going back to the stock firmware later needs extra hardware (a Raspberry Pi Pico).':
    'Установить загрузчик вместо заводской прошивки? Вернуть заводскую прошивку потом можно только с дополнительной платой (Raspberry Pi Pico).',
  'Load the JAMbo layout for this side into all 4 profiles of this unit? (Its profiles are replaced.)':
    'Загрузить раскладку JAMbo для этой стороны во все 4 профиля блока? (Его профили будут заменены.)',
  'This connection is Bluetooth: switching it off disconnects. Go on?': 'Это подключение по Bluetooth: выключение его разорвёт. Продолжить?',
};

// composed texts: [pattern, replacement]
const RU_PATTERNS: [RegExp, string | ((...m: string[]) => string)][] = [
  [/^(LEFT|RIGHT) CONTROLLER · BANK (\d+)$/, (_, s, n) => `${s === 'LEFT' ? 'ЛЕВЫЙ' : 'ПРАВЫЙ'} КОНТРОЛЛЕР · БАНК ${n}`],
  [/^(LEFT|RIGHT) CONTROLLER · BANK (\d+) · PAD row (\d), column (\d)$/, (_, s, l, r, c) => `${s === 'LEFT' ? 'ЛЕВЫЙ' : 'ПРАВЫЙ'} КОНТРОЛЛЕР · БАНК ${l} · ПЭД ряд ${r}, столбец ${c}`],
  [/^(LEFT|RIGHT) CONTROLLER · BUTTON (.+)$/, (_, s, b) => `${s === 'LEFT' ? 'ЛЕВЫЙ' : 'ПРАВЫЙ'} КОНТРОЛЛЕР · КНОПКА ${b}`],
  [/^(LEFT|RIGHT) CONTROLLER · KNOB row (\d), column (\d)$/, (_, s, r, c) => `${s === 'LEFT' ? 'ЛЕВЫЙ' : 'ПРАВЫЙ'} КОНТРОЛЛЕР · РУЧКА ряд ${r}, столбец ${c}`],
  [/^BANK (\d+)( KEYS)?$/, (_, n, k) => `БАНК ${n}${k ? ' КЛАВИШИ' : ''}`],
  [/^PROFILE (\d)$/, 'ПРОФИЛЬ $1'],
  [/^PAD LIGHTS · (LEFT|RIGHT) CONTROLLER$/, (_, s) => `ПОДСВЕТКА · ${s === 'LEFT' ? 'ЛЕВЫЙ' : 'ПРАВЫЙ'} КОНТРОЛЛЕР`],
  [/^GAIN · PAD (\d+)$/, 'УСИЛЕНИЕ · ПЭД $1'],
  [/^picked by (.+)$/, 'выбирается кнопкой $1'],
  [/^BUTTON (.+)$/, 'КНОПКА $1'],
  [/^(NOTE|CC|PC) (\d+) · CH (\d+)$/, (_, m, n, c) => `${m === 'NOTE' ? 'НОТА' : m} ${n} · КАНАЛ ${c}`],
  [/^lowest note (.+)$/, 'нижняя нота $1'],
  [/^(LEFT|RIGHT) \(offline\)$/, (_, s) => `${s === 'LEFT' ? 'ЛЕВЫЙ' : 'ПРАВЫЙ'} (не подключён)`],
  [/^Writing… (\d+)% — do not unplug the pad\.$/, 'Запись… $1% — не отключайте пэд.'],
  [/^pad (\d+): peak (\d+) → (\d+) → velocity (\d+)$/, 'пэд $1: пик $2 → $3 → сила $4'],
  [/^Hit every pad as hard as you can \((\d+)\/16\), then FINISH\.$/, 'Ударьте по каждому пэду как можно сильнее ($1/16), затем ГОТОВО.'],
  [/^(.+) · firmware (.+) · profile (\d) active$/, '$1 · прошивка $2 · активен профиль $3'],
  [/^MIDI ports: (.*)$/, 'MIDI-порты: $1'],
  [/^This browser has no (.+)\. Use Chrome on Android \(or on a computer\)\. Safari and every browser on iPad cannot talk to the pads; the virtual pads work everywhere\.$/,
    'В этом браузере нет $1. Откройте страницу в Chrome на Android (или на компьютере). Safari и все браузеры на iPad не могут работать с пэдами; виртуальные пэды работают везде.'],
  [/^(.+) does not answer: it probably runs the stock firmware\. Install the JAMboPAD firmware first \(FIRST INSTALL below\)\.$/,
    '$1 не отвечает: скорее всего, на нём заводская прошивка. Сначала установите JAMboPAD (ПЕРВАЯ УСТАНОВКА ниже).'],
  [/^Reset profile (\d) to the JAMbo layout\?$/, 'Сбросить профиль $1 к раскладке JAMbo?'],
  [/^Both units are set to (LEFT|RIGHT): change the side of one of them \(DEVICE\)\.$/, (_, s) => `Оба блока — ${s === 'LEFT' ? 'ЛЕВЫЕ' : 'ПРАВЫЕ'}: смените сторону у одного из них (УСТРОЙСТВО).`],
  [/^device: (.+)$/, 'устройство: $1'],
  [/^(.+): this pad's firmware is not the one the installer was built for\. Nothing was written\.$/, (_, reason) => `${t(reason)}: прошивка этого пэда не та, под которую собран установщик. Ничего не записано.`],
  [/^directory entry (\d+) differs$/, 'запись каталога $1 отличается'],
  [/^the PRCT entry differs$/, 'запись PRCT отличается'],
  [/^cfg_tool\.bin differs from the one the installer was built with\. Nothing was written\.$/, 'cfg_tool.bin отличается от того, с которым собран установщик. Ничего не записано.'],
  [/^the pad refused to read ([0-9a-f]+)$/, 'пэд отказался читать данные по адресу 0x$1'],
  [/^no valid reply reading ([0-9a-f]+)$/, 'нет корректного ответа при чтении по адресу 0x$1'],
  [/^sector 0 boots (\w+), expected (\w+)$/, 'сектор 0 загружается с адреса 0x$1, ожидался 0x$2'],
  [/^sector 0: (\d+) entries, app_dir_head at \+(\w+) → (\w+)$/, 'сектор 0: записей $1, app_dir_head по смещению +$2 → $3'],
  [/^installer (\d+) bytes at (\w+), staging (\d+) bytes at (\w+)$/, 'установщик: $1 байт по адресу 0x$2, промежуточная область: $3 байт по адресу 0x$4'],
  [/^pointing sector 0 at the installer \((\d+) bytes change\)$/, 'направляю сектор 0 на установщик (изменяется байт: $1)'],
  [/^(erase|write) ([0-9a-f]+) failed$/, (_, op, addr) => `ошибка ${op === 'erase' ? 'стирания' : 'записи'} по адресу 0x${addr}`],
  [/^stock firmware (.+)$/, 'заводская прошивка $1'],
  [/^(.+) · editing$/, '$1 · правится'],
];

export function t(s: string): string {
  if (lang === 'en') return s;
  const exact = RU[s];
  if (exact) return exact;
  for (const [re, rep] of RU_PATTERNS) {
    if (re.test(s)) return s.replace(re, rep as string);
  }
  return s;
}

// translates the texts and the titles under root, except inside the drawings of the units
export function translateTree(root: HTMLElement) {
  if (lang === 'en') return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('svg') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  for (const n of nodes) {
    const raw = n.data, s = raw.trim();
    if (!s) continue;
    const r = t(s);
    if (r !== s) n.data = raw.replace(s, r);
  }
  root.querySelectorAll<HTMLElement>('[title], [placeholder], [aria-label]').forEach((el) => {
    for (const a of ['title', 'placeholder', 'aria-label']) {
      const v = el.getAttribute(a);
      if (v) el.setAttribute(a, t(v));
    }
  });
}
