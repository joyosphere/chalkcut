#include <stdatomic.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include "station_attempt.h"
#include "station_id.h"

static esp_err_t append(nvs_handle_t h, const char *id) {
    // Count keys, not flash entries. A missing slot must not hide later attempts.
    nvs_iterator_t it = NULL;
    unsigned count = 0;
    esp_err_t err = nvs_entry_find_in_handle(h, NVS_TYPE_ANY, &it);
    while (err == ESP_OK) {
        count++;
        err = nvs_entry_next(&it);
    }
    if (err != ESP_ERR_NVS_NOT_FOUND) return err;

    // A bad string CRC can make NVS erase the last key during a read.
    uint32_t limit;
    err = nvs_get_u32(h, "count", &limit);
    if (err == ESP_OK) {
        if (!count || limit != count - 1) return ESP_ERR_INVALID_RESPONSE;
        count = limit;
    } else if (err != ESP_ERR_NVS_NOT_FOUND || count) return err;

    char key[16], saved[37];
    for (unsigned i = 0; i <= count; i++) {
        snprintf(key, sizeof key, "%u", i);
        size_t size = sizeof saved;
        err = nvs_get_str(h, key, saved, &size);
        if (i == count) {
            if (err == ESP_OK) return ESP_ERR_INVALID_RESPONSE;
            if (err != ESP_ERR_NVS_NOT_FOUND) return err;
            break;
        }
        if (err != ESP_OK) return err;
        if (size != sizeof saved || saved[36] || !station_uuid7(saved)) return ESP_ERR_INVALID_RESPONSE;
        if (!memcmp(saved, id, 36)) return ESP_ERR_INVALID_STATE;
    }
    err = nvs_set_str(h, key, id);
    if (err == ESP_OK) err = nvs_set_u32(h, "count", count + 1);
    return err == ESP_OK ? nvs_commit(h) : err;
}

esp_err_t station_attempt_claim(const char *id, size_t length) {
    if (!id || length != 36 || !station_uuid7(id)) return ESP_ERR_INVALID_ARG;
    char job[37] = {0};
    memcpy(job, id, 36);
    static atomic_flag busy = ATOMIC_FLAG_INIT;
    if (atomic_flag_test_and_set(&busy)) return ESP_ERR_INVALID_STATE;
    nvs_handle_t h;
    esp_err_t err = nvs_open("cc_jobs", NVS_READWRITE, &h);
    if (err == ESP_OK) {
        err = append(h, job);
        nvs_close(h);
    }
    atomic_flag_clear(&busy);
    return err;
}
