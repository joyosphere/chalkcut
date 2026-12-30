#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "station_hold.h"
#include "nvs.h"

static const char a[] = "01a2b726-4aa6-7537-8ab7-d87b53021fe8";
static const char b[] = "01a2b726-4aa6-7537-8ab7-d87b53021fe9";
typedef struct { char bytes[38]; size_t size; } Blob;
static Blob saved, pending;
static bool exists, opened, writable;
static int writes, commits, sends, failures, checks, cut;
static enum { NONE, OPEN = 10, GET, TYPE, WRITE_OPEN, SET, COMMIT, UNCERTAIN } fault;
static StationHold boot;
static char id[37];

esp_err_t nvs_open(const char *name, nvs_open_mode_t mode, nvs_handle_t *h) {
    assert(!opened && !strcmp(name, "cc_hold"));
    writable = mode == NVS_READWRITE;
    if (fault == OPEN || (writable && fault == WRITE_OPEN)) return fault;
    if (!writable && !exists) return ESP_ERR_NVS_NOT_FOUND;
    opened = exists = true;
    *h = 1;
    return ESP_OK;
}
esp_err_t nvs_get_blob(nvs_handle_t h, const char *key, void *data, size_t *size) {
    assert(opened && !writable && h == 1 && !strcmp(key, "job"));
    if (fault == TYPE) return TYPE;
    if (!saved.size) return ESP_ERR_NVS_NOT_FOUND;
    if (*size < saved.size) return ESP_ERR_NVS_INVALID_LENGTH;
    memcpy(data, saved.bytes, saved.size);
    *size = saved.size;
    return fault == GET ? GET : ESP_OK;
}
esp_err_t nvs_set_blob(nvs_handle_t h, const char *key, const void *data, size_t size) {
    assert(opened && writable && h == 1 && !strcmp(key, "job") && size == 37);
    memcpy(pending.bytes, data, size);
    pending.size = size;
    writes++;
    return fault == SET && writes == cut ? SET : ESP_OK;
}
esp_err_t nvs_commit(nvs_handle_t h) {
    assert(opened && writable && h == 1 && pending.size);
    commits++;
    if (fault == COMMIT && writes == cut) return COMMIT;
    saved = pending;
    return fault == UNCERTAIN && writes == cut ? UNCERTAIN : ESP_OK;
}
void nvs_close(nvs_handle_t h) {
    assert(opened && h == 1);
    opened = false;
    pending = (Blob){0};
}

