# Настройки

Схема настроек на этапе проектирования: имена, типы, значения по умолчанию и смысл. Настройки не содержат символов и не дублируют классификацию: она находится только в [`config/symbol-wand.default.json`](../config/symbol-wand.default.json), а здесь — выбор профиля и поведение.

## 1. Общие

| Ключ | Тип | По умолчанию | Смысл |
| --- | --- | --- | --- |
| `symbolWand.enabled` | boolean | `true` | Включает инспекцию при открытии файла |
| `symbolWand.configFile` | string | `""` | Путь к альтернативной конфигурации; пусто — встроенный файл; относительный путь считается от корня папки workspace, абсолютный разрешён |
| `symbolWand.profile` | string | `"default"` | Идентификатор активного профиля из конфигурации; несуществующий профиль — ошибка настройки, после сообщения используется `defaultProfile` |
| `symbolWand.records.enabled` | string[] | `[]` | Идентификаторы записей, включённых поверх профиля |
| `symbolWand.records.disabled` | string[] | `[]` | Идентификаторы записей, исключённых из профиля |
| `symbolWand.severityOverrides` | object | `{}` | Серьёзность по идентификатору записи |

Все значения — идентификаторы из конфигурации. Несуществующий идентификатор — ошибка настройки, а не молчаливое игнорирование.

## 2. Отображение

| Ключ | Тип | По умолчанию | Смысл |
| --- | --- | --- | --- |
| `symbolWand.display.mode` | `"off"` \| `"underline"` \| `"label"` \| `"both"` | `"both"` | Способ показа |
| `symbolWand.display.ghostLabels` | boolean | `true` | Метки для невидимых символов |
| `symbolWand.display.background` | boolean | `false` | Подложка под символом |
| `symbolWand.display.minimap` | boolean | `false` | Отметки в мини-карте |
| `symbolWand.display.maxDecorations` | number | `2000` | Предел одновременных декораций |

## 3. Диагностика

| Ключ | Тип | По умолчанию | Смысл |
| --- | --- | --- | --- |
| `symbolWand.diagnostics.enabled` | boolean | `true` | Публиковать записи в панели «Проблемы» |
| `symbolWand.diagnostics.minSeverity` | `"info"` \| `"warning"` \| `"error"` | `"info"` | Нижний порог публикации |
| `symbolWand.diagnostics.delayMs` | number | `300` | Задержка пересчёта после ввода |

Серьёзность самой находки берётся в порядке `settings.severityOverrides` → `profile.severityOverrides` → `record.severity` → `warning`; для символа вне профиля всегда `warning`. Настройка `minSeverity` только отсекает лишнее.

## 4. Замена

| Ключ | Тип | По умолчанию | Смысл |
| --- | --- | --- | --- |
| `symbolWand.replace.defaultScope` | `"selection"` \| `"document"` | `"selection"` | Область замены, если нет выделения: `selection` — предложить выделить фрагмент, `document` — заменять весь документ |
| `symbolWand.replace.preview` | `"always"` \| `"document"` \| `"never"` | `"document"` | Когда показывать предпросмотр: `always` — всегда, `document` — для замены в документе целиком, `never` — не показывать |
| `symbolWand.replace.reportUntouched` | boolean | `true` | Перечислять нетронутые подозрительные символы; при отключении счётчики по правилам сохраняются |
| `symbolWand.replace.onSave` | boolean | `false` | Зарезервировано; в MVP не реализуется |

Правила замены здесь не хранятся: источник — поле `replaceWith` записи набора `incorrect`. Настройка не может добавить символ или правило, которых нет в конфигурации.

## 5. Файлы и производительность

| Ключ | Тип | По умолчанию | Смысл |
| --- | --- | --- | --- |
| `symbolWand.files.maxSizeKb` | number | `2048` | Файлы больше лимита не инспектируются целиком |
| `symbolWand.files.exclude` | string[] | `["**/*.min.js","**/*.map","**/package-lock.json","**/yarn.lock"]` | Глобы исключений |
| `symbolWand.files.scanVisibleOnly` | boolean | `true` | Сначала только видимые диапазоны |

## 6. Пример конфигурации

Иллюстрация того, как настройки выглядят вместе. Значения — только идентификаторы; символов здесь нет.

```json
{
  "symbolWand.profile": "strict",
  "symbolWand.records.disabled": ["nbsp"],
  "symbolWand.severityOverrides": {
    "em-dash": "info"
  },
  "symbolWand.replace.defaultScope": "document",
  "symbolWand.replace.preview": "always"
}
```

## 7. Приоритет и порядок разрешения

1. Запись конфигурации: `severity`, `enabled`.
2. Профиль: `severityOverrides`, состав активных записей.
3. Настройки: `records.enabled`, `records.disabled`, `severityOverrides`.

Настройки сильнее конфигурации: запись активна, если она есть в профиле или в `records.enabled` и не входит в `records.disabled`; `records.enabled` может включить даже запись с `enabled: false`. `records.disabled` сильнее `records.enabled`: если идентификатор попал в оба списка, запись отключена. Это правило фиксируется, чтобы не было «зависит от порядка».

Серьёзность выбирается в порядке: `settings.severityOverrides` → `profile.severityOverrides` → `record.severity` → `warning`. Для символа вне профиля серьёзность всегда `warning`.

Настройки действуют по обычной иерархии VS Code: пользователь, затем workspace, затем папка workspace. Массивы не сливаются неявно: действует ближайшая область. `severityOverrides` и `configFile` относятся к конкретной папке workspace в multi-root.

## 8. Правила именования

- Префикс `symbolWand.` у всех ключей.
- Секции: `records`, `display`, `diagnostics`, `replace`, `files`.
- Значения перечислений — строчные английские строки.
- Новые ключи не удаляют и не переименовывают без записи в журнале решений: это ломает конфигурации пользователей.
- Ключи, которые ещё не реализованы, помечаются как «зарезервировано» и не попадают в манифест раньше реализации.

## 9. Открытые вопросы

- Нужна ли команда редактирования записей без ручного JSON?
- Сливать ли `severityOverrides` между областями или переопределять целиком?
