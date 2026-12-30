#pragma once
#include <stdint.h>
#include "station_net.h"

typedef int esp_netif_t, esp_netif_config_t, esp_event_base_t, wifi_init_config_t;
typedef struct { struct { uint32_t addr; } ip; } esp_netif_ip_info_t;
typedef struct { struct { uint8_t ssid[32], password[64]; } sta; } wifi_config_t;
typedef void (*Handler)(void *, esp_event_base_t, int32_t, void *);
enum { WIFI_EVENT, IP_EVENT, WIFI_EVENT_STA_CONNECTED, WIFI_EVENT_STA_DISCONNECTED,
       WIFI_EVENT_STA_STOP, IP_EVENT_STA_GOT_IP, IP_EVENT_STA_LOST_IP, ESP_EVENT_ANY_ID,
       WIFI_MODE_STA, WIFI_IF_STA, WIFI_STORAGE_RAM };
#define ESP_NETIF_DEFAULT_WIFI_STA() 1
#define WIFI_INIT_CONFIG_DEFAULT() 1
#define esp_netif_init() ESP_OK
#define esp_event_loop_create_default() ESP_OK
extern esp_netif_t netif;
#define esp_netif_new(cfg) (netif = *(cfg), &netif)
#define esp_netif_attach_wifi_station(n) (*(n) ? ESP_OK : ESP_FAIL)
#define esp_wifi_set_default_wifi_sta_handlers() ESP_OK
#define esp_wifi_init(cfg) (*(cfg) ? ESP_OK : ESP_FAIL)
#define esp_wifi_set_mode(m) ((m) == WIFI_MODE_STA ? ESP_OK : ESP_FAIL)
extern Handler handlers[2];
extern int starts, connects, connect_result, ram, up, read_result;
extern esp_netif_ip_info_t live;
#define esp_event_handler_register(b,id,h,arg) (handlers[b] = h, ESP_OK)
#define esp_wifi_set_storage(m) (ram = (m) == WIFI_STORAGE_RAM, ESP_OK)
esp_err_t esp_wifi_set_config(int iface, wifi_config_t *config);
#define esp_wifi_start() (++starts, ESP_OK)
#define esp_wifi_connect() (++connects, connect_result)
#define esp_netif_is_netif_up(n) (up)
#define esp_netif_get_ip_info(n,p) (*(p) = live, read_result)
#define esp_netif_tcpip_exec(fn,ctx) fn(ctx)
