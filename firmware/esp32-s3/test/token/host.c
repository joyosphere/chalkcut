#include <assert.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include "station_token.h"

typedef struct { char bytes[65]; size_t size; } Blob;
static Blob saved, pending;
static bool opened, writable;
static int failures, commits, opens;
static enum { NONE, OPEN = 10, GET, SET, ERASE, COMMIT } fault;
static char token[65], out[65] = {[64] = 'x'};
static const char empty[65];

esp_err_t nvs_open(const char *name, nvs_open_mode_t mode, nvs_handle_t *h) {
    assert(!opened && !strcmp(name, "cc_station"));
    if (fault == OPEN) return OPEN;
    opened = true;
    writable = mode == NVS_READWRITE;
    pending = saved;
    *h = ++opens;
    return ESP_OK;
}
static void check_key(nvs_handle_t h, const char *key) {
    assert(opened && h == opens && !strcmp(key, "bearer"));
}
esp_err_t nvs_get_blob(nvs_handle_t h, const char *key, void *data, size_t *size) {
    check_key(h, key);
    assert(!writable);
    if (!saved.size) return ESP_ERR_NVS_NOT_FOUND;
    if (*size < saved.size) return ESP_ERR_NVS_INVALID_LENGTH;
    memcpy(data, saved.bytes, saved.size);
    *size = saved.size;
    return fault == GET ? GET : ESP_OK;
}
esp_err_t nvs_set_blob(nvs_handle_t h, const char *key, const void *data, size_t size) {
    check_key(h, key);
    assert(writable && size == 64);
    memcpy(pending.bytes, data, size);
    pending.size = size;
    return fault == SET ? SET : ESP_OK;
}
esp_err_t nvs_erase_key(nvs_handle_t h, const char *key) {
    check_key(h, key);
    assert(writable);
    if (!pending.size) return ESP_ERR_NVS_NOT_FOUND;
    pending.size = 0;
    return fault == ERASE ? ERASE : ESP_OK;
}
esp_err_t nvs_commit(nvs_handle_t h) {
    assert(opened && writable && h == opens);
    commits++;
    if (fault == COMMIT) return COMMIT;
    saved = pending;
    return ESP_OK;
}
void nvs_close(nvs_handle_t h) {
    assert(opened && h == opens);
    opened = false;
    pending = (Blob){0};
}

#define CHECK(expr) do { if (!(expr)) { failures++; \
    fprintf(stderr, "%s:%d: %s\n", __func__, __LINE__, #expr); } } while (0)

static void round_trip(void) {
    saved = (Blob){0};
    CHECK(station_token_write(token, 64) == ESP_OK && !opened && commits == 1);
    CHECK(station_token_read(out) == ESP_OK && !opened && opens == 2);
    CHECK(!memcmp(out, token, sizeof out));
}
static void replace(void) {
    saved.size = 64;
    memset(saved.bytes, '0', 64);
    memcpy(out, saved.bytes, 64);
    CHECK(station_token_write(token, 64) == ESP_OK);
    CHECK(station_token_read(out) == ESP_OK && !memcmp(out, token, sizeof out));
}
static void clear(void) {
    saved.size = 64;
    CHECK(station_token_clear() == ESP_OK && !saved.size);
    memcpy(out, token, sizeof out);
    CHECK(station_token_read(out) == ESP_ERR_NVS_NOT_FOUND && !memcmp(out, empty, sizeof out));
    CHECK(station_token_clear() == ESP_ERR_NVS_NOT_FOUND);
}
static void malformed(void) {
    int before = opens;
    CHECK(station_token_write(NULL, 64) == ESP_ERR_INVALID_ARG);
    CHECK(station_token_read(NULL) == ESP_ERR_INVALID_ARG);
    CHECK(station_token_write(token, 36) == ESP_ERR_INVALID_ARG);
    CHECK(station_token_write(token, 63) == ESP_ERR_INVALID_ARG);
    CHECK(station_token_write(token, 65) == ESP_ERR_INVALID_ARG);
    memset(saved.bytes, 'f', sizeof saved.bytes);
    for (size_t n = 63; n <= 65; n += 2) {
        saved.size = n;
        memcpy(out, token, sizeof out);
        CHECK(station_token_read(out) != ESP_OK && !memcmp(out, empty, sizeof out));
    }
    saved.size = 64;
    const char bad[] = {'A', 'g', '/', ':', '\0', (char)0xff};
    for (size_t i = 0; i < sizeof bad; i++) {
        saved.bytes[63 - i * 12] = bad[i];
        CHECK(station_token_write(saved.bytes, 64) == ESP_ERR_INVALID_ARG);
        memcpy(out, token, sizeof out);
        CHECK(station_token_read(out) == ESP_ERR_INVALID_RESPONSE && !memcmp(out, empty, sizeof out));
        saved.bytes[63 - i * 12] = token[63 - i * 12];
    }
    CHECK(opens == before + 2 + (int)sizeof bad);
}
static void errors(void) {
    memcpy(saved.bytes, token, 64);
    saved.size = 64;
    int before = commits;
    fault = OPEN;
    memcpy(out, token, sizeof out);
    CHECK(station_token_read(out) == OPEN && !memcmp(out, empty, sizeof out));
    CHECK(station_token_write(token, 64) == OPEN && station_token_clear() == OPEN);
    fault = GET;
    CHECK(station_token_read(out) == GET && !memcmp(out, empty, sizeof out));
    fault = SET;
    CHECK(station_token_write(token, 64) == SET && !opened);
    fault = ERASE;
    CHECK(station_token_clear() == ERASE && !opened && commits == before);
    fault = COMMIT;
    CHECK(station_token_write(token, 64) == COMMIT && !opened);
    CHECK(station_token_clear() == COMMIT && !opened && commits == before + 2);
}
static void preserve_attempts(void) {
    // Only cc_station/bearer is accessible. Any access to a job namespace or key fails.
    fault = NONE;
    int before = opens;
    CHECK(station_token_write(token, 64) == ESP_OK);
    CHECK(station_token_read(out) == ESP_OK);
    CHECK(station_token_clear() == ESP_OK && opens == before + 3 && !opened);
}
int main(void) {
    for (int i = 0; i < 64; i++) token[i] = "0123456789abcdef"[i % 16];
    round_trip();
    replace();
    clear();
    malformed();
    errors();
    preserve_attempts();
    return failures != 0;
}
