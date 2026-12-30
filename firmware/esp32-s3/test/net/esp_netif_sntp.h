#include <sys/time.h>
typedef struct { const char *servers[1]; void (*sync_cb)(struct timeval *); } esp_sntp_config_t;
extern esp_sntp_config_t clock_config;
#define ESP_NETIF_SNTP_DEFAULT_CONFIG(s) { .servers = {s} }
#define esp_netif_sntp_init(c) (clock_config = *(c), ESP_OK)
