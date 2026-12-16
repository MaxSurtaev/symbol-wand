# Внесение изменений

Правила для людей и ИИ-агентов, которые правят документы, конфигурацию и README Symbol Wand.

Что можно и что запрещено на текущем этапе — в [`AGINTS.md`](AGINTS.md). Здесь это не повторяется: только порядок правки, требования к тексту и требования к будущей реализации. Если правило уже записано в `AGINTS.md`, даётся ссылка, а не пересказ.

## 1. Порядок правки

Пять шагов, у каждого — критерий выхода. Если шаг не применим, так и напишите в ответе, а не пропускайте молча.

1. **Найдите место.** Один вопрос — один документ. Если хватает раздела в существующем файле, правьте раздел.
   *Критерий:* не появилось нового файла без отдельной темы.

2. **Сверьтесь с `AGINTS.md`.** Назовите пункт, который покрывает правку: инвариант I1–I10, раздел о терминах, стиле или конфигурации. Если правило новое — предложите его отдельно, не вводите его походя внутри другой правки.
   *Критерий:* назван конкретный пункт `AGINTS.md` либо сформулировано предложение добавить новый.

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
| Называйте новую запись идентификатором, понятным без символа: `arrow-right`, `zero-width-space`. | Не вводите имена вида `char-1`, `rule2`, `new-record`. |
| Ссылайтесь на записи и профили по идентификатору. | Не вставляйте в документ сам символ, его код или диапазон — это данные конфигурации. |
| Описывайте поведение словами: «стрелка», «кавычка», «невидимый пробел». | Не заменяйте описание таблицей символов, скопированной из `config/`. |
| Проверяйте, что упомянутый идентификатор есть в [`config/symbol-wand.default.json`](config/symbol-wand.default.json). | Не ссылайтесь на запись, которой нет в конфигурации. |
| Называйте команды в формате `Symbol Wand: …`, как в `README.md`. | Не придумывайте второе имя для уже заявленной команды. |
| Пишите про требование, у которого есть признак этапа: «сейчас» или «при реализации». | Не подавайте цель как текущее состояние. |
| Сохраняйте чужие формулировки, если смысл верен; правьте точечно. | Не переписывайте документ «под себя» и не удаляйте пользовательские файлы. |
| Если термин отсутствует в `AGINTS.md` — предложите его добавить туда. | Не вводите новый термин в одном документе, оставляя остальные с другим. |

Язык документов, термины и оформление — по разделу 3 и 6 `AGINTS.md`; здесь они не дублируются.

## 3. Требования к будущей реализации

Это цели, к которым должны приводить проектные решения, а не описание текущего кода: кода в репозитории нет. На этапе проектирования требования учитываются в `docs/`, а не реализуются. Колонка «этап» показывает, когда требование становится проверяемым.

