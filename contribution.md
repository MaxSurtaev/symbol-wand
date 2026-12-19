# Внесение изменений

Правила для людей и ИИ-агентов, которые правят документацию и README Symbol Wand.

Правила работы, инварианты и ограничения проекта — в [`AGENTS.md`](AGENTS.md). Здесь это не повторяется: только порядок правки, требования к тексту и состояние реализации. Если правило уже записано в `AGENTS.md`, даётся ссылка, а не пересказ.

## 1. Порядок правки

Пять шагов, у каждого — критерий выхода. Если шаг не применим, так и напишите в ответе, а не пропускайте молча.

1. **Найдите место.** Один вопрос — один документ. Если хватает раздела в существующем файле, правьте раздел.
   *Критерий:* не появилось нового файла без отдельной темы.

2. **Сверьтесь с `AGENTS.md`.** Назовите пункт, который покрывает правку: инвариант I1–I10, раздел о терминах, стиле или настройках. Если правило новое — предложите его отдельно, не вводите его походя внутри другой правки.
   *Критерий:* назван конкретный пункт `AGENTS.md` либо сформулировано предложение добавить новый.

3. **Подтвердите факт.** Любое утверждение о поведении VS Code, Marketplace или Unicode должно опираться на первоисточник из раздела 5. Непроверенное помечайте словами «не проверено».
   *Критерий:* у каждого технического утверждения есть ссылка или пометка о непроверенности.

4. **Обновите индексы.** Новый документ — в таблицу `README.md` и в [`docs/README.md`](docs/README.md). Решение, меняющее проект, — в журнал решений [`docs/roadmap.md`](docs/roadmap.md).
   *Критерий:* все ссылки ведут на существующие файлы.

5. **Пройдите чек-лист раздела 4.**
   *Критерий:* отмечены все пункты или прямо сказано, какие проверки не выполнялись.

## 2. Как писать

Правила относятся к самой правке: как назвать новое, что делать с найденным расхождением.

| Делайте | Не делайте |
| --- | --- |
| Давайте правилу замены понятный `label`, например «Стрелка вправо». | Не вводите бессмысленные имена вида `char-1`, `rule2`. |
| Ссылайтесь на имена настроек, полей и названий правил. | Не вставляйте в документ сам символ, его код или диапазон — это данные настроек. |
| Описывайте поведение словами: «стрелка», «кавычка», «невидимый пробел». | Не заменяйте описание таблицей символов из настроек. |
| Проверяйте, что упомянутая настройка или поле есть в `package.json` или коде. | Не ссылайтесь на настройку или поле, которых нет. |
| Называйте команды в формате `Symbol Wand: …`, как в `README.md`. | Не придумывайте второе имя для уже заявленной команды. |
| Пишите про текущее состояние; невыполненное помечайте «позже» или «не входит». | Не подавайте цель как текущее состояние. |
| Сохраняйте чужие формулировки, если смысл верен; правьте точечно. | Не переписывайте документ «под себя» и не удаляйте пользовательские файлы. |
| Если термин отсутствует в `AGENTS.md` — предложите его добавить туда. | Не вводите новый термин в одном документе, оставляя остальные с другим. |

Язык документов, термины и оформление — по разделам 3 и 6 `AGENTS.md`; здесь они не дублируются.

## 3. Требования к реализации и состояние

| Тема | Требование | Состояние |
| --- | --- | --- |
| Активация | `engines.vscode` не ниже 1.74; неявные события `contributes` не дублируются; `*` не используется; фоновая инспекция по `onStartupFinished`; `activate()` только регистрирует подписки | Выполнено |
| Сборка | Один бандл `esbuild` с `external: vscode`; проверка типов отдельно; `vscode:prepublish` с production-минификацией; `.vscodeignore` исключает `node_modules`, исходники, SVG и промежуточный вывод | Выполнено; `vsce package` проходит |
| Тестирование | Модульные тесты отдельно от расширения; интеграционные через `@vscode/test-cli` и `@vscode/test-electron` с `--profile-temp` и `--disable-extensions`; отдельные прогоны trusted/untrusted; web-тесты через `@vscode/test-web` | Модульные тесты есть; интеграционные заготовки есть; trusted/untrusted и web-тесты не реализованы |
| CI | Проверка типов, сборка, тесты и `@vscode/vsce`-пакет на Windows, macOS и Linux; публикация только по тегу после тестов | Конфигурация есть; зелёный прогон и публикация не выполнялись |
| UI | Нативные поверхности: Diagnostics, CodeAction, Quick Pick, строка состояния, страница Settings; без вебвью и уведомлений на каждую находку | Выполнено |
| Доступность | Контраст, работа с клавиатуры, цвета из переменных темы, без анимации | Выполнено в коде; прогон скринридером и в высокой контрастности не выполнялся |
| Локализация | Строки через `vscode.l10n` и `package.nls.json`; переводы для русского и английского; ключи совпадают; `untrustedWorkspaces.description` локализуется | Выполнено |
| Workspace Trust | `capabilities.untrustedWorkspaces` — `limited` с локальным описанием; `restrictedConfigurations` содержит `symbol-wand.allowed` и `symbol-wand.replace`; замена и запись workspace-настроек проверяют `workspace.isTrusted` | Выполнено |
| Безопасность | Нет исполнения кода воркспейса и команд оболочки из настроек; секреты только в `SecretStorage` | Выполнено; секреты не используются |
| Данные | Телеметрия и сетевые запросы отсутствуют; содержимое файлов никуда не отправляется | Выполнено |
| Remote и web | `extensionKind: ["workspace"]`; отдельный `browser`-вход; общий код без Node.js API и `extensionPath`/`fsPath`; файлы через `vscode.workspace.fs` и `vscode.Uri` | Выполнено; web-тесты не запускались |
| Публикация | `@vscode/vsce` с `vscode:prepublish`; версии `major.minor.patch`; иконка PNG ≥ 128×128; в пакете и README/CHANGELOG нет SVG; есть `README.md`, `LICENSE`, `CHANGELOG.md`, `SUPPORT.md` и поля `publisher`, `displayName`, `description`, `license`, `repository`, `bugs`, `homepage`, `categories` | Локально выполнено; в Marketplace и Open VSX не опубликовано |

