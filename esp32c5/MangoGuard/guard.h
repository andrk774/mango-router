#pragma once
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <inttypes.h>
#ifdef ARDUINO
#include <mbedtls/md.h>
#else
#include <openssl/hmac.h>
#endif

namespace guard {
constexpr uint32_t interval = 30;
constexpr int weak = -75;
constexpr size_t capacity = 12;
struct Config {
  char ssid[33], pass[64], address[16], id[25];
  uint8_t key[32];
};

inline bool plain(const char *s, size_t size, size_t minimum) {
  size_t n = strnlen(s, size);
  if (n < minimum || n == size) return false;
  for (size_t i = 0; i < n; ++i)
    if ((uint8_t)s[i] < 32 || (uint8_t)s[i] == 127) return false;
  return true;
}
inline bool validID(const char *s) {
  if (!plain(s, 25, 1)) return false;
  for (; *s; ++s)
    if (!((*s >= 'a' && *s <= 'z') || (*s >= 'A' && *s <= 'Z') ||
          (*s >= '0' && *s <= '9') || *s == '-' || *s == '_')) return false;
  return true;
}
// Accept canonical RFC1918 IPv4 only. Do not accept a hostname, port or path.
inline bool lanAddress(const char *s) {
  if (!plain(s, 16, 7)) return false;
  int parts[4] = {};
  for (unsigned i = 0; i < 4; ++i) {
    if (*s < '0' || *s > '9') return false;
    if (*s == '0' && s[1] >= '0' && s[1] <= '9') return false;
    while (*s >= '0' && *s <= '9') {
      parts[i] = 10 * parts[i] + *s++ - '0';
      if (parts[i] > 255) return false;
    }
    if (i < 3 && *s++ != '.') return false;
  }
  return !*s && (parts[0] == 10 || (parts[0] == 192 && parts[1] == 168) ||
                  (parts[0] == 172 && parts[1] >= 16 && parts[1] <= 31));
}
inline bool valid(const Config &c) {
  return plain(c.ssid, sizeof c.ssid, 1) && plain(c.pass, sizeof c.pass, 8)
         && lanAddress(c.address) && validID(c.id);
}
inline bool decodeKey(const char *s, uint8_t *key) {
  if (strlen(s) != 64) return false;
  for (unsigned i = 0; i < 64; ++i) {
    char c = s[i];
    int n = c >= 'a' && c <= 'f' ? c - 'a' + 10 :
            c >= 'A' && c <= 'F' ? c - 'A' + 10 :
            c >= '0' && c <= '9' ? c - '0' : -1;
    if (n < 0) return false;
    if (i % 2) key[i/2] |= n;
    else key[i/2] = n << 4;
  }
  return true;
}
inline void hexEncode(const uint8_t *data, size_t n, char *out) {
  const char alphabet[] = "0123456789abcdef";
  for (size_t i = 0; i < n; ++i) {
    out[2*i] = alphabet[data[i] >> 4];
    out[2*i + 1] = alphabet[data[i] & 15];
  }
  out[2*n] = 0;
}
inline bool sign(const uint8_t *key, const char *message, char out[65]) {
  uint8_t bytes[32];
  const auto *input = (const uint8_t *)message;
#ifdef ARDUINO
  const mbedtls_md_info_t *md = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  if (!md || mbedtls_md_hmac(md, key, 32, input, strlen(message), bytes)) return false;
#else
  unsigned len = 0;
  if (!HMAC(EVP_sha256(), key, 32, input, strlen(message), bytes, &len) || len != 32) return false;
#endif
  hexEncode(bytes, sizeof bytes, out);
  return true;
}
inline bool checkReply(const uint8_t *key, const char *signature, const char *reply, size_t len) {
  char message[68], expected[65];
  if (len != 64 || snprintf(message, sizeof message, "ok:%s", signature) != 67 ||
      !sign(key, message, expected)) return false;
  volatile unsigned diff = 0;
  for (size_t i = 0; i < 64; ++i) diff = diff | (expected[i] ^ reply[i]);
  return diff == 0;
}

struct Sample {
  uint32_t uptime, drops;
  int rssi, channel;
  bool linked() const { return rssi >= -127 && rssi <= 0 && channel >= 1 && channel <= 196; }
};
inline bool encode(char (&body)[513], const char *id, int64_t utc, const char *boot,
                   uint32_t seq, const Sample &s) {
  if (!seq || !s.linked() || !validID(id) || strlen(boot) != 16 ||
      strspn(boot, "0123456789abcdef") != 16 || utc < 1704067200LL) return false;
  int n = snprintf(body, sizeof body,
    "{\"v\":1,\"id\":\"%s\",\"ts\":%" PRId64 ",\"boot\":\"%s\",\"seq\":%" PRIu32
    ",\"rssi\":%d,\"ch\":%d,\"drops\":%" PRIu32 ",\"uptime\":%" PRIu32 "}",
    id, utc, boot, seq, s.rssi, s.channel, s.drops, s.uptime);
  return n > 0 && n <= 512;
}

enum class State { Offline, NeedTime, WrongLAN, NoReceipt, Confirmed };
struct Entry { Sample sample; State state; };
struct Journal {
  Entry rows[capacity]{};
  size_t first = 0, size = 0;
  uint32_t weakCount = 0, missingReceipts = 0, confirmed = 0;
  void push(Sample sample, State result) {
    if (sample.linked() && sample.rssi <= weak) ++weakCount;
    if (result == State::NoReceipt) ++missingReceipts;
    if (result == State::Confirmed) ++confirmed;
    rows[(first + size) % capacity] = {sample, result};
    if (size == capacity) first = (first + 1) % capacity;
    else ++size;
  }
  const Entry &at(size_t i) const { return rows[(first + i) % capacity]; }
};
}
