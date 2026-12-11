# Запуск и эксплуатация backend

Это руководство описывает текущие механизмы репозитория. Оно не подтверждает
наличие внешних резервных копий, мониторинга доставки писем или бесконечный
запас памяти. Перед операцией сверяйте выбранное окружение, контейнер и базу.
Пользовательский прокси/VPN на Mac никогда не отключается ради проверки.

## Конфигурация

`.env` — локальный секретный файл, не часть Git. `.env.example` содержит
заполнители, которые нельзя использовать как рабочие пароли. Не публикуйте
`docker compose config`, полный `docker inspect`, `env` или `.env`: они могут
раскрыть действующие секреты.

| Переменные | Назначение |
| --- | --- |
| `NODE_ENV`, `PORT` | Режим приложения и порт Nest; production должен явно использовать `production` |
| `DATABASE_URL` | Prisma URL при локальном запуске Nest |
| `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_PASSWORD` | Параметры контейнера PostgreSQL; изменение env не меняет пароль уже существующей БД |
| `BERANKED_API_IMAGE` | Необязательное имя общего образа API/Studio; по умолчанию `behance-tags-saas-back-api`, не зависит от имени каталога клона |
| `DOCKER_DATABASE_URL` | Prisma URL для API/Studio внутри Compose, хост `postgres`; пароль URL-кодируется |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` | Очередь BullMQ; внутри Compose хост/порт переопределены на `redis:6379` |
| `JWT_SECRET` | Случайный секрет минимум 32 символа; смена делает старые токены недействительными |
| `CORS_ORIGINS` | Разрешённые HTTP(S) origin через запятую, без пути и credentials |
| `FRONTEND_URL` | Совместимый fallback для CORS, когда `CORS_ORIGINS` не задан |
| `TRUSTED_PROXIES` | Доверенные reverse proxy Express; по умолчанию loopback |
| `ADMIN_EMAILS` | Дополнительные административные email; действующий сервис также имеет основной allowlist |
| `ANALYTICS_EXCLUDED_EMAILS` | Аккаунты, исключённые из продуктовой воронки |
| `BULL_BOARD_USER`, `BULL_BOARD_PASSWORD` | Отдельный Basic Auth панели очередей; legacy fallback `ADMIN_USER`/`ADMIN_PASSWORD` |
| `STUDIO_HTPASSWD_FILE` | Абсолютный путь к внешнему htpasswd-файлу; не хранить в Git, защищать родительский каталог 0700 и разрешать чтение Nginx worker внутри bind mount |
| `PROXY_HOST`, `PROXY_PORT`, `PROXY_USERNAME`, `PROXY_PASSWORD` | Необязательный прокси только для браузерных запросов сканера |
| `PUPPETEER_EXECUTABLE_PATH` | Путь к Chrome; в production Dockerfile задан явно |
| `RESEND_API_KEY`, `RESEND_FROM` | Основной почтовый путь через Resend, нужен допустимый отправитель |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_SECURE` | SMTP fallback; secure=true или порт 465 включает TLS; Gmail имеет отдельный transport |
| `AUTH_DEBUG_CODES` | Явное логирование OTP только вне production; оставлять false |
| `ROBO_MERCHANT_LOGIN`, `ROBO_PASSWORD_1`, `ROBO_PASSWORD_2` | Платёжная ссылка и проверка Robokassa |
| `ROBO_IS_TEST`, `ROBO_TEST_PASSWORD_1`, `ROBO_TEST_PASSWORD_2` | Явный тестовый режим Robokassa и его отдельные пароли |
| `LAVA_SECRET_KEY`, `LAVA_WEBHOOK_LOGIN`, `LAVA_WEBHOOK_PASSWORD` | Создание Lava-счёта и аутентификация уведомлений |
| `LAVA_OFFER_ID_DAILY_FRESH`, `LAVA_OFFER_ID_PRO_STREAM`, `LAVA_OFFER_ID_500`, `LAVA_OFFER_ID_2000` | Offer ID продуктов Lava для USD/EUR |

По умолчанию CORS разрешает production-сайт. Вне production дополнительно
допускаются localhost/127.0.0.1 на портах 5173 и 4173. Это не разрешение
произвольных сайтов и не замена JWT. Ошибочный origin с путём/credentials
отклоняется при старте.

