# Counter Items для Deadlock

Дополнительная вкладка магазина подбирает контрпредметы против всего вражеского состава и отдельных героев. Мод заранее рассчитывает рекомендации с учётом видимой части закупа, роли твоего героя и доступных сводок урона перед смертью. Кнопка «?» объясняет рекомендацию. Карточки используют штатные иконки и покупку через игровой магазин.

**Тестовая версия 0.5.3-test** для клиента Deadlock 6895 в Windows. [Скачать Counter-Items-0.5.3-test.vpk](https://github.com/ABGrade/deadlock-counter-items/releases/download/v0.5.3-test/Counter-Items-0.5.3-test.vpk)

**Стабильная версия 0.5.0** для клиента Deadlock 6894. [Скачать Counter-Items-0.5.0.vpk](https://github.com/ABGrade/deadlock-counter-items/releases/download/v0.5.0/Counter-Items-0.5.0.vpk)

## Локальный стенд

Стенд показывает рекомендации по времени матча, читает `console.log` и JSONL регистратора. В конструкторе можно задать участников, предметы, условия и события боя по секундам. В одной точке можно сравнить несколько вариантов закупа. Экспериментальная оценка по роли доступна в стенде.

Распакуй архив и открой `START.cmd`. Нужен Node.js 20.11 или новее. Стенд открывается в браузере на локальном адресе и работает без Deadlock. [Скачать стенд](https://github.com/ABGrade/deadlock-counter-items/releases/download/v0.5.3-test/Counter-Items-Lab-0.5.3-test.zip) · [Инструкция](prototype/live-counter/README.md)

## Установка

1. Закрой Deadlock. В Deadlock Mod Manager открой **Mods Library → Add mods → Add Local Mod** и добавь скачанный VPK.
2. Оставь в профиле один активный VPK Counter Items.
3. Нажми **Launch modded**. В магазине открой вкладку с нижней звездой. Для перехода к штатному каталогу выбери любую из его вкладок.

В «По составу» сверху показаны приоритетные покупки. Ниже идут защита с контролем и атакующие контрмеры. В «По героям» рекомендации разложены по соперникам. Баллы от 0 до 100 обозначают индекс пользы в симуляции. Если HUD пока не раскрыл закуп врага, мод использует его профиль и другие доступные данные матча.

## Изменения в 0.5.3-test

- Подготовка сценариев и симуляция выполняются короткими порциями, чтобы уменьшить паузы на потоке интерфейса.
- Рейтинг «Развоплощения» учитывает запрет действий. У «Колосса» бонус к ближнему урону действует в семисекундном окне вместе с сопротивлениями. Бонус к базовому HP постоянный.
- Во время обратного отсчёта расчёт использует нулевую минуту.

## Изменения в 0.5.2-test

- Урон способностей масштабируется с учётом бонуса Spirit Power за видимые вложения в предметы категории Spirit.
- В сценариях добавлен взрыв бомбы Леди Гайст и уточнён урон бомбы Бибопа. «Разрушитель чар» проверяет порог на отдельных попаданиях.
- Из 0.5.1-test вошли чтение вражеского закупа по штатным иконкам, сохранение подтверждённых собственных покупок при неполном чтении HUD и более подробный разбор штатной сводки смерти.

## Запись матчей

Для разбора рекомендаций включи **Settings → Game → Launch Options → Console Debug Log** в DMM и запусти игру через **Launch modded**. События мода пишутся автоматически. Необязательный сборщик сохраняет их в отдельный локальный JSONL на матч. [Скачать сборщик](https://github.com/ABGrade/deadlock-counter-items/releases/download/v0.5.0/Counter-Items-Recorder-0.5.0.zip) · [Инструкция](mod/README-match-telemetry.md)

## Исходники и сборка

- `mod/panorama` содержит вкладку магазина, чтение штатных панелей и интеграцию с покупкой.
- `prototype/live-counter` содержит модель, тесты и стенд с разбором оценок.
- `data` содержит снимок каталога 6890 от 1 декабря 2026 года, характеристики героев и агрегированную статистику покупок. Сборка 0.5.3-test использует штатные ресурсы клиента 6895. [Deadlock API](https://deadlock-api.com/)

Для VPK нужны Node.js 20.11 или новее, Python с Pillow, [modlock 0.1.75](https://github.com/paralin/modlock/releases/tag/v0.1.75) и локальная копия клиента 6895. Укажи пути к игре и компилятору. Сборщик сверяет экспорт определений с установленным клиентом и запаковывает один VPK.

```powershell
$game = '<путь к Deadlock>'
$compiler = '<путь к modlock.exe>'
$abilities = 'mod/build/abilities-6895.json'
New-Item -ItemType Directory -Force 'mod/build' | Out-Null
& $compiler kv3 --archive "$game/game/citadel/pak01_dir.vpk" scripts/abilities.vdata_c |
  Set-Content -Encoding utf8 $abilities
node scripts/build-panorama-mod.mjs --live --game $game --compiler $compiler --reference-abilities $abilities
```

Запуск тестов и стенда

```powershell
node --test prototype/live-counter/*.test.mjs tests/*.mjs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/collect-counter-items.ps1
node prototype/live-counter/build/server.mjs --open
```

Стенд слушает только локальный адрес. Если локальных иконок нет, он показывает сокращённые названия.
