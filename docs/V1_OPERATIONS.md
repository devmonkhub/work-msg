# Размещение и интерфейсы work-msg 1.0

## Размещение

Предусмотрен один экземпляр Fastify с SQLite и отдельным каталогом вложений. Reverse proxy обслуживает собранный клиент и проксирует `/api/v1/`, `/socket.io/` и служебные `/health/` на Fastify. Для `/socket.io/` нужны WebSocket Upgrade и HTTP long polling. Клиент в рабочей сборке по умолчанию использует origin страницы. Для пакетных загрузок лимит тела запроса на прокси должен пропускать до 101 МиБ. Fastify принимает до двух параллельных загрузок на экземпляр и отвечает `503` с `Retry-After` при занятости. Лимиты и потребление памяти нужно подтвердить на целевом хосте. Все адреса приложения и медиасервера должны быть доступны через WireGuard.

Для рабочего запуска требуются `NODE_ENV=production`, `CLIENT_ORIGIN=https://…`, отдельный секрет `SESSION_SECRET`, параметры Keycloak, абсолютный `DATABASE_PATH` и абсолютный `ATTACHMENT_DIRECTORY` на постоянном носителе. У пользователя процесса должны быть права записи в эти каталоги. SQLite, её журналы и файлы хранятся вне каталога выкладываемого релиза.

- `GET /health/live` проверяет доступность процесса.
- `GET /health/ready` проверяет чтение SQLite и возможность создать, записать и удалить пробный файл в каталоге вложений. При сбое возвращается `503` с указанием зависимости. В production каталог должен существовать до запуска. Готовность Keycloak и SFU проверяется отдельно.
- При обновлении штатный менеджер сервисов останавливает старый экземпляр, запускает новый с теми же путями. Миграции применяются при старте. При проблеме с данными ответственный оператор использует принятую процедуру восстановления. Вложения и БД согласуются по одному моменту времени.
- В диагностику передавайте время, ID запроса и код ошибки. Для proxy исключите строку запроса OIDC callback из журналов и не журналируйте Cookie, Authorization или тела запросов.

## Вход и прекращение доступа