#define CHECK(expr) do { checks++; if (!(expr)) { failures++; \
    fprintf(stderr, "%s:%d: %s\n", __func__, __LINE__, #expr); } } while (0)

static void reboot(void) {
    assert(!opened);
    boot = (StationHold){0};
    fault = NONE;
    strcpy(id, "stale");
}
static void reset(void) {
    reboot();
    exists = false;
    saved = (Blob){0};
    writes = commits = sends = 0;
    cut = 1;
}
static bool held(void) { return station_hold_check(&boot, id); }
static bool finish(StationAction result) { return station_hold_finish(&boot, a, 36, result); }
static void first_use(void) {
    reset();
    CHECK(!held() && !id[0] && !exists);
    CHECK(!finish(OBS_CANDIDATE) && !exists);
}
static void send_bytes(void) {
    CHECK(commits == 1 && saved.bytes[0] == 'H' && !memcmp(saved.bytes + 1, a, 36));
    sends++;
}
static bool try_send(void) {
    if (!station_hold_set(&boot, a, 36)) return false;
    send_bytes();
    return true;
}
static void before_send(void) {
    reset();
    CHECK(try_send() && sends == 1);
    reboot();
    CHECK(held() && !strcmp(id, a));
    CHECK(!finish(OBS_CANDIDATE) && writes == 1);
}
static void failed_set(void) {
    for (int error = WRITE_OPEN; error <= UNCERTAIN; error++) {
        reset();
        fault = error;
        CHECK(!try_send() && !sends);
        reboot();
        if (error == WRITE_OPEN) CHECK(!held());
        else CHECK(held() && (error == UNCERTAIN ? !strcmp(id, a) : !id[0]));
    }
}
static void candidate(void) {
    reset();
    CHECK(station_hold_set(&boot, a, 36));
    CHECK(finish(OBS_CANDIDATE) && commits == 3 && saved.bytes[0] == 'C');
    reboot();
    CHECK(!held() && !id[0]);
    CHECK(!finish(OBS_CANDIDATE) && writes == 3);
    CHECK(station_hold_set(&boot, b, 36) && held() && !strcmp(id, b));
}
static void refused(void) {
    reset();
    CHECK(station_hold_set(&boot, a, 36));
    CHECK(!station_hold_set(&boot, b, 36));
    CHECK(!station_hold_finish(&boot, b, 36, OBS_CANDIDATE));
    CHECK(!station_hold_finish(&boot, a, 35, OBS_CANDIDATE));
    CHECK(!finish(OBS_UNKNOWN) && !finish(OBS_CANDIDATE));
    CHECK(writes == 1 && held() && !strcmp(id, a));
}
static void mismatched_record(void) {
    reset();
    CHECK(station_hold_set(&boot, a, 36));
    memcpy(saved.bytes + 1, b, 36);
    CHECK(!finish(OBS_CANDIDATE) && writes == 1);
    CHECK(held() && !strcmp(id, b));
    reset();
    CHECK(station_hold_set(&boot, a, 36));
    fault = GET;
    CHECK(!finish(OBS_CANDIDATE) && writes == 1);
}
static void invalid_job(void) {
    reset();
    CHECK(!station_hold_set(&boot, NULL, 36));
    CHECK(!station_hold_set(&boot, a, 37));
    CHECK(!station_hold_set(&boot, "01A2b726-4aa6-7537-8ab7-d87b53021fe8", 36));
    CHECK(!exists && !writes);
}
static void unreadable(void) {
    for (int i = 0; i < 9; i++) {
        reset();
        exists = true;
        saved = (Blob){"C01a2b726-4aa6-7537-8ab7-d87b53021fe8", 37};
        if (i == 0) fault = OPEN;
        if (i == 1) fault = GET;
        if (i == 2) fault = TYPE;
        if (i == 3) saved.size = 0;
        if (i == 4) saved.size = 36;
        if (i == 5) saved.size = 38;
        if (i == 6) saved.bytes[0] = '?';
        if (i == 7) saved.bytes[15] = '4';
        if (i == 8) saved.bytes[1] = 'A';
        CHECK(held() && !id[0]);
        CHECK(!station_hold_set(&boot, a, 36) && !writes);
    }
    reset();
    CHECK(station_hold_set(&boot, a, 36));
    exists = false;
    CHECK(held() && !id[0]);
}
static void torn_clear(void) {
    for (int i = 2; i <= 3; i++) {
        for (int error = SET; error <= UNCERTAIN; error++) {
            reset();
            CHECK(station_hold_set(&boot, a, 36));
            cut = i;
            fault = error;
            CHECK(!finish(OBS_CANDIDATE));
            CHECK(writes == i);
            if (i == 3 && error != UNCERTAIN) CHECK(saved.bytes[0] == 'P');
            reboot();
            if (i == 3 && error == UNCERTAIN) CHECK(!held() && commits == 3);
            else CHECK(held() && !strcmp(id, a));
            CHECK(!finish(OBS_CANDIDATE));
        }
    }
}
static void unidentified(void) {
    reset();
    CHECK(station_hold_unidentified(&boot) && commits == 1);
    reboot();
    CHECK(held() && !id[0] && !memcmp(saved.bytes, (char[37]){'U'}, 37));
    CHECK(!finish(OBS_CANDIDATE) && !station_hold_finish(&boot, b, 36, OBS_CANDIDATE) && writes == 1);
    CHECK(!station_hold_set(&boot, b, 36) && !station_hold_unidentified(&boot));
    CHECK(writes == 1 && held() && !id[0]);
    for (int error = SET; error <= UNCERTAIN; error++) {
        reset();
        fault = error;
        CHECK(!station_hold_unidentified(&boot));
        reboot();
        CHECK(held() && !id[0]);
    }
}
int main(void) {
    first_use(); before_send(); failed_set(); candidate(); refused();
    mismatched_record(); invalid_job(); unreadable(); torn_clear(); unidentified();
    printf("hold: %d checks, %d failures\n", checks, failures);
    return failures != 0;
}