## 4. Чек-лист перед завершением правки

| Проверка | Это ошибка, если… |
| --- | --- |
| Правила AGENTS | нарушены инварианты I1–I10 или другие правила `AGENTS.md` |
| Инварианты | новая формулировка противоречит I1–I10 |
| Термины | введён термин, которого нет в `AGENTS.md`, или одно понятие названо двумя способами |
| Данные | в документе появились перечни символов, кодовых точек или диапазонов вместо имён настроек и полей |
| Ссылки | упомянута настройка или поле, которых нет, либо ссылка ведёт на несуществующий файл |
| Индексы | новый документ не добавлен в `README.md` и `docs/README.md` |
| Источники | техническое утверждение не имеет ссылки из раздела 5 и не помечено как непроверенное |
| Состояние | невыполненное подано как выполненное или наоборот |
| Обещания | описана функция вне MVP без пометки «позже» или «не входит» |
| Честность | написано «проверено», хотя проверка не выполнялась |

Если проверка не выполнялась — так и напишите. Незавершённую проверку нельзя выдавать за результат.

## 5. Первоисточники

Технические утверждения разделов 1–4 сверяются с этими страницами; при расхождении верьте странице, а не этому файлу.

| Тема | Источник |
| --- | --- |
| Активация, события, `activate`/`deactivate` | https://code.visualstudio.com/api/references/activation-events |
| Неявные события из `contributes` (1.74) | https://code.visualstudio.com/updates/v1_74#_implicit-activation-events-for-declared-extension-contributions |
| Три хоста расширений, `main` и `browser` | https://code.visualstudio.com/api/advanced-topics/extension-host |
| Сборка и `.vscodeignore` | https://code.visualstudio.com/api/working-with-extensions/bundling-extension |
| Замер старта и поиск виновника | https://github.com/microsoft/vscode/wiki/performance-issues |
| UX Guidelines: нативные поверхности | https://code.visualstudio.com/api/ux-guidelines/overview |
| UX Guidelines: статус-бар и Quick Pick | https://code.visualstudio.com/api/ux-guidelines/status-bar, https://code.visualstudio.com/api/ux-guidelines/quick-picks |
| UX Guidelines: настройки и уведомления | https://code.visualstudio.com/api/ux-guidelines/settings, https://code.visualstudio.com/api/ux-guidelines/notifications |
| Доступность | https://code.visualstudio.com/docs/configure/accessibility/accessibility |
| Локализация | https://github.com/microsoft/vscode-l10n |
| Workspace Trust | https://code.visualstudio.com/api/extension-guides/workspace-trust |
| Телеметрия | https://code.visualstudio.com/api/extension-guides/telemetry |
| Remote Development и Codespaces | https://code.visualstudio.com/api/advanced-topics/remote-extensions |
| Публикация в Marketplace | https://code.visualstudio.com/api/working-with-extensions/publishing-extension |
| Публикация в Open VSX | https://github.com/eclipse-openvsx/openvsx/wiki/Publishing-Extensions |
| Тестирование расширений | https://code.visualstudio.com/api/working-with-extensions/testing-extension |
| Continuous Integration | https://code.visualstudio.com/api/working-with-extensions/continuous-integration |
| Web-расширения | https://code.visualstudio.com/api/extension-guides/web-extensions |
| Расширение manifest | https://code.visualstudio.com/api/references/extension-manifest |
| Судьба глобальных PAT | https://devblogs.microsoft.com/devops/retirement-of-global-personal-access-tokens-in-azure-devops/ |

Известное расхождение: страница публикации VS Code называет дату вывода глобальных PAT 1 декабря 2026, блог Azure DevOps — 27 января 2027. Не полагайтесь на PAT: для Marketplace используйте Trusted Publishing (OIDC) или Microsoft Entra ID; при планировании оставляйте запас.
