#include <assert.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include "esp_wifi.h"
#include "esp_netif_sntp.h"
#include "esp_timer.h"
#include "esp_log.h"

Handler handlers[2]; esp_netif_t netif;
int starts, connects, connect_result, ram, up = 1, read_result, delay[2], created, requests;
esp_netif_ip_info_t live = { .ip.addr = 1 };
esp_sntp_config_t clock_config;
esp_timer_create_args_t timers[2];
static const StationNetConfig config = {"fake-network", "fake-password", "time.invalid"};
static int muted, configured, logs;

void esp_log_level_set(const char *tag, int level) { muted = !strcmp(tag, "wifi") && level == ESP_LOG_NONE; }
int esp_log_level_get(const char *tag) { return !muted || strcmp(tag, "wifi"); }
void record(const char *tag, const char *format, ...) {
    char message[512];
    va_list args;
    va_start(args, format);
    int n = vsnprintf(message, sizeof message, format, args);
    va_end(args);
    assert(n >= 0 && (size_t)n < sizeof message);
    assert(!strstr(message, config.password) && !strstr(message, config.ssid));
    assert(!strstr(tag, config.password) && !strstr(tag, config.ssid));
    ++logs;
}
esp_err_t esp_wifi_set_config(int iface, wifi_config_t *c) {
    assert(iface == WIFI_IF_STA && ram && muted);
    assert(!strcmp((char *)c->sta.ssid, config.ssid));
    assert(!strcmp((char *)c->sta.password, config.password));
    ++configured;
    return ESP_OK;
}
static void emit(int base, int id) { if (handlers[base]) handlers[base](NULL, base, id, NULL); }
static void sync_clock(void) { if (clock_config.sync_cb) clock_config.sync_cb(NULL); }

static void fire(int i) {
    assert(timers[i].callback && delay[i] == 5000000);
    delay[i] = 0;
    timers[i].callback(NULL);
}

int main(int argc, char **argv) {
    assert(argc == 2);
    const char *test = argv[1];
    if (!strcmp(test, "cold")) { assert(!station_net_ready()); return 0; }
    if (!strcmp(test, "invalid")) {
        StationNetConfig bad = config;
        bad.ssid = "fake-012345678901234567890123456789";
        assert(station_net_start(bad) == ESP_ERR_INVALID_ARG && !starts);
        return 0;
    }
    if (!strcmp(test, "failure")) {
        connect_result = ESP_FAIL;
        assert(station_net_start(config) == ESP_FAIL);
        emit(WIFI_EVENT, WIFI_EVENT_STA_CONNECTED);
        emit(IP_EVENT, IP_EVENT_STA_GOT_IP);
        sync_clock();
        assert(!station_net_ready());
        return 0;
    }
    assert(station_net_start(config) == ESP_OK);
    if (!strcmp(test, "once")) {
        assert(station_net_start(config) == ESP_ERR_INVALID_STATE && starts == 1);
        return 0;
    }
    emit(WIFI_EVENT, WIFI_EVENT_STA_CONNECTED);
    assert(!station_net_ip());
    if (!strcmp(test, "before_ip")) { assert(!requests); return 0; }
    if (!strcmp(test, "early_sync")) { sync_clock(); assert(!station_net_ready()); return 0; }
    int previous = requests;
    emit(IP_EVENT, IP_EVENT_STA_GOT_IP);
    unsigned initial = station_net_ip();
    if (!strcmp(test, "at_ip")) assert(initial && !station_net_ready());
    if (!strcmp(test, "at_ip")) { assert(requests == previous + 1); return 0; }
    if (!strcmp(test, "clock_retry") || !strcmp(test, "clock_reconnect")) {
        assert(requests == 1 && !station_net_ready());
        if (!strcmp(test, "clock_reconnect")) {
            emit(IP_EVENT, IP_EVENT_STA_LOST_IP);
            if (delay[1]) fire(1);
            assert(requests == 1);
            emit(IP_EVENT, IP_EVENT_STA_GOT_IP);
            assert(requests == 2);
        } else {
            fire(1); fire(1);
            assert(requests == 3 && !station_net_ready());
        }
        int count = requests;
        sync_clock();
        if (delay[1]) fire(1);
        emit(IP_EVENT, IP_EVENT_STA_GOT_IP);
        assert(requests == count && !delay[1] && station_net_ready());
        return 0;
    }
    if (!strcmp(test, "no_sync")) { assert(time(NULL) > 0 && !station_net_ready()); return 0; }
    sync_clock();
    if (!strcmp(test, "ready")) { assert(station_net_ready()); return 0; }
    assert(station_net_ready());
    if (!strcmp(test, "live")) {
        live.ip.addr = 0;
        assert(!station_net_ready());
        live.ip.addr = 1;
        up = 0;
        assert(!station_net_ready());
        up = 1;
        read_result = ESP_FAIL;
        assert(!station_net_ready());
        assert(!station_net_ip());
        read_result = ESP_OK;
        assert(station_net_ready() && station_net_ip() && station_net_ip() != initial);
        return 0;
    }
    if (!strcmp(test, "lost")) {
        emit(IP_EVENT, IP_EVENT_STA_LOST_IP);
        assert(!station_net_ip());
        assert(!station_net_ready());
        emit(IP_EVENT, IP_EVENT_STA_GOT_IP);
        assert(station_net_ip() && station_net_ip() != initial);
        assert(station_net_ready());
        return 0;
    }
    emit(WIFI_EVENT, WIFI_EVENT_STA_DISCONNECTED);
    assert(!station_net_ip());
    if (!strcmp(test, "logs")) {
        assert(configured == 1 && logs && !strcmp(clock_config.servers[0], config.server));
        return 0;
    }
    assert(!strcmp(test, "reconnect"));
    assert(!station_net_ready());
    emit(IP_EVENT, IP_EVENT_STA_GOT_IP);
    assert(!station_net_ready());
    connect_result = ESP_FAIL;
    fire(0);
    assert(delay[0] == 5000000 && connects == 2);
    connect_result = ESP_OK;
    fire(0);
    emit(WIFI_EVENT, WIFI_EVENT_STA_CONNECTED);
    assert(!station_net_ready());
    emit(IP_EVENT, IP_EVENT_STA_GOT_IP);
    assert(connects == 3 && station_net_ready());
    assert(station_net_ip() && station_net_ip() != initial);
    emit(WIFI_EVENT, WIFI_EVENT_STA_STOP);
    assert(!station_net_ip());
    assert(!station_net_ready());
}