Платёжная ссылка Robokassa требует merchant login и обоих паролей выбранного
режима; Lava — API key, offer и обоих webhook credentials. Частичная
конфигурация отклоняется до выдачи рабочего счёта. Lava-запрос ограничен
15 секундами. Не проверяйте конфигурацию реальной покупкой клиента.

Resend пробуется первым, SMTP — если он не принял письмо. В production без
принятого письма регистрация/повторная отправка сообщают об ошибке. В development
отсутствие почты допускается для локальной работы; включённые отладочные коды
не должны попадать в production-логи.

## Локальная разработка

1. Установите Node.js 24, PostgreSQL и Redis. Создайте отдельную пустую БД и
   пользователя; не используйте production URL.
2. Создайте локальный `.env` по примеру и заполните актуальные значения.
3. Выполните `PUPPETEER_SKIP_DOWNLOAD=true npm ci` и `npx prisma generate`.
4. Для новой пустой БД выполните `npx prisma migrate deploy`. Используйте
   полную текущую историю, включая `20261207000000_auth_schema_baseline`.
5. Запустите `npm run start:dev`, проверьте `GET http://localhost:3000/health`.
   Для readiness должен быть доступен Redis и зарегистрирован worker.
6. Для живой проверки отдельно установите совместимый Chrome и задайте
   `PUPPETEER_EXECUTABLE_PATH`. Без него бизнес-API может работать, а задачи — нет.

Для Compose нужны все обязательные параметры `.env`, включая внешний htpasswd.
Порты базы, Redis, API и Studio привязаны к loopback. Наличие loopback в Compose
не заменяет проверку активных Nginx/firewall правил на сервере.

## База и миграции

Production возник до полноценного журнала Prisma. Поэтому Docker CMD сначала
запускает `scripts/apply-maintenance-migrations.cjs`, затем API. Скрипт применяет
только пять разрешённых добавочных миграций декабря: email плательщика,
результаты анализа, активность тегов, продуктовые события и auth baseline. Он использует
транзакцию/advisory lock, отдельную таблицу `_BeRankedMaintenanceMigration` и
контрольную сумму SQL. Изменять уже применённый SQL нельзя.

Новая миграция `20261207000000_auth_schema_baseline` дополняет историческую
цепочку полями подтверждения email и отсутствовавшими индексами. Для пустой
БД сначала выполняется вся текущая история через `prisma migrate deploy`.
Maintenance runner сверяет успешно применённые repair-записи в
`_prisma_migrations`, сравнивает checksum SQL, заполняет свой ledger и не
повторяет уже выполненные ALTER. Поиск ledger учитывает текущую схему/search path.
Несовпадение checksum останавливает запуск, а не переобозначает старую миграцию
как новую. Поэтому стандартный fresh bootstrap и последующий Docker CMD
согласованы. Не запускайте API на пустой схеме до применения миграций.

При первой установке на отдельном новом сервере сначала создаются приватный
`.env`/внешний htpasswd, защищённые overrides и resource policy, затем
PostgreSQL/Redis с новыми отдельными volumes. После ограниченной сборки
API-образа применяются миграции одноразовой командой образа к новой БД,
и только затем запускается обычный API с maintenance CMD. Не используйте
production volume для проверки этой процедуры.

Обычный `prisma migrate deploy` поверх legacy production без сверки истории
может попытаться повторить старые изменения. `prisma migrate reset`, `db push`,
удаление тома и повторная инициализация production не являются способом ремонта.
Новые изменения схемы требуют отдельного плана совместимости, резервной копии
и проверки восстановления. Ошибка maintenance-шага останавливает запуск API,
не маскируется успешной health-проверкой.

## CI/CD и deploy

Backend CI на Node 24 делает `npm ci`, полный аудит npm, Prisma generate,
Jest и сборку. Только успешный запуск основной ветки вызывает ограниченную
SSH-команду `deploy-beranked-backend` с закреплённым host key. Секрет
`SERVER_SSH_KEY` — отдельный deploy-ключ с forced command; не заменять его
неограниченным root-ключом.

На сервере root-owned wrapper установлен как
`/usr/local/bin/deploy-beranked-backend`, рабочая копия —
`/home/vladkharin/projects/behance-tags-saas-back`. Wrapper:

1. Берёт собственный и общий с frontend lock сборки.
2. Обновляет `master` только fast-forward.
3. Требует активный `background.slice` и `/etc/beranked/compose.resources.yml`.
4. Собирает образ legacy Docker builder с лимитами 640 MiB RAM, 896 MiB общего
   RAM+swap, 75% одного CPU и отключёнными core dump.
