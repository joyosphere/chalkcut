#include <assert.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include "station_attempt.h"
#include "station_dispatch.h"
#include "label.h"

static const StationPayload first = {JOB, LABEL, sizeof LABEL - 1};
#undef JOB
#undef ATTEMPT
#undef LABEL
#include "second.h"
static const StationPayload second = {JOB, LABEL, sizeof LABEL - 1};
#undef JOB
#undef ATTEMPT
#undef LABEL

static const char a[] = "01a2b726-4aa6-7537-8ab7-d87b53021fe8";
static const char b[] = "01a2b726-4aa6-7537-8ab7-d87b53021fe9";
static const char c[] = "01a2b726-4aa6-7537-bab7-d87b53021fe8";
static char saved[3][37], pending[37];
static bool opened, overlap;
static unsigned count, remaining;
static int opens, writes, failures, nested;
enum { UNDERCOUNT = 9, OPEN, FIND, NEXT, GET, SET, COMMIT, UNCERTAIN };
static int fault;
static uint32_t limit, pending_limit;
enum { LOST_LAST = 20, READ_LIMIT, WRITE_LIMIT };

esp_err_t nvs_open(const char *name, nvs_open_mode_t mode, nvs_handle_t *h) {
    // No handle to chalkcut_e2p attempts or cc_station/bearer is available.
    if (opened) return OPEN;
    assert(!opened && mode == NVS_READWRITE && !strcmp(name, "cc_jobs"));
    *h = ++opens;
    if (fault == OPEN) return OPEN;
    opened = true;
    return ESP_OK;
}
esp_err_t nvs_entry_find_in_handle(nvs_handle_t h, nvs_type_t type, nvs_iterator_t *it) {
    assert(opened && h == opens && type == NVS_TYPE_ANY);
    if (fault == FIND) return FIND;
    if (fault == UNDERCOUNT || (!count && !limit)) return ESP_ERR_NVS_NOT_FOUND;
    remaining = count + (limit != 0);
    *it = &remaining;
    return ESP_OK;
}
esp_err_t nvs_entry_next(nvs_iterator_t *it) {
    assert(*it == &remaining && remaining);
    if (--remaining && fault != NEXT) return ESP_OK;
    *it = NULL;
    return fault == NEXT ? NEXT : ESP_ERR_NVS_NOT_FOUND;
}
esp_err_t nvs_get_str(nvs_handle_t h, const char *key, char *out, size_t *length) {
    assert(opened && h == opens && *length >= 37);
    if (fault == GET) return GET;
    assert(strlen(key) == 1 && key[0] >= '0' && key[0] <= '3');
    unsigned i = key[0] - '0';
    if (i >= count || !saved[i][0]) return ESP_ERR_NVS_NOT_FOUND;
    if (fault == LOST_LAST && i == count - 1) {
        memset(saved[--count], 0, 37);
        return ESP_ERR_NVS_NOT_FOUND;
    }
    memcpy(out, saved[i], 37);
    *length = saved[i][36] ? 37 : strlen(saved[i]) + 1;
    return ESP_OK;
}
esp_err_t nvs_set_str(nvs_handle_t h, const char *key, const char *id) {
    assert(opened && h == opens && key[0] == '0' + (int)count && !key[1]);
    if (count == 3) return ESP_ERR_NVS_NOT_ENOUGH_SPACE;
    writes++;
    if (overlap) {
        overlap = false;
        nested = station_attempt_claim(id, 36);
    }
    memcpy(pending, id, 37);
    return fault == SET ? SET : ESP_OK;
}
esp_err_t nvs_get_u32(nvs_handle_t h, const char *key, uint32_t *value) {
    assert(opened && h == opens && !strcmp(key, "count"));
    if (fault == READ_LIMIT) return READ_LIMIT;
    *value = limit;
    return limit ? ESP_OK : ESP_ERR_NVS_NOT_FOUND;
}
esp_err_t nvs_set_u32(nvs_handle_t h, const char *key, uint32_t value) {
    assert(opened && h == opens && !strcmp(key, "count") && pending[0] && value == count + 1);
    if (fault == WRITE_LIMIT) return WRITE_LIMIT;
    pending_limit = value;
    return ESP_OK;
}
esp_err_t nvs_commit(nvs_handle_t h) {
    assert(opened && h == opens && pending[0]);
    if (fault == COMMIT) return COMMIT;
    memcpy(saved[count++], pending, 37);
    limit = pending_limit;
    return fault == UNCERTAIN ? UNCERTAIN : ESP_OK;
}
void nvs_close(nvs_handle_t h) {
    assert(opened && h == opens);
    pending_limit = 0;
    memset(pending, 0, sizeof pending);
    opened = false;
}

