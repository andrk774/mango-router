# Mango Router 0.1.0 Preview

Одна локальная панель на русском языке для двух платформ. Проект не требует облака или аккаунта Mango. На физических роутерах этот выпуск ещё не испытан.

| Модель | Что собрано | Пределы этой версии |
|---|---|---|
| Xiaomi AX3600, R3600 | Полный sysupgrade-образ OpenWrt 25.12.7, целевой профиль `xiaomi_ax3600`, ядро Linux 6.12.122 | Для AX3600, уже работающего под совместимым OpenWrt. Не загружайте файл в штатную панель Xiaomi |
| Xiaomi Router 7000, RC06 | Экспериментальная программа `mango-be7000` для штатного Linux ARM64 | Только после локальной проверки. Только чтение. Образ AX3600 к этой модели не подходит |

Перед испытаниями прочтите [инструкцию AX3600](docs/AX3600.md) или [инструкцию BE7000](docs/BE7000.md).

## Как выглядит Mango Router

**[AX3600 · 50 снимков](docs/screenshots/ax3600/README.md)**　·　**[BE7000 · 32 снимка](docs/screenshots/be7000/README.md)**　·　[Перейти к разделу](docs/screenshots/README.md)

Все пять вкладок на компьютере и телефоне в светлой и тёмной темах. На снимках показана панель с демонстрационными данными. Нажмите на изображение, чтобы открыть его целиком.

