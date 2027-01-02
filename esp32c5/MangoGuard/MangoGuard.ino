// Mango Wi-Fi Guard for ESP32-C5. A single station on the owner's network.
#include <Arduino.h>
#include <Preferences.h>
#include <WiFi.h>
#include <atomic>
#include <esp_http_client.h>
#include <esp_random.h>
#include <esp_sntp.h>
#include <esp_timer.h>
#include <esp_wifi.h>
#include <mbedtls/platform_util.h>
#include "guard.h"

#if !CONFIG_IDF_TARGET_ESP32C5
#error Select ESP32-C5 Dev Module.
#endif

static guard::Config config{}, candidate{};
static guard::Journal journal{};
static char bootID[17];
static std::atomic<bool> linked{false}, synced{false};
static std::atomic<uint32_t> drops{0}, lastSync{0};
static uint32_t sequence = 0, lastSample = 0, lastJoin = 0;
static bool running = false, clockStarted = false, firstSample = true;
static IPAddress destination;
static uint32_t secondsUp() { return (uint32_t)(esp_timer_get_time() / 1000000); }

static void onSync(struct timeval *) {
  lastSync.store(secondsUp());
  synced.store(true);
}
static void onStation(arduino_event_id_t event) {
  if (event == ARDUINO_EVENT_WIFI_STA_CONNECTED) linked.store(true);
  if (event == ARDUINO_EVENT_WIFI_STA_DISCONNECTED && linked.exchange(false)) {
    if (drops.load() < UINT32_MAX) drops.fetch_add(1);
  }
}

// Restrict the destination to a unicast address on the current IPv4 LAN.
// Do not follow redirects or transmit an API key, SSID or device MAC.
static bool onLocalLAN() {
  uint32_t ip = WiFi.localIP(), mask = WiFi.subnetMask(), dest = destination;
  return mask && ip && dest != ip && (dest & mask) == (ip & mask) &&
         (dest & ~mask) && (dest | mask) != UINT32_MAX;
}
static bool postSample(const guard::Sample &sample, int64_t utc) {
  char body[513], signature[65], reply[64], url[64];
  if (sequence == UINT32_MAX ||
      !guard::encode(body, config.id, utc, bootID, ++sequence, sample) ||
      !guard::sign(config.key, body, signature)) return false;
  snprintf(url, sizeof url, "http://%s:8791/v1/guard", config.address);
  esp_http_client_config_t options{};
  options.url = url;
  options.method = HTTP_METHOD_POST;
  options.timeout_ms = 2400;
  options.disable_auto_redirect = true;
  options.max_authorization_retries = -1;
  esp_http_client_handle_t h = esp_http_client_init(&options);
  if (!h) return false;
  const int n = strlen(body);
  bool ok = esp_http_client_set_header(h, "Content-Type", "application/json") == ESP_OK &&
            esp_http_client_set_header(h, "X-Mango-Signature", signature) == ESP_OK &&
            esp_http_client_open(h, n) == ESP_OK &&
            esp_http_client_write(h, body, n) == n &&
            esp_http_client_fetch_headers(h) == 64 &&
            esp_http_client_get_status_code(h) == 200 &&
            !esp_http_client_is_chunked_response(h) &&
            esp_http_client_read_response(h, reply, sizeof reply) == sizeof reply &&
            guard::checkReply(config.key, signature, reply, sizeof reply);
  esp_http_client_close(h);
  esp_http_client_cleanup(h);
  return ok;
}
static void printEntry(const guard::Entry &e) {
  const char *labels[] = {"offline", "waiting_time", "check_lan", "no_receipt", "confirmed"};
  const auto &s = e.sample;
  Serial.printf("up=%lu drops=%lu result=%s", (unsigned long)s.uptime, (unsigned long)s.drops,
                labels[(unsigned)e.state]);
  if (s.linked())
    Serial.printf(" channel=%d rssi=%d weak=%d", s.channel, s.rssi, s.rssi <= guard::weak);
  Serial.println();
}
static void sampleNow(uint32_t now) {
  using guard::State;
  guard::Sample sample{now, drops.load(), 0, 0};
  wifi_ap_record_t ap{};
  State state = State::Offline;
  if (WiFi.isConnected() && esp_wifi_sta_get_ap_info(&ap) == ESP_OK) {
    sample.rssi = ap.rssi;
    sample.channel = ap.primary;
    if (sample.linked()) {
      if (!onLocalLAN()) state = State::WrongLAN;
      else {
        int64_t utc = time(nullptr);
        if (!synced.load() || (now - lastSync.load()) > 86400 || utc < 1704067200LL)
          state = State::NeedTime;
        else state = postSample(sample, utc) ? State::Confirmed : State::NoReceipt;
      }
    }
  }
  journal.push(sample, state);
  printEntry(journal.at(journal.size - 1));
}