#define CHECK(expr) do { if (!(expr)) { failures++; \
    fprintf(stderr, "%s:%d: %s\n", __func__, __LINE__, #expr); } } while (0)

static void malformed(void) {
    char id[37];
    CHECK(station_attempt_claim(NULL, 36) == ESP_ERR_INVALID_ARG);
    CHECK(station_attempt_claim(a, 35) == ESP_ERR_INVALID_ARG);
    CHECK(station_attempt_claim(a, 37) == ESP_ERR_INVALID_ARG);
    const char invalid[] = {'-', '0', '4', 'c', 'A', 'g', 0};
    const int positions[] = {0, 8, 14, 19, 24, 35, 32};
    for (size_t i = 0; i < sizeof invalid; i++) {
        memcpy(id, a, 37);
        id[positions[i]] = invalid[i];
        CHECK(station_attempt_claim(id, 36) == ESP_ERR_INVALID_ARG);
    }
    CHECK(!opens);
}
static void reopen_and_preserve(void) {
    char raw[36];
    memcpy(raw, a, 36);
    CHECK(station_attempt_claim(raw, 36) == ESP_OK && !opened && count == 1 && !strcmp(saved[0], a));
    CHECK(station_attempt_claim(a, 36) == ESP_ERR_INVALID_STATE && opens == 2);
    CHECK(writes == 1 && !opened);
}
static void storage_errors(void) {
    for (fault = OPEN; fault <= COMMIT; fault++) {
        CHECK(station_attempt_claim(b, 36) == fault);
        CHECK(!opened && count == 1 && !strcmp(saved[0], a));
    }
    fault = 0;
}
static void shared_prefix_and_replay(void) {
    CHECK(station_attempt_claim(b, 36) == ESP_OK && count == 2 && !strcmp(saved[1], b));
    CHECK(station_attempt_claim(a, 36) == ESP_ERR_INVALID_STATE);
    CHECK(station_attempt_claim(b, 36) == ESP_ERR_INVALID_STATE);
}
static void damaged_history(void) {
    int before = writes;
    saved[0][0] = 0;
    CHECK(station_attempt_claim(b, 36) != ESP_OK && !opened);
    memcpy(saved[0], a, 37);
    saved[0][14] = '4';
    CHECK(station_attempt_claim(c, 36) == ESP_ERR_INVALID_RESPONSE);
    saved[0][14] = 0;
    CHECK(station_attempt_claim(c, 36) == ESP_ERR_INVALID_RESPONSE && writes == before);
    memcpy(saved[0], a, 37);
}
static void uncertain_commit_and_overlap(void) {
    fault = UNCERTAIN;
    overlap = true;
    CHECK(station_attempt_claim(c, 36) == UNCERTAIN && !opened);
    CHECK(nested == ESP_ERR_INVALID_STATE);
    fault = 0;
    CHECK(station_attempt_claim(c, 36) == ESP_ERR_INVALID_STATE && count == 3);
}
static void capacity(void) {
    CHECK(station_attempt_claim("01a2b726-4aa6-7537-9ab7-d87b53021fe8", 36) == ESP_ERR_NVS_NOT_ENOUGH_SPACE);
    CHECK(!opened && count == 3 && !strcmp(saved[0], a) && !strcmp(saved[1], b) && !strcmp(saved[2], c));
    CHECK(station_attempt_claim(a, 36) == ESP_ERR_INVALID_STATE);
}
static void damaged_index(void) {
    fault = UNDERCOUNT;
    CHECK(station_attempt_claim(c, 36) == ESP_ERR_INVALID_RESPONSE);
    fault = 0;
    saved[0][36] = 'x';
    CHECK(station_attempt_claim(c, 36) == ESP_ERR_INVALID_RESPONSE);
    saved[0][36] = 0;
}
static void lost_last(void) {
    fault = LOST_LAST;
    CHECK(station_attempt_claim(b, 36) != ESP_OK && count == 1);
    fault = 0;
    CHECK(station_attempt_claim(b, 36) != ESP_OK && count == 1);
    CHECK(station_attempt_claim(c, 36) != ESP_OK && count == 1);
}
static void limit_errors(void) {
    CHECK(limit == 1);
    for (fault = READ_LIMIT; fault <= WRITE_LIMIT; fault++) {
        CHECK(station_attempt_claim(b, 36) == fault && limit == 1 && count == 1);
    }
    fault = 0;
    limit = 0;
    CHECK(station_attempt_claim(c, 36) != ESP_OK);
}
static unsigned sends;
static StationTransfer transfer;

static StationTransfer simulate(void *context, const StationPayload *payload) {
    const StationPayload *expected = context;
    sends++;
    CHECK(!opened && count && limit == count && !strcmp(saved[count - 1], payload->id));
    CHECK(!strcmp(payload->id, expected->id) && payload->size == expected->size);
    CHECK(!memcmp(payload->bytes, expected->bytes, expected->size));
    return transfer;
}

static void committed_before_send(void) {
    count = limit = sends = 0;
    transfer = TRANSFER_ACCEPTED;
    StationPayload expected = first;
    StationResult result = station_dispatch(first.id, 36, true, first, simulate, &expected);
    CHECK(sends == 1 && count == 1 && !strcmp(saved[0], first.id));
    CHECK(result == DISPATCH_UNKNOWN);
}

static void failed_storage(void) {
    StationPayload expected = first;
    sends = 0;
    for (fault = OPEN; fault <= UNCERTAIN; fault++) {
        count = limit = 1;
        memcpy(saved[0], a, 37);
        StationResult result = station_dispatch(first.id, 36, true, first, simulate, &expected);
        CHECK(result == DISPATCH_UNKNOWN && !sends && !opened);
    }
    fault = 0;
    CHECK(count == 2 && !strcmp(saved[1], first.id));
    CHECK(station_dispatch(first.id, 36, true, first, simulate, &expected) == DISPATCH_UNKNOWN && !sends);
}

static void reboot_and_distinct_jobs(void) {
    // Start with only the committed NVS record from the previous boot.
    count = limit = 1;
    memcpy(saved[0], first.id, 37);
    sends = opens = writes = 0;
    transfer = TRANSFER_ACCEPTED;
    StationPayload expected = first;
    CHECK(station_dispatch(first.id, 36, true, first, simulate, &expected) == DISPATCH_UNKNOWN);
    CHECK(!sends && !writes && opens == 1);
    expected = second;
    CHECK(station_dispatch(second.id, 36, true, second, simulate, &expected) == DISPATCH_UNKNOWN);
    CHECK(sends == 1 && count == 2 && !strcmp(saved[1], second.id));
    expected = first;
    CHECK(station_dispatch(first.id, 36, true, first, simulate, &expected) == DISPATCH_UNKNOWN);
    CHECK(sends == 1 && writes == 1 && !strcmp(saved[0], first.id));
}

static void ambiguous_transfer(void) {
    count = limit = sends = 0;
    transfer = TRANSFER_UNCERTAIN;
    StationPayload expected = first;
    CHECK(station_dispatch(first.id, 36, true, first, simulate, &expected) == DISPATCH_UNKNOWN);
    CHECK(sends == 1 && count == 1);
    CHECK(station_dispatch(first.id, 36, true, first, simulate, &expected) == DISPATCH_UNKNOWN);
    CHECK(sends == 1 && !strcmp(saved[0], first.id));
}

static void printer_hold(void) {
    count = limit = sends = opens = 0;
    StationPayload expected = second;
    CHECK(station_dispatch(second.id, 36, false, second, simulate, &expected) == DISPATCH_BLOCKED);
    CHECK(!opens && !sends);
}

static StationTransfer unexpected(void *context, const StationPayload *payload) {
    (void)context;
    (void)payload;
    sends++;
    return TRANSFER_UNCERTAIN;
}

static void invalid_job(void) {
    sends = opens = count = limit = 0;
    StationPayload invalid = first;
    invalid.id[14] = '4';
    CHECK(station_dispatch(invalid.id, 36, true, invalid, unexpected, NULL) == DISPATCH_BLOCKED);
    CHECK(station_dispatch(NULL, 36, true, first, unexpected, NULL) == DISPATCH_BLOCKED);
    CHECK(station_dispatch(first.id, 35, true, first, unexpected, NULL) == DISPATCH_BLOCKED);
    CHECK(station_dispatch(first.id, 37, true, first, unexpected, NULL) == DISPATCH_BLOCKED);
    CHECK(!opens && !sends);
}

static void prepared_for_exact_job(void) {
    sends = opens = count = limit = 0;
    StationPayload invalid = first;
    invalid.bytes = NULL;
    CHECK(station_dispatch(first.id, 36, true, invalid, unexpected, NULL) == DISPATCH_BLOCKED);
    invalid = first;
    invalid.size = 0;
    CHECK(station_dispatch(first.id, 36, true, invalid, unexpected, NULL) == DISPATCH_BLOCKED);
    invalid = first;
    invalid.id[36] = 'x';
    CHECK(station_dispatch(first.id, 36, true, invalid, unexpected, NULL) == DISPATCH_BLOCKED);
    invalid = first;
    invalid.id[35] = '0';
    CHECK(station_dispatch(first.id, 36, true, invalid, unexpected, NULL) == DISPATCH_BLOCKED);
    CHECK(station_dispatch(first.id, 36, true, second, unexpected, NULL) == DISPATCH_BLOCKED);
    CHECK(!opens && !sends);
    CHECK(station_dispatch(first.id, 36, true, first, NULL, NULL) == DISPATCH_BLOCKED);
    CHECK(!opens && !sends);
}

static void rejected_before_send(void) {
    count = limit = sends = 0;
    transfer = REJECTED_BEFORE_SEND;
    StationPayload expected = first;
    CHECK(station_dispatch(first.id, 36, true, first, simulate, &expected) == DISPATCH_NOT_SENT);
    CHECK(station_dispatch(first.id, 36, true, first, simulate, &expected) == DISPATCH_UNKNOWN);
    CHECK(sends == 1 && count == 1);
}

int main(void) {
    malformed();
    reopen_and_preserve();
    storage_errors();
    shared_prefix_and_replay();
    damaged_history();
    damaged_index();
    uncertain_commit_and_overlap();
    capacity();
    count = limit = 0;
    CHECK(station_attempt_claim(a, 36) == ESP_OK);
    limit_errors();
    count = limit = 0;
    CHECK(station_attempt_claim(a, 36) == ESP_OK);
    CHECK(station_attempt_claim(b, 36) == ESP_OK);
    lost_last();
    committed_before_send();
    failed_storage();
    reboot_and_distinct_jobs();
    ambiguous_transfer();
    printer_hold();
    invalid_job();
    prepared_for_exact_job();
    rejected_before_send();
    return failures != 0;
}