| AX3600 · OpenWrt | BE7000 · только чтение |
|:---:|:---:|
| **[Обзор](docs/screenshots/ax3600/README.md#обзор)**<br>[<img src="docs/screenshots/ax3600/ax3600-home-desktop-light.png" width="420" alt="AX3600 · Обзор сети, компьютер, светлая тема">](docs/screenshots/ax3600/ax3600-home-desktop-light.png) | **[Обзор](docs/screenshots/be7000/README.md#обзор)**<br>[<img src="docs/screenshots/be7000/be7000-home-desktop-dark.png" width="420" alt="BE7000 · Обзор сети, компьютер, тёмная тема">](docs/screenshots/be7000/be7000-home-desktop-dark.png) |
| **[Устройства](docs/screenshots/ax3600/README.md#устройства)**<br>[<img src="docs/screenshots/ax3600/ax3600-clients-desktop-light.png" width="420" alt="AX3600 · Список устройств, компьютер, светлая тема">](docs/screenshots/ax3600/ax3600-clients-desktop-light.png) | **[Устройства](docs/screenshots/be7000/README.md#устройства)**<br>[<img src="docs/screenshots/be7000/be7000-clients-desktop-dark.png" width="420" alt="BE7000 · Список устройств, компьютер, тёмная тема">](docs/screenshots/be7000/be7000-clients-desktop-dark.png) |
| **[Wi-Fi](docs/screenshots/ax3600/README.md#wi-fi)**<br>[<img src="docs/screenshots/ax3600/ax3600-wifi-desktop-light.png" width="420" alt="AX3600 · Сети Wi-Fi, компьютер, светлая тема">](docs/screenshots/ax3600/ax3600-wifi-desktop-light.png) | **[Wi-Fi](docs/screenshots/be7000/README.md#wi-fi)**<br>[<img src="docs/screenshots/be7000/be7000-wifi-desktop-dark.png" width="420" alt="BE7000 · Управление через штатную панель Xiaomi, компьютер, тёмная тема">](docs/screenshots/be7000/be7000-wifi-desktop-dark.png) |
| **[Интернет и VPN](docs/screenshots/ax3600/README.md#интернет-и-vpn)**<br>[<img src="docs/screenshots/ax3600/ax3600-net-desktop-light.png" width="420" alt="AX3600 · Подключение и сетевые модули, компьютер, светлая тема">](docs/screenshots/ax3600/ax3600-net-desktop-light.png) | **[Интернет и VPN](docs/screenshots/be7000/README.md#интернет-и-vpn)**<br>[<img src="docs/screenshots/be7000/be7000-net-desktop-dark.png" width="420" alt="BE7000 · Маршрут IPv4 и счётчики трафика, компьютер, тёмная тема">](docs/screenshots/be7000/be7000-net-desktop-dark.png) |
| **[Система](docs/screenshots/ax3600/README.md#система)**<br>[<img src="docs/screenshots/ax3600/ax3600-system-desktop-light.png" width="420" alt="AX3600 · Сведения о роутере и обслуживание, компьютер, светлая тема">](docs/screenshots/ax3600/ax3600-system-desktop-light.png) | **[Система](docs/screenshots/be7000/README.md#система)**<br>[<img src="docs/screenshots/be7000/be7000-system-desktop-dark.png" width="420" alt="BE7000 · Сведения о системе в режиме чтения, компьютер, тёмная тема">](docs/screenshots/be7000/be7000-system-desktop-dark.png) |

### На телефоне · AX3600

| Карточка устройства | Настройка Wi-Fi | Диагностика и баланс |
|:---:|:---:|:---:|
| [<img src="docs/screenshots/ax3600/ax3600-clients-info-mobile-dark.png" width="235" alt="AX3600 · Карточка устройства, телефон, тёмная тема">](docs/screenshots/ax3600/ax3600-clients-info-mobile-dark.png) | [<img src="docs/screenshots/ax3600/ax3600-wifi-edit-mobile-light.png" width="235" alt="AX3600 · Изменение имени сети 5 ГГц, телефон, светлая тема">](docs/screenshots/ax3600/ax3600-wifi-edit-mobile-light.png) | [<img src="docs/screenshots/ax3600/ax3600-net-balance-mobile-dark.png" width="235" alt="AX3600 · Проверка с согласия владельца, телефон, тёмная тема">](docs/screenshots/ax3600/ax3600-net-balance-mobile-dark.png) |

[Гостевой доступ и продление](docs/screenshots/ax3600/README.md#wi-fi) · [Диагностика BE7000](docs/screenshots/be7000/README.md#интернет-и-vpn)

## Посмотреть панель без роутера

Скачайте `Mango-Router-Demo.html` и откройте сохранённый файл в браузере. Кнопки AX3600 и BE7000 переключают демонстрационный профиль. Демо не делает сетевых запросов к устройству. Смена параметров в демо действует до перезагрузки страницы или смены модели. Данные, названия клиентов и скорости вымышлены. В самой прошивке демонстрация открывается по `/mango/?demo=1`.

## Диагностика и гостевой доступ

Для диагностики откройте «Интернет → Проверить подключение». Чтение локальных сведений о балансе доступно на AX3600 с согласия владельца. В «Wi-Fi → Управлять доступом» для AX3600 можно выдать временный пароль на одну бронь, продлить срок или завершить проживание. Нужна предварительная настройка отдельной сети. [Инструкция и ограничения](docs/GUEST.md).

## Возможности

- «Обзор» показывает скорость по приращению байтов, память, время работы и среднюю нагрузку за одну минуту. Зелёный статус WAN или маршрута IPv4 означает состояние интерфейса или наличие маршрута. Это не тест доступности интернета.
- Текущий график хранится в памяти вкладки за 1, 5 или 15 минут. Интервал опроса 5 секунд. После паузы, сброса счётчиков или смены интерфейса панель начинает следующий участок графика заново. Аппаратное ускорение может влиять на показания.
- «Устройства» поддерживают поиск по имени, IP и MAC, выгрузку CSV и просмотр подробностей. DHCP не показывает все статические адреса и не подтверждает присутствие клиента в сети.
- На AX3600 доступны изменение SSID и пароля, включение и отключение точки доступа, запрет LAN → WAN для MAC с подтверждением в течение 90 секунд. Перед изменениями приложение повторно сверяет модель. Ключи не попадают в CSV и хранилище браузера.
- На AX3600 расширенные настройки открываются в установленных модулях LuCI. Точки входа включают WireGuard, PBR, резервирование WAN, SQM, Adblock Fast, статистику nlbwmon, пароль администратора, системные пакеты, резервное копирование и обновление. Нужны отдельная настройка модулей и при необходимости повторный вход в LuCI.
- Есть светлая и тёмная темы. Браузер хранит только предпочтение темы. Установка веб-приложения на AX3600 зависит от поддержки браузера и доверенного HTTPS. Service worker кэширует статические ресурсы. Управление требует связи с роутером.

## Устройство проекта

`web/` содержит общие HTML, CSS, JS, значки, шрифты и манифест PWA. Платформу выбирает локальный `platform.json`. На AX3600 панель использует штатные uHTTPd, ubus и rpcd. В `guest/` находится администраторский модуль rpcd для AX3600. В `overlay/` находятся настройки первого старта, фильтр firewall4, наблюдатель срока брони и ACL для методов Mango, rollback, revert и destroy. Она применяется к администраторам с правами записи на эту группу, в том числе к штатному root с `write '*'`. Гостевые права не добавляются.

`stock/` содержит надстройку на Go без сторонних модулей. `assets.go` встраивает ту же панель в бинарный файл. Сетевой API надстройки отдаёт только состояние по `GET /api/status` с временным Bearer-ключом. Новую систему управления доступом к самому роутеру программа не устанавливает.

## Сборка

Запускайте из корня исходников в Linux x86-64 в каталоге без пробелов. Нужны Python 3.10+, Go 1.23+, GNU Make, Bash, zstd, gawk, tar, curl, OpenSSL, стандартные сборочные зависимости [OpenWrt ImageBuilder](https://openwrt.org/docs/guide-user/additional-software/imagebuilder) и доступ к репозиториям OpenWrt. Сборка проходит от обычного пользователя. Системные ограничения на работу fakeroot могут приводить к ошибке сохранения владельца файлов при установке APK.

```sh
bash tools/build.sh demo
bash tools/build.sh stock
bash tools/build.sh ax3600
# Все три варианта
bash tools/build.sh all
```

Выходные файлы находятся в `out/`. В рабочем каталоге отдельная сборка с модулем гостевого доступа сохранена в `out/market-16/`. Сценарий загружает [ImageBuilder 25.12.7](https://downloads.openwrt.org/releases/25.12.7/targets/qualcommax/ipq807x/), сверяет зафиксированный SHA-256 и требует включённую проверку подписей пакетов. Внешний `IB_DIR` допустим только для уже проверенного распакованного комплекта. В этом случае загрузка и сверка архива пропускаются. Список дополнительных пакетов — `build/ax3600.packages`. Версии всех установленных пакетов записаны в `ax3600.manifest`. Репозитории и локальный ключ сборщика могут меняться. Совпадение двоичных файлов повторных сборок не гарантируется.

## Проверки

```sh
go test ./...
go vet ./...
# Для браузерных тестов требуется Python Playwright. Проверялось с 1.62.0.
python3 -m pip install playwright==1.62.0
export CHROMIUM=/usr/bin/chromium
python3 tests/ui.py
# Отдельный тест nftables для обычного пользователя с unshare
python3 tests/guest_nft.py
# Для проверок из готовых артефактов укажите локальные пути.
export QEMU=/usr/bin/qemu-aarch64-static
export IB_DIR=/path/to/openwrt-imagebuilder
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go test -exec "$QEMU" ./stock
python3 tests/stock_http.py
python3 tools/verify.py "$IB_DIR"
python3 tests/firmware_http.py
python3 tests/firmware_rpc.py
```

Проверка `firmware_rpc.py` требует Bubblewrap, статической сборки вспомогательной программы через cc и разрешённых пользовательских пространств имён Linux, использует временную конфигурацию, локальный веб-сервер и настоящий rpcd из образа. `stock_http.py` требует свободный порт 8787 на 127.0.0.1. В `tests/ui.py` ответы маршрутизаторов имитируются. Подробнее о границах проверок и программе испытаний см. [протокол](docs/TESTS.md).

## Компоненты

OpenWrt и установленные пакеты распространяются на условиях своих лицензий. Ссылки на исходники [OpenWrt](https://github.com/openwrt/openwrt/tree/v25.12.7), [LuCI](https://github.com/openwrt/luci/tree/openwrt-25.12), [Packages](https://github.com/openwrt/packages/tree/openwrt-25.12), [архив исходников](https://sources.openwrt.org/). Лицензии Manrope и Lucide приложены в `licenses/`. Сборка сообщества Mango не является официальным обновлением Xiaomi.
