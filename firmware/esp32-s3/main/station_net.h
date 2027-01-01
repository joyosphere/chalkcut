#pragma once
#include <stdbool.h>
#include "esp_err.h"

typedef struct { const char *ssid, *password, *server; } StationNetConfig;

// One attempt per boot. Keep server alive for SNTP, even on partial failure.
esp_err_t station_net_start(StationNetConfig config);
bool station_net_ready(void);
// Zero without IP. A reconnect changes the value even between LED ticks.
unsigned station_net_ip(void);