// Physical USB only. The configuration is written atomically as one NVS blob.
// No echo and no command for retrieving stored credentials.
static char line[66];
static size_t used = 0;
static unsigned stage = 0;
static uint32_t started = 0;
static bool invalidLine = false;
static void cancelSetup() {
  stage = 0;
  used = 0;
  invalidLine = false;
  mbedtls_platform_zeroize(&candidate, sizeof candidate);
  mbedtls_platform_zeroize(line, sizeof line);
}
static void restartIfSaved(bool ok) {
  cancelSetup();
  Serial.println(ok ? "MANGO_OK" : "MANGO_ERROR");
  if (ok) {
    Serial.flush();
    delay(500);
    ESP.restart();
  }
}
static void serialCommand() {
  if (invalidLine) { cancelSetup(); Serial.println("MANGO_ERROR"); return; }
  if (stage >= 1 && stage <= 4) {
    char *fields[] = {candidate.ssid, candidate.pass, candidate.address, candidate.id};
    const size_t lengths[] = {sizeof candidate.ssid, sizeof candidate.pass,
                              sizeof candidate.address, sizeof candidate.id};
    if (used == 0 || used >= lengths[stage - 1]) { cancelSetup(); Serial.println("MANGO_ERROR"); return; }
    memcpy(fields[stage - 1], line, used + 1);
    ++stage;
    return;
  }
  if (stage == 5) {
    Preferences prefs;
    bool ok = guard::valid(candidate) && guard::decodeKey(line, candidate.key) &&
              prefs.begin("mango-guard", false) &&
              prefs.putBytes("conf-v1", &candidate, sizeof candidate) == sizeof candidate;
    prefs.end();
    restartIfSaved(ok);
  } else if (stage == 6) {
    Preferences prefs;
    bool ok = !strcmp(line, "CONFIRM_ERASE") && prefs.begin("mango-guard", false) && prefs.clear();
    prefs.end();
    restartIfSaved(ok);
  } else if (!strcmp(line, "MANGO?")) {
    Serial.println("MANGO_GUARD_C5_V1");
  } else if (!strcmp(line, "CONFIG") || !strcmp(line, "ERASE")) {
    stage = !strcmp(line, "CONFIG") ? 1 : 6;
    started = millis();
    Serial.println("MANGO_READY");
  } else if (!strcmp(line, "STATUS")) {
    Serial.printf("running=%u weak=%lu missed=%lu confirmed=%lu\n", (unsigned)running,
                  (unsigned long)journal.weakCount, (unsigned long)journal.missingReceipts,
                  (unsigned long)journal.confirmed);
    for (size_t i = 0; i < journal.size; ++i) printEntry(journal.at(i));
    Serial.println("MANGO_END");
  }
}
static void readUSB() {
  if (stage && millis() - started > 20000) { cancelSetup(); Serial.println("MANGO_TIMEOUT"); }
  for (unsigned i = 0; i < 256 && Serial.available(); ++i) {
    int b = Serial.read();
    if (b < 0) break;
    if (b == '\n') {
      line[used] = 0;
      serialCommand();
      used = 0;
      invalidLine = false;
      mbedtls_platform_zeroize(line, sizeof line);
    } else if (b != '\r') {
      if (b == 0 || used >= sizeof line - 1) invalidLine = true;
      else line[used++] = (char)b;
    }
  }
}

void setup() {
  Serial.begin(115200);
  Serial.setDebugOutput(false);
  Preferences prefs;
  bool configured = prefs.begin("mango-guard", true) &&
    prefs.getBytesLength("conf-v1") == sizeof config &&
    prefs.getBytes("conf-v1", &config, sizeof config) == sizeof config && guard::valid(config);
  prefs.end();
  if (!configured || !destination.fromString(config.address)) return;
  WiFi.persistent(false);
  WiFi.onEvent(onStation);
  if (!WiFi.mode(WIFI_STA) || !WiFi.setBandMode(WIFI_BAND_MODE_AUTO)) return;
  WiFi.setAutoReconnect(false);
  WiFi.setMinSecurity(WIFI_AUTH_WPA2_PSK);
  uint8_t nonce[8];
  esp_fill_random(nonce, sizeof nonce);
  guard::hexEncode(nonce, sizeof nonce, bootID);
  WiFi.begin(config.ssid, config.pass);
  mbedtls_platform_zeroize(config.pass, sizeof config.pass);
  lastJoin = secondsUp();
  running = true;
}

void loop() {
  readUSB();
  delay(20);
  if (!running || stage) return;
  uint32_t now = secondsUp();
  if (!linked.load() && now - lastJoin >= guard::interval) {
    lastJoin = now;
    esp_wifi_connect(); // normal STA association, never force a linked client offline
  }
  if (WiFi.isConnected() && !clockStarted && onLocalLAN()) {
    esp_sntp_set_time_sync_notification_cb(onSync);
    configTime(0, 0, config.address, "pool.ntp.org");
    clockStarted = true;
  }
  if (firstSample ? (now >= guard::interval || (synced.load() && WiFi.isConnected())) :
      now - lastSample >= guard::interval) {
    firstSample = false;
    lastSample = now;
    sampleNow(now);
  }
}