Создайте отдельный confidential-клиент в согласованном realm. Включите Authorization Code с PKCE S256. Redirect URI указывается точно как `<CLIENT_ORIGIN>/api/v1/auth/callback`. Настройте выдачу `preferred_username`, `name` и массива `groups` в ID token. Значение `KEYCLOAK_ALLOWED_GROUP` сравнивается с одним из элементов массива, включая начальный слеш, если mapper выдаёт полный путь. Корпоративный сотрудник появляется в списке мессенджера после первого успешного входа. Привязка на основе issuer и subject сохраняется при смене имени и логина. При конфликте с существующим логином требуется явное решение о переносе. [Документация Keycloak](https://www.keycloak.org/securing-apps/oidc-layers)

Сессия мессенджера действует 12 часов. Выход отзывает её в БД и закрывает вкладки с той же cookie. В Keycloak задайте Backchannel Logout URL `<CLIENT_ORIGIN>/api/v1/auth/backchannel-logout` и включите Backchannel Logout Session Required. При корпоративной блокировке процесс администрирования должен завершать активные сессии сотрудника в Keycloak. Мессенджер проверяет подпись уведомления и отзывает совпадающие сессии при его получении. Удаление из разрешённой группы проверяется при следующем входе. Для немедленного прекращения доступа при изменении группы также завершите активные сессии. Проверьте этот порядок на корпоративном стенде. [Документация Keycloak](https://www.keycloak.org/docs/latest/server_admin/)

При обновлении до миграции 010 действующие корпоративные сессии отзываются один раз. Сотрудники повторно входят, чтобы привязать сессию к Keycloak. Для оперативной блокировки администратор на хосте может выполнить из `server` команду `node dist/cli/user-access.js disable <user-id>`. Снятие локальной блокировки выполняется командой `node dist/cli/user-access.js enable <user-id>`. Активные Socket.IO-соединения проверяются при каждой команде и каждые 30 секунд. Источник каталога до первого входа требует согласования.

## Ссылки и API

Ссылка на беседу имеет вид `/?chat=<conversation-uuid>`. Корпоративный вход сохраняет ID из ссылки. Приложение может открыть беседу, если она есть в списке доступных пользователю.

| HTTP | Назначение |
| --- | --- |
| `GET /api/v1/auth/mode`, `GET /api/v1/auth/login`, `GET /api/v1/auth/callback` | Режим входа и обмен с Keycloak |
| `GET /api/v1/me`, `DELETE /api/v1/session` | Текущий пользователь и выход |
| `GET /api/v1/users` | Доступные сотрудники |
| `GET /api/v1/conversations`, `GET /api/v1/conversations/:id` | Список и состояние беседы |
| `POST /api/v1/conversations/direct`, `POST /api/v1/conversations/group` | Создание бесед |
| `PATCH /api/v1/conversations/:id`, `PATCH /api/v1/conversations/:id/owner` | Настройки группы и передача владения |
| `POST /api/v1/conversations/:id/members`, `DELETE /api/v1/conversations/:id/members/:userId`, `POST /api/v1/conversations/:id/leave` | Состав группы |
| `GET /api/v1/conversations/:id/messages` | История с `beforeSequence` или `afterSequence` и `limit` |
| `GET /api/v1/conversations/:id/messages/search` | Поиск с `query`, `beforeSequence` и `limit`, от новых к старым |
| `POST /api/v1/conversations/:id/messages` | Отправка с постоянным `clientMessageId` |
| `PATCH /api/v1/messages/:id`, `DELETE /api/v1/messages/:id` | Изменение и удаление своих сообщений |
| `POST /api/v1/messages/:id/reactions`, `POST /api/v1/messages/:id/pin`, `GET /api/v1/conversations/:id/messages/pinned` | Реакции и закрепления |
| `POST /api/v1/conversations/:id/read` | Позиция прочтения |
| `POST /api/v1/conversations/:id/attachments` | Тело `application/octet-stream`, параметры `name` и `clientMessageId` |
| `POST /api/v1/conversations/:id/attachment-batch` | Одно сообщение с подписью и до четырёх файлов. Тело `application/octet-stream` содержит длину JSON-манифеста (4 байта, big-endian), манифест (`clientMessageId`, `caption`, необязательный `replyToMessageId`, массив `files` с `name` и `size`) и байты файлов в том же порядке |
| `GET /api/v1/messages/:id/attachment` | Авторизованная выдача. `fileId` выбирает вложение, по умолчанию выдаётся первое. `preview=1` для PNG/JPEG |

Socket.IO использует ту же серверную сессию. Клиент отправляет `message:send` и получает подтверждение после записи. Сервер публикует `message:new`, `message:updated`, `conversation:updated`, `membership:updated`, `read:updated`, `presence:snapshot`, `presence:updated` и `session:ended`. После переподключения клиент сверяет состояние по HTTP.

Файл удалённого сообщения сразу недоступен для новых скачиваний. Очистка проверяет соответствие файлов активным записям БД при старте и раз в час. Файлы моложе 24 часов пропускаются, чтобы не мешать загрузкам. Допустимые форматы — PNG, JPEG, PDF, DOCX, XLSX и PPTX. Офисные документы выдаются только на скачивание.

## Медиатранспорт

Текущие вызовы используют WebRTC P2P для личного звонка и mesh для группы. Для изолированных клиентов нужен согласованный медиапуть через внутреннюю инфраструктуру. Вариант LiveKit SFU остаётся открытым до сетевой проверки и решения по отзыву доступа. В self-hosted LiveKit исключение участника само по себе оставляет в силе ранее выданные токены до их истечения. Для включения SFU требуется подтвердить, как исключённый участник будет лишён возможности повторного входа в актуальную комнату. [Жизненный цикл токенов LiveKit](https://docs.livekit.io/frontends/reference/tokens-grants/)
