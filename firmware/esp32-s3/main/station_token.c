#include <stdbool.h>
#include <string.h>
#include "station_token.h"

static const char store[] = "cc_station";
static const char key[] = "bearer";

static bool valid(const char *token, size_t length) {
    if (!token || length != STATION_TOKEN_LENGTH) return false;
    for (size_t i = 0; i < length; i++) {
        char c = token[i];
        if (!(c >= '0' && c <= '9') && !(c >= 'a' && c <= 'f')) return false;
    }
    return true;
}

esp_err_t station_token_read(char out[STATION_TOKEN_LENGTH + 1]) {
    if (!out) return ESP_ERR_INVALID_ARG;
    nvs_handle_t handle;
    esp_err_t err = nvs_open(store, NVS_READONLY, &handle);
    if (err == ESP_OK) {
        size_t length = STATION_TOKEN_LENGTH;
        err = nvs_get_blob(handle, key, out, &length);
        nvs_close(handle);
        if (err == ESP_OK && !valid(out, length)) err = ESP_ERR_INVALID_RESPONSE;
    }
    if (err == ESP_OK) out[STATION_TOKEN_LENGTH] = '\0';
    else memset(out, 0, STATION_TOKEN_LENGTH + 1);
    return err;
}

static esp_err_t update(const char *token) {
    nvs_handle_t handle;
    esp_err_t err = nvs_open(store, NVS_READWRITE, &handle);
    if (err != ESP_OK) return err;
    err = token ? nvs_set_blob(handle, key, token, STATION_TOKEN_LENGTH)
                : nvs_erase_key(handle, key);
    if (err == ESP_OK) err = nvs_commit(handle);
    nvs_close(handle);
    return err;
}

esp_err_t station_token_write(const char *token, size_t length) {
    if (!valid(token, length)) return ESP_ERR_INVALID_ARG;
    return update(token);
}

esp_err_t station_token_clear(void) {
    return update(NULL);
}
