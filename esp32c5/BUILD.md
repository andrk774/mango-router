# Сборка и проверка ESP32-C5

Сборка выполнена для esp32:esp32:esp32c5 с CDCOnBoot=cdc, FlashMode=dio, FlashSize=4M по умолчанию, стандартной разметкой разделов и частотой флеш-памяти 80 МГц. Для воспроизведения используйте каталог esp32c5 или корень распакованного ZIP. Требуются Python 3.10+, Arduino CLI 1.3.1, g++ с поддержкой C++17, libssl-dev и стандартные инструменты Linux.

    arduino-cli core update-index --additional-urls https://espressif.github.io/arduino-esp32/package_esp32_index.json
    arduino-cli core install esp32:esp32@3.3.13 --additional-urls https://espressif.github.io/arduino-esp32/package_esp32_index.json
    arduino-cli compile -j 3 --fqbn esp32:esp32:esp32c5:CDCOnBoot=cdc,FlashMode=dio --output-dir /tmp/guard-build MangoGuard
    g++ -std=c++17 -O2 -Wall -Wextra -Werror -fsanitize=undefined tests/contract.cpp -o /tmp/mango-c5-contract -lcrypto
    /tmp/mango-c5-contract
    python3 -B tests/test_provision.py
    python3 -B package.py /tmp/guard-build /tmp/Mango-WiFi-Guard-ESP32-C5.zip

В облачной сборке использовались только пакеты архитектуры C5 из официального индекса. Полная установка через core install может потребовать больше свободного места. Конкретный набор Linux x86-64 зафиксирован ниже.

| Компонент | SHA-256 архива |
|---|---|
| Arduino CLI 1.3.1 Linux 64bit | 376428d7d45be640c00812a71612e1742edc2f5f9ee3742a2d6da7870e079588 |
| esp32-core-3.3.13.zip | 291aad293e0b3e94a02de0df17f0fbd8c37e79d6c1312c8b33873155f279ba5c |
| esp32c5-libs-3.3.13.zip | ecd828ca350e13bcd36d8648d2a3fbcbdbf91d8033de1105e860f8b07afbd1dc |
| riscv32-esp-elf-14.4.0_20261030-x86_64-linux-gnu.tar.gz | 704a4b1e3c3c5c027105ed4846694d417ab32ea67e0d5a82350bb461662f1569 |
| esptool-v5.3.1-linux-amd64.tar.gz | e9cc641f8e4a0b644b52836d7a6b59f3c6d3261213c5ccc41f8f3c3035d06aa4 |

SDK использует ESP-IDF v5.5.6-436-ga45de8ccca1. Для проверки частей можно вызвать esptool v5.3.1.

    python3 -m esptool --chip esp32c5 image-info /tmp/guard-build/MangoGuard.ino.bootloader.bin
    python3 -m esptool --chip esp32c5 image-info /tmp/guard-build/MangoGuard.ino.bin

Ожидаются ESP32-C5, chip ID 23, DIO 4 MB 80 MHz и действительные контрольные суммы. В полном образе размером 4194304 байта загрузчик размещён по 0x2000, разделы по 0x8000, приложение по 0x10000. Команда package.py сверяет состав, подписи формата и SHA-256 образов, проверяет пустую область NVS, формирует layout.json и SHA256SUMS.txt, перечитывает ZIP. Абсолютный путь сборки и метаданные ELF могут влиять на двоичные контрольные суммы. Воспроизводится конфигурация, побайтовая идентичность между разными машинами не гарантирована.

В тесте контракта используется синтетический ключ из байтов 0, 1, …, 31. Ключ и образец из тестов не предназначены для установки на плату. В сборку датчика исполняемые тесты не включены. Хостовый тест HMAC использует OpenSSL. На плате тот же протокол собирается с Mbed TLS. Для приёмочных испытаний на железе после настройки проверьте подтверждение в журнале и панели, отдельные подключения к домашним SSID на 2,4 и 5 ГГц, затем восстановление после штатного перезапуска собственной тестовой точки без отключения питания датчика.
