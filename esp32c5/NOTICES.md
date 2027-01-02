# Сторонние компоненты Mango Wi-Fi Guard

Скетч и сценарии Mango находятся в этом каталоге. Их можно пересобрать с заменёнными библиотеками. Отладка изменений библиотек допускается в соответствии с их лицензиями. SDK и среда разработки доступны отдельно у авторов.

- [Arduino Core for ESP32 3.3.13](https://github.com/espressif/arduino-esp32/tree/3.3.13) © Arduino, Hristo Gochkov, Espressif Systems и другие авторы. Для пакета указана LGPL-2.1-or-later. Текст включён в [Arduino-LGPL-2.1.md](licenses/Arduino-LGPL-2.1.md). Для отдельных файлов действуют собственные заголовки, в частности для STA и Preferences применяется Apache-2.0. Скетч использует неизменённый выпуск Arduino Core. [Исходники этого выпуска](https://github.com/espressif/arduino-esp32/archive/refs/tags/3.3.13.zip).
- [ESP-IDF, ревизия a45de8ccca1](https://github.com/espressif/esp-idf/tree/a45de8ccca1) © Espressif Systems (Shanghai) Co., Ltd. [Apache-2.0](licenses/Apache-2.0.txt) с отдельными условиями компонентов. См. также [esp32-wifi-lib](https://github.com/espressif/esp32-wifi-lib) и [esp-phy-lib](https://github.com/espressif/esp-phy-lib).
- Mbed TLS © Arm Limited и авторы проекта. Используется вариант [Apache-2.0](licenses/Apache-2.0.txt). Код поставляет Espressif в составе SDK.
- FreeRTOS Kernel © Amazon.com, Inc. or its affiliates, contributors. [MIT](licenses/FreeRTOS-MIT.md).
- lwIP © 2001, 2002 Swedish Institute of Computer Science и другие авторы. [Уведомление об условиях](licenses/lwIP-COPYING.txt).
- Arduino CLI, esptool, OpenSSL для тестов и pyserial для настройки не входят в двоичный пакет. Устанавливаются отдельно.

Компоненты встроенного SDK имеют собственные условия. При дальнейшем распространении сохраняйте полные уведомления и сверяйте лицензии входящих в выбранную сборку компонентов.