| Тема | Требование | Этап | Как проверить |
| --- | --- | --- | --- |
| Активация | `engines.vscode` не ниже 1.74; неявные события из `contributes` не дублируются; `*` не используется; для фоновой инспекции после старта явно объявляется `onStartupFinished` | при реализации | Манифест: нет `*`, `activationEvents` содержит только обоснованные явные события (`onStartupFinished` для инспекции); `Developer: Show Running Extensions` показывает активацию по нужному событию |
| Активация | `activate()` только регистрирует команды, провайдеров и подписки; сеть, обход воркспейса и запуск процессов — в обработчике события; `deactivate()` возвращает Promise при асинхронной очистке | при реализации | Правка `activate()` не добавляет ввод-вывод; отключение расширения не оставляет ресурсов |
| Сборка и старт | Один бандл (`esbuild`, `external: vscode`); проверка типов отдельным шагом; `vscode:prepublish` и production-минификация; в `.vscodeignore` исключены `node_modules`, исходники, SVG-исходники и промежуточный вывод | при реализации | `vsce ls` не содержит `node_modules`, исходников и SVG; установка из `.vsix` в чистом профиле |
| Сборка и старт | Время активации измеряется, а не оценивается: `Developer: Startup Performance`, `code --prof-startup`, `Start Extension Bisect` | при реализации | Отчёт замера приложен к правке, меняющей активацию |
| Тестирование | Автотесты через `@vscode/test-cli` и `@vscode/test-electron` (Mocha) в Extension Development Host; модульные тесты отдельно от кода расширения; чистый профиль `--profile-temp` и отключение других расширений `--disable-extensions`; отдельные прогоны trusted/untrusted workspace; web-тесты через `@vscode/test-web` | при реализации | Автотесты покрывают приёмочные сценарии; тесты доверия запускаются раздельно; тесты проходят в чистом профиле |
| CI | CI запускает проверку типов, сборку, линтер/форматтер (если настроены), автотесты и `@vscode/vsce`-пакет на Windows, macOS и Linux; публикация — только по тегу после успешных тестов | при реализации | Конфигурация CI в репозитории; зелёный прогон на трёх ОС; артефакт `.vsix` |
| UI | Сначала нативные поверхности: `Diagnostics`, `CodeAction`, Quick Pick, дерево, строка состояния; уведомления только по необходимости, для повторяющихся — действие «Больше не показывать»; настройки — нативная страница Settings с описаниями и значениями по умолчанию; вебвью — только если нативного API действительно нет | при реализации | Проверка по UX Guidelines: находки видны в «Проблемах», Quick Pick и строке состояния; нет собственной страницы настроек и уведомлений на каждую находку |
| Вебвью | Состояние через `setState`/`getState`, а не `retainContextWhenHidden`; ресурсы через `asWebviewUri`; обмен с расширением сообщениями | при реализации | Панель переживает скрытие и перезапуск без потери состояния; в HTML нет ручных путей к ресурсам |
| Доступность | Контраст, ARIA-метки, работа только с клавиатуры, реакция на `vscode-using-screen-reader` и `vscode-reduce-motion`; цвета только из переменных темы | при реализации | Прогон в режиме высокой контрастности и скринридером |
| Локализация | Строки через `vscode.l10n` и `package.nls.json`; файлы переводов для обоих языков; `vscode-nls` не используется; в MVP поддерживаются русский и английский языки; описание `capabilities.untrustedWorkspaces` локализуется | при реализации | Все видимые строки находятся в `package.nls.*` и `l10n/bundle.l10n.*`, ключи обоих языков совпадают |
| Безопасность и Workspace Trust | `capabilities.untrustedWorkspaces` объявлен как `limited` с локализованным `description`; настройки, влияющие на чтение файлов и замену, перечислены в `restrictedConfigurations` точными идентификаторами: `symbolWand.configFile`, `symbolWand.profile`, `symbolWand.records.enabled`, `symbolWand.records.disabled`, `symbolWand.severityOverrides`, `symbolWand.replace.defaultScope`, `symbolWand.replace.preview`, `symbolWand.replace.reportUntouched`, `symbolWand.files.maxSizeKb`, `symbolWand.files.exclude`, `symbolWand.files.scanVisibleOnly`; опасные действия закрыты проверкой `workspace.isTrusted` в коде, а не только `when`-условием `isWorkspaceTrusted` | при реализации | Проверка в недоверенной папке: инспекция работает по пользовательским настройкам, замена и запись workspace-настроек недоступны и не выполняются |
| Безопасность | Расширение не исполняет код из воркспейса, не собирает команды оболочки из непроверенных путей и настроек; секреты — только в `SecretStorage` | при реализации | Поиск по коду: нет запуска внешних файлов проекта, токенов в настройках и `globalState` |
| Вебвью и безопасность | Политика `default-src 'none'`; скрипты и стили — внешние файлы через `webview.cspSource`; nonce только при невозможности вынести код; `localResourceRoots` сужен; `enableScripts` только при необходимости; пользовательские данные в HTML экранируются | при реализации | Проверка HTML панели: нет inline-скриптов и широких корней ресурсов |
| Данные | В MVP телеметрия не собирается, сетевые запросы и отправка содержимого файлов отсутствуют; если телеметрия появится — уважать `env.isTelemetryEnabled` и `onDidChangeTelemetryEnabled`, не полагаться только на `telemetry.telemetryLevel`, не собирать PII и описать сбор в настройках и описании; пользовательская настройка телеметрии помечается тегами `telemetry` и `usesOnlineServices` | при реализации | Поиск по коду не находит сетевых запросов; при выключенной телеметрии редактора не отправляется ничего |
| Remote и web | `extensionKind: ["workspace"]`; для web-хоста есть отдельная точка входа `browser`; общий код не использует Node.js API (`fs`, `path`, `process`, `child_process`) и Electron-модули; файлы и конфигурация читаются через `vscode.workspace.fs` и `vscode.Uri`, без `extensionPath`/`fsPath`; обмен с вебвью — сообщениями, без localhost | при реализации | Прогон в Remote-SSH/Codespaces и браузерном редакторе; web-тесты через `@vscode/test-web`; поиск по коду не находит запрещённых импортов и путей |
| Публикация | Пакет собирается `@vscode/vsce` с `vscode:prepublish` и production-минификацией; версии только `major.minor.patch`, без semver-суффиксов; pre-release отличается номером версии (чётный/нечётный minor); иконка — PNG не меньше 128×128; ключевых слов не больше 30; в публикуемом пакете и README/CHANGELOG нет SVG; перед публикацией есть `README.md`, `LICENSE`, `CHANGELOG.md`, `SUPPORT.md` и поля манифеста `publisher`, `displayName`, `description`, `license`, `repository`, `bugs`, `homepage`, `categories` | при реализации | `vsce package` проходит; `vsce ls` не содержит лишних файлов и SVG; установка `.vsix` в чистом профиле |
| Публикация | Публикация идёт в оба реестра: Marketplace и Open VSX (`ovsx`); для Marketplace — Trusted Publishing (OIDC) или Microsoft Entra ID вместо глобального PAT; секреты только в секретах CI | при реализации | Расширение находится в обоих реестрах; токены не хранятся в репозитории; публикация запускается после успешных тестов по тегу |

Если требование нельзя проверить на текущем этапе, оно остаётся в таблице с меткой «при реализации» и не превращается в утверждение о готовности.

## 4. Чек-лист перед завершением правки

| Проверка | Это ошибка, если… |
| --- | --- |
| Границы этапа | появился файл кода, манифеста, тестов или сборки (см. `AGINTS.md`, раздел 1) |
| Инварианты | новая формулировка противоречит I1–I10 |
| Термины | введён термин, которого нет в `AGINTS.md`, или одно понятие названо двумя способами |
| Данные | в документе появились символы, кодовые точки или диапазоны вместо идентификаторов |
| Ссылки | упомянут идентификатор, которого нет в конфигурации, или ссылка ведёт на несуществующий файл |
| Индексы | новый документ не добавлен в `README.md` и `docs/README.md` |
| Источники | техническое утверждение не имеет ссылки из раздела 5 и не помечено как непроверенное |
| Этап | требование подано как выполненное, хотя помечено «при реализации» |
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
| UX Guidelines, вебвью | https://code.visualstudio.com/api/ux-guidelines/webviews |
| Состояние вебвью, CSP, `asWebviewUri` | https://code.visualstudio.com/api/extension-guides/webview |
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
