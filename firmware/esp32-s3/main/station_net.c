#include <stdatomic.h>
#include <string.h>
#include "station_net.h"
#include "esp_wifi.h"
#include "esp_netif_sntp.h"
#include "esp_timer.h"
#include "esp_log.h"

#if defined(CONFIG_ESP_WIFI_NVS_ENABLED) || defined(CONFIG_ESP_PHY_CALIBRATION_AND_DATA_STORAGE)
#error "Station Wi-Fi and PHY must not use NVS"
#endif

enum { STARTED = 1, LINK = 2, ADDRESS = 4, SYNCED = 8, READY = STARTED | LINK | ADDRESS | SYNCED };
enum { MISSING = 16, GENERATION = 32 };
static atomic_flag attempted = ATOMIC_FLAG_INIT;
static atomic_uint state;
static esp_netif_t *sta;
static esp_timer_handle_t retry, clock_retry;

static esp_err_t live_address(void *arg) {
    (void)arg;
    esp_netif_ip_info_t info;
    return esp_netif_is_netif_up(sta) && esp_netif_get_ip_info(sta, &info) == ESP_OK &&
           info.ip.addr ? ESP_OK : ESP_FAIL;
}

unsigned station_net_ip(void) {
    unsigned s = atomic_load(&state);
    return (s & (ADDRESS | MISSING)) == ADDRESS ? s & ~SYNCED : 0;
}

bool station_net_ready(void) {
    // A lost-IP event can be delayed. Read the live interface in the TCP/IP task.
    unsigned s = atomic_load(&state);
    if ((s & READY) != READY) return false;
    bool live = esp_netif_tcpip_exec(live_address, NULL) == ESP_OK;
    unsigned next = live ? s & ~MISSING : (s | MISSING);
    if (!live && !(s & MISSING)) next += GENERATION;
    return atomic_compare_exchange_strong(&state, &s, next) && live;
}

static void synced(struct timeval *tv) {
    (void)tv;
    atomic_fetch_or(&state, SYNCED);
}

static void reconnect(void *arg) {
    (void)arg;
    if ((atomic_load(&state) & (STARTED | LINK)) == STARTED) {
        if (esp_wifi_connect() != ESP_OK) esp_timer_start_once(retry, 5000000);
    }
}

// SDK retries back off from 15 s, so ask again until the first reply.
static void sync_clock(void *arg) {
    (void)arg;
    if ((atomic_load(&state) & (ADDRESS | SYNCED)) != ADDRESS) return;
    esp_netif_sntp_start();
    esp_timer_start_once(clock_retry, 5000000);
}

static void event(void *arg, esp_event_base_t base, int32_t id, void *data) {
    (void)arg;
    (void)data;
    if (base == WIFI_EVENT) {
        if (id == WIFI_EVENT_STA_CONNECTED) atomic_fetch_or(&state, LINK);
        if (id == WIFI_EVENT_STA_DISCONNECTED || id == WIFI_EVENT_STA_STOP) {
            atomic_fetch_and(&state, ~(LINK | ADDRESS));
            atomic_fetch_add(&state, GENERATION);
            ESP_LOGI("station_net", "offline");
            if (id == WIFI_EVENT_STA_DISCONNECTED) esp_timer_start_once(retry, 5000000);
        }
    } else if (base == IP_EVENT) {
        if (id == IP_EVENT_STA_LOST_IP) {
            atomic_fetch_and(&state, ~ADDRESS);
            atomic_fetch_add(&state, GENERATION);
        }
        if (id == IP_EVENT_STA_GOT_IP && (atomic_load(&state) & LINK)) {
            atomic_fetch_or(&state, ADDRESS);
            esp_timer_stop(clock_retry);
            sync_clock(NULL);
        }
    }
}

#define TRY(call) do { esp_err_t err = (call); if (err != ESP_OK) return err; } while (0)

esp_err_t station_net_start(StationNetConfig c) {
    wifi_config_t config = {0};
    if (!c.ssid || !*c.ssid || strlen(c.ssid) > sizeof config.sta.ssid ||
        !c.password || strlen(c.password) > sizeof config.sta.password ||
        !c.server || !*c.server) return ESP_ERR_INVALID_ARG;
    if (atomic_flag_test_and_set(&attempted)) return ESP_ERR_INVALID_STATE;
    esp_log_level_set("wifi", ESP_LOG_NONE);
    if (esp_log_level_get("wifi") != ESP_LOG_NONE) return ESP_ERR_INVALID_STATE;
    TRY(esp_netif_init());
    TRY(esp_event_loop_create_default());
    esp_netif_config_t net = ESP_NETIF_DEFAULT_WIFI_STA();
    sta = esp_netif_new(&net);
    if (!sta) return ESP_ERR_NO_MEM;
    TRY(esp_netif_attach_wifi_station(sta));
    TRY(esp_wifi_set_default_wifi_sta_handlers());
    wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
    TRY(esp_wifi_init(&init));
    TRY(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    TRY(esp_wifi_set_mode(WIFI_MODE_STA));
    memcpy(config.sta.ssid, c.ssid, strlen(c.ssid));
    memcpy(config.sta.password, c.password, strlen(c.password));
    esp_err_t result = esp_wifi_set_config(WIFI_IF_STA, &config);
    volatile unsigned char *bytes = (volatile unsigned char *)&config;
    for (size_t i = 0; i < sizeof config; i++) bytes[i] = 0;
    TRY(result);
    esp_timer_create_args_t options = { .callback = reconnect, .name = "reconnect" };
    TRY(esp_timer_create(&options, &retry));
    options = (esp_timer_create_args_t){ .callback = sync_clock, .name = "clock" };
    TRY(esp_timer_create(&options, &clock_retry));
    TRY(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, event, NULL));
    TRY(esp_event_handler_register(IP_EVENT, ESP_EVENT_ANY_ID, event, NULL));
    esp_sntp_config_t clock = ESP_NETIF_SNTP_DEFAULT_CONFIG(c.server);
    clock.sync_cb = synced;
    clock.start = false;
    TRY(esp_netif_sntp_init(&clock));
    TRY(esp_wifi_start());
    TRY(esp_wifi_connect());
    atomic_fetch_or(&state, STARTED);
    return ESP_OK;
}