5. Пересоздаёт только API, Studio и технический Studio-proxy с `--no-deps`;
   БД и Redis не пересоздаются.
6. Проверяет локальный `/health` с ограничением времени и завершает deploy
   ошибкой при недоступности.

До обновления Compose обязательные переменные берутся из действующего
приватного окружения, без неявной ротации паролей. htpasswd хранится вне Git:
каталог 0700, файл 0644, чтобы Nginx worker внутри bind mount мог читать его.
Удаление старого файла/примеров из текущей ветки не удаляет их из истории Git
и не заменяет ротацию.

Существующий `COMPOSE_FILE` может включать hardened override. Ресурсный overlay
должен стоять последним; сохраните остальные файлы/настройки. Обычный deploy
не заменяет root-owned wrapper или системный resource policy автоматически.
Бэкенд не содержит автоматического отката образа после неуспешной readiness.
Для ручного отката нужен сохранённый предыдущий образ/commit и проверенная
совместимость схемы. Сборка неудачного нового образа сохраняет работающий API.

Не запускайте неограниченную production-сборку параллельно с deploy. Не
перезапускайте весь Docker daemon и не удаляйте volumes ради одной новой версии.

## Память и изоляция

Полная таблица и ограничения Docker 28 — в
[RESOURCE_POLICY](../deploy/RESOURCE_POLICY.md). На VPS около 3916 MiB RAM:
API ограничен 1536 MiB, PostgreSQL — 384 MiB, Redis — 128 MiB. Chrome и дочерние
процессы входят в лимит API. CraftHive, Studio, технический proxy и сборки
объединены в `background.slice` с 896 MiB RAM и 256 MiB swap. Это ограничивает
их суммарный пик и оставляет память основным сервисам/ОС.

Это не защита от любого падения: собственный слишком большой скан может
исчерпать лимит API; external I/O, диск, база, ошибки кода и host failure тоже
остаются возможными. Нужны restart policy и наблюдение. Docker metadata
недостаточно: проверяется реальный `memory.max`/`memory.swap.max` cgroup.

Безопасная агрегированная проверка на сервере:

```bash
python3 /etc/beranked/check-resources.py
docker stats --no-stream
```

Скрипт не печатает окружение. Он проверяет наличие обязательных контейнеров,
лимиты, swap, pool membership, host headroom, pressure и OOM. Новые фоновые
контейнеры/сборки должны иметь собственный лимит и входить в background pool.

## Диагностика

Начните с доступности сайта, API и серверного loopback; различайте проблему
маршрута Mac/прокси и фактическую неисправность на VPS. Не отключайте прокси/VPN.

```bash
curl --fail --silent --show-error --max-time 10 https://beranked.domcraft.digital/
curl --fail --silent --show-error --max-time 10 https://behance-api.domcraft.digital/health
# На VPS:
curl --fail --silent --show-error --max-time 6 http://127.0.0.1:3000/health
docker exec behance_api node scripts/operations-probe.cjs
```

`operations-probe.cjs` использует конфигурацию API внутри контейнера, не
показывает секреты, не создаёт пользовательские задачи и завершается по
watchdog. Exit code 0 — проверка пройдена, 1 — обнаружена проблема, 2 — сам
probe не смог выполниться. Публичный health проверяет БД, Redis, worker и паузу
очереди. Административный `/admin/operations` добавляет последние результаты
писем, failed/stuck задач. Stuck означает PENDING/PROCESSING дольше 20 минут.

Отдельный `scripts/scanner-smoke.cjs` делает живую read-only проверку Behance:
поиск `branding`, повторный поиск найденного positive-control проекта,
проверку публичных метаданных отдельного явно выбранного проекта. Передайте
`--metadata-project-url https://www.behance.net/gallery/ID/Public-Slug` с реальным
полным публичным URL; без аргумента скрипт завершается до сетевых запросов.
Метаданные читаются из обычной gallery-страницы, отдельно от поискового
positive control. Голый ID не используется для угадывания slug. HTTP 401/403/429
останавливает повторы текущего smoke. Скрипт не создаёт Nest-приложение, Prisma
клиент или BullMQ job и не списывает клиентские проверки. Его запускают
отдельным одноразовым контейнером текущего API-образа с прежней proxy-env,
жёсткими RAM/swap/CPU/PID лимитами, `--init` и внешним ограничением времени.
Не запускайте smoke через задачи/баланс реального клиента. Smoke доказывает
доступность выбранного запроса в момент запуска, не все возможные проекты.

