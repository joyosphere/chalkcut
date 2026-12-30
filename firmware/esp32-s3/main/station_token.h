#pragma once
#include <stddef.h>
#include "nvs.h"

enum { STATION_TOKEN_LENGTH = 64 };
// Caller initializes NVS and serializes changes. Only ESP_OK permits use.
// Read clears the entire output on failure and appends a NUL on success.
esp_err_t station_token_read(char out[STATION_TOKEN_LENGTH + 1]);
esp_err_t station_token_write(const char *token, size_t length);
esp_err_t station_token_clear(void);
