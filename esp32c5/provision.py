#!/usr/bin/env python3
"""Configure a Mango Guard over a physical USB cable. No secrets in argv."""
import argparse
import getpass
import ipaddress
import re
import sys
import time
import warnings


def payload(ssid, password, address, device_id, key):
    def clean(value, lo, hi):
        return lo <= len(value.encode()) <= hi and all(ord(c) >= 32 and c != "\x7f" for c in value)

    if not clean(ssid, 1, 32) or not clean(password, 8, 63):
        raise ValueError("Используйте 1–32 байта для SSID и 8–63 для пароля.")
    try:
        ip = ipaddress.IPv4Address(address)
    except ipaddress.AddressValueError:
        raise ValueError("Нужен IPv4 роутера без порта, схемы и пути.") from None
    if not any(ip in ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")):
        raise ValueError("Допустим только частный адрес IPv4.")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,24}", device_id):
        raise ValueError("Проверьте идентификатор датчика.")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", key):
        raise ValueError("Нужен ключ из 64 шестнадцатеричных символов.")
    return ("\n".join((ssid, password, address, device_id, key)) + "\n").encode()


def wait_for(port, expected, show=False):
    end = time.monotonic() + 8
    while time.monotonic() < end:
        line = port.readline(240).strip()
        if line == expected:
            return
        if line in (b"MANGO_ERROR", b"MANGO_TIMEOUT"):
            raise ValueError("Датчик отклонил команду.")
        if show and re.fullmatch(rb"(?:running=|up=)[a-z0-9= _-]+", line):
            print(line.decode("ascii"))
    raise ValueError("Датчик не ответил. Проверьте USB-порт и повторите команду.")


def exchange(port, action, frame=None):
    port.write(b"\nMANGO?\n")
    wait_for(port, b"MANGO_GUARD_C5_V1")
    if action == "status":
        port.write(b"STATUS\n")
        wait_for(port, b"MANGO_END", show=True)
        return
    erase = action == "erase"
    port.write(b"ERASE\n" if erase else b"CONFIG\n")
    wait_for(port, b"MANGO_READY")
    port.write(b"CONFIRM_ERASE\n" if erase else frame)
    wait_for(port, b"MANGO_OK")


def main():
    import serial
    from serial.tools import list_ports

    parser = argparse.ArgumentParser(description="Mango Wi-Fi Guard · настройка по USB")
    parser.add_argument("--port", help="Например COM5 или /dev/ttyACM0")
    parser.add_argument("action", choices=("setup", "status", "erase"), nargs="?", default="setup")
    args = parser.parse_args()
    if not args.port:
        ports = list(list_ports.comports())
        for port in ports:
            print(port.device, port.description)
        if not ports:
            raise ValueError("Подключите ESP32-C5 кабелем данных к порту USB.")
        args.port = input("Порт датчика из списка: ").strip()
    data = None
    if args.action == "setup":
        if not sys.stdin.isatty():
            raise ValueError("Для скрытого ввода нужен интерактивный терминал.")
        warnings.simplefilter("error", getpass.GetPassWarning)
        ssid = input("Имя домашней сети Wi-Fi: ")
        address = input("IPv4 роутера в локальной сети: ").strip()
        device_id = input("Идентификатор датчика [guard1]: ").strip() or "guard1"
        data = payload(ssid, getpass.getpass("Пароль Wi-Fi: "), address, device_id,
                       getpass.getpass("Ключ датчика из Mango Router: ").strip())
    if args.action == "erase" and input("Удалить настройки датчика? Для подтверждения введите ERASE: ") != "ERASE":
        return
    # Native USB Serial/JTAG. Avoid pulsing DTR/RTS when inspecting a running board.
    with serial.Serial(port=None, baudrate=115200, timeout=0.5, write_timeout=3) as port:
        port.dtr = port.rts = False
        port.port = args.port
        port.open()
        port.reset_input_buffer()
        exchange(port, args.action, data)
    if args.action != "status":
        print("Готово. Датчик перезапускается.")


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, EOFError):
        sys.exit("Операция отменена.")
    except (ImportError, OSError, getpass.GetPassWarning):
        sys.exit("Нужны pyserial, интерактивный терминал и свободный последовательный порт.")
    except ValueError as error:
        sys.exit(str(error))
