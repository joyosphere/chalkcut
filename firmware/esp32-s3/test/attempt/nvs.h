#pragma once
#include <stddef.h>
#include <stdint.h>
typedef int esp_err_t, nvs_handle_t, nvs_open_mode_t, nvs_type_t;
typedef unsigned *nvs_iterator_t;
enum { ESP_OK, ESP_ERR_INVALID_ARG, ESP_ERR_INVALID_STATE, ESP_ERR_INVALID_RESPONSE,
       ESP_ERR_NVS_NOT_FOUND, ESP_ERR_NVS_NOT_ENOUGH_SPACE, NVS_READWRITE, NVS_TYPE_ANY };
esp_err_t nvs_open(const char *, nvs_open_mode_t, nvs_handle_t *);
esp_err_t nvs_entry_find_in_handle(nvs_handle_t, nvs_type_t, nvs_iterator_t *);
esp_err_t nvs_entry_next(nvs_iterator_t *);
esp_err_t nvs_get_str(nvs_handle_t, const char *, char *, size_t *);
esp_err_t nvs_set_str(nvs_handle_t, const char *, const char *);
esp_err_t nvs_get_u32(nvs_handle_t, const char *, uint32_t *);
esp_err_t nvs_set_u32(nvs_handle_t, const char *, uint32_t);
esp_err_t nvs_commit(nvs_handle_t);
void nvs_close(nvs_handle_t);
