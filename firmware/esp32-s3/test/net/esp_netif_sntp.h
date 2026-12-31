#include <sys/time.h>
typedef struct { bool start; const char *servers[1]; void (*sync_cb)(struct timeval *); } esp_sntp_config_t;
extern esp_sntp_config_t clock_config;
#define ESP_NETIF_SNTP_DEFAULT_CONFIG(s) { .start = true, .servers = {s} }
extern int requests;
#define esp_netif_sntp_init(c) (clock_config = *(c), requests += clock_config.start, ESP_OK)
static inline esp_err_t esp_netif_sntp_start(void) { ++requests; return ESP_OK; }
