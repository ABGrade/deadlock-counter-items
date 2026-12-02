# Counter Items для Deadlock

Дополнительная вкладка магазина подбирает контрпредметы против всего вражеского состава и отдельных героев. Мод заранее рассчитывает рекомендации с учётом видимой части закупа, роли твоего героя и доступных сводок урона перед смертью. Кнопка «?» объясняет рекомендацию. Карточки используют штатные иконки и покупку через игровой магазин.

**Версия 0.5.0** проверена на клиенте Deadlock 6894 в Windows. [Скачать Counter-Items-0.5.0.vpk](https://github.com/ABGrade/deadlock-counter-items/releases/download/v0.5.0/Counter-Items-0.5.0.vpk)

## Установка

1. Закрой Deadlock. В Deadlock Mod Manager открой **Mods Library → Add mods → Add Local Mod** и добавь скачанный VPK.
2. Включи Counter Items 0.5.0 и выключи прежние версии Counter Items в этом профиле.
3. Нажми **Launch modded**. В магазине открой вкладку с нижней звездой. Для перехода к штатному каталогу выбери любую из его вкладок.

В «По составу» сверху показаны приоритетные покупки. Ниже идут защита с контролем и атакующие контрмеры. В «По героям» рекомендации разложены по соперникам. Баллы от 0 до 100 обозначают индекс пользы в симуляции. Если HUD пока не раскрыл закуп врага, мод использует его профиль и другие доступные данные матча.

## Запись матчей

Для разбора рекомендаций включи **Settings → Game → Launch Options → Console Debug Log** в DMM и запусти игру через **Launch modded**. События мода пишутся автоматически. Необязательный сборщик сохраняет их в отдельный локальный JSONL на матч. [Скачать сборщик](https://github.com/ABGrade/deadlock-counter-items/releases/download/v0.5.0/Counter-Items-Recorder-0.5.0.zip) · [Инструкция](mod/README-match-telemetry.md)

## Исходники и сборка

- `mod/panorama` содержит вкладку магазина, чтение штатных панелей и интеграцию с покупкой.
- `prototype/live-counter` содержит модель, тесты и стенд с разбором оценок.
- `data` содержит снимок каталога 6890 от 1 декабря 2026 года, характеристики героев и агрегированную статистику покупок. Сборка использует штатные ресурсы клиента 6894. [Deadlock API](https://deadlock-api.com/)

Для VPK нужны Node.js 20.11 или новее, Python с Pillow, [modlock 0.1.75](https://github.com/paralin/modlock/releases/tag/v0.1.75) и локальная копия клиента 6894. Укажи пути к игре и компилятору. Сборщик сверяет экспорт определений с установленным клиентом и запаковывает один VPK.

```powershell
$game = '<путь к Deadlock>'
$compiler = '<путь к modlock.exe>'
$abilities = 'mod/build/abilities-6894.json'
New-Item -ItemType Directory -Force 'mod/build' | Out-Null
& $compiler kv3 --archive "$game/game/citadel/pak01_dir.vpk" scripts/abilities.vdata_c |
  Set-Content -Encoding utf8 $abilities
node scripts/build-panorama-mod.mjs --live --game $game --compiler $compiler --reference-abilities $abilities
```

Запуск тестов и стенда

```powershell
node --test prototype/live-counter/*.test.mjs tests/*.mjs
node prototype/live-counter/build/server.mjs --open
```

Стенд слушает только локальный адрес. Если локальных иконок нет, он показывает сокращённые названия.
