#pragma once
#include <stddef.h>
#include "nvs.h"

// Initialize NVS and check printer holds first. Pass 36 lowercase UUIDv7 bytes.
// Only ESP_OK claims one attempt. Never retry on error or infer print success.
esp_err_t station_attempt_claim(const char *id, size_t length);