Импорт и анализ обновляют публичные metadata/stats из scoped sidebar gallery.
Canonical и текущий gallery ID должны совпадать; собственный H1, project modules
и единственная native-tag группа обязательны. Ссылки внутри авторских модулей,
инструменты, creative fields и похожие проекты не считаются Project Tags.
Опциональные счётчики читаются только из однозначных групп sidebar с точным
целым `title`; отсутствующие, локализованные или неоднозначные значения
сохраняют прежние stats. После gallery-навигации анализ открывает обычный поиск
и получает свежий bcp той же сессии. Metadata GraphQL с integer project ID
больше не вызывается; opaque ID не угадывается, account cookies не копируются.

Доверенный внутренний вызов `queueImportCase(url, ownerId, undefined,
{replaceNativeSelectionOnSuccess:true, expectedNativeTags:[...]})` может
подготовить замер ровно текущих native tags без объединения со старым набором.
HTTP DTO эту опцию не принимает. До подтверждения всех поисковых результатов
ProjectTag flags не меняются. При успехе flags, onChart, позиции, история и
списание коммитятся одной транзакцией; старая история не удаляется. Изменение
ожидаемого набора останавливает задачу. Исходный BullMQ timestamp служит
стабильной границей результата и child job ID: replay уже выполненного импорта
не запускает повторное списание. Обычный reimport сохраняет прежнюю семантику.

При FAILED изучите `analysisError`, недавние краткие логи API/Chrome и
сетевую доступность; при `>100` убедитесь, что анализ успешно завершён. Если
очередь потеряна при рестарте Redis, startup-сверка переводит оставшийся без
живой задачи busy-проект в FAILED, чтобы его можно было повторить. Не ставьте
задачу повторно, пока предыдущая ещё активна.

Для 401 сверяйте текущий `/auth/me`, срок JWT и подтверждение email; 403 admin
требует серверного allowlist. Для оплаты сверяйте ID заказа, owner ID, сумму,
валюту, статус и проверенное уведомление. Не исправляйте получателя по email
плательщика и не начисляйте второй раз на основании браузерного скриншота.

## Резервное копирование и восстановление

Основная долговременная ценность — PostgreSQL. В репозитории нет настроенного
автоматического off-host backup/retention. Docker volume не является резервной
копией. Redis в базовом Compose без отдельного постоянного volume; очередь не
должна считаться резервной копией отчётов. Фактическую инфраструктуру backup
нужно проверять отдельно.

Пример логического снимка PG на сервере в заранее созданный защищённый каталог
(путь заменяется оператором; архив содержит персональные данные):

```bash
umask 077
docker exec behance_postgres sh -c 'exec pg_dump --username="$POSTGRES_USER" --dbname="$POSTGRES_DB" --format=custom' > /secure/backup/beranked.dump
```

Сначала проверьте exit code и размер файла. `pg_restore --list` проверяет
читаемость каталога, но не полноценное восстановление. Сохраните совместимые
commit/image ID, приватную конфигурацию и htpasswd отдельным защищённым backup;
переносите копии за пределы VPS с шифрованием, ограничением доступа и сроком
хранения. Проверяйте успешность backup, а не только наличие cron.

Восстановление сначала проверяется в новой изолированной PostgreSQL 15 с пустой
БД, отдельным volume и без подключения production API/worker/webhook:

```bash
# beranked_restore_check — заранее созданный отдельный тестовый контейнер.
docker exec -i beranked_restore_check sh -c 'exec pg_restore --exit-on-error --no-owner --no-acl --username="$POSTGRES_USER" --dbname="$POSTGRES_DB"' < /secure/backup/beranked.dump
```

Затем проверьте схему, maintenance ledger, количество записей и связи
User→Project→History / Payment→User. Не включайте расписание, письма и реальные
платёжные callback в восстановленной копии. Для реального аварийного возврата
нужны согласованная точка восстановления, остановка конкурирующих записей,
план переключения и проверка отсутствия повторных начислений. Пробный restore
не должен перезаписывать живую базу. Успешная проверка восстановления, RPO/RTO
и дата последней off-host копии фиксируются отдельным эксплуатационным отчётом.
