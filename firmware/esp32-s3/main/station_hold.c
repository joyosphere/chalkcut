#include "station_hold.h"
#include "station_id.h"
#include "nvs.h"

enum { HELD = 'H', PENDING = 'P', CLEAR = 'C', UNIDENTIFIED = 'U' };

static char read_state(StationHold *boot, char id[37]) {
    id[0] = 0;
    nvs_handle_t h;
    esp_err_t err = nvs_open("cc_hold", NVS_READONLY, &h);
    if (err == ESP_ERR_NVS_NOT_FOUND && !boot->seen) return CLEAR;
    if (err != ESP_OK) return 0;
    boot->seen = true;
    char record[37];
    size_t size = sizeof record;
    err = nvs_get_blob(h, "job", record, &size);
    nvs_close(h);
    if (err != ESP_OK || size != sizeof record) return 0;
    if (!memcmp(record, (char[37]){UNIDENTIFIED}, 37)) return UNIDENTIFIED;
    if (!station_uuid7(record + 1)) return 0;
    if (record[0] == CLEAR) return CLEAR;
    if (record[0] != HELD && record[0] != PENDING) return 0;
    memcpy(id, record + 1, 36);
    id[36] = 0;
    return record[0];
}

bool station_hold_check(StationHold *boot, char id[37]) {
    return read_state(boot, id) != CLEAR;
}

static bool store(StationHold *boot, char state, const char *id) {
    nvs_handle_t h;
    if (nvs_open("cc_hold", NVS_READWRITE, &h) != ESP_OK) return false;
    boot->seen = true;
    char record[37] = {state};
    if (id) memcpy(record + 1, id, 36);
    esp_err_t err = nvs_set_blob(h, "job", record, sizeof record);
    if (err == ESP_OK) err = nvs_commit(h);
    nvs_close(h);
    return err == ESP_OK;
}

bool station_hold_set(StationHold *boot, const char *id, size_t length) {
    char saved[37];
    if (!id || length != 36 || !station_uuid7(id) || station_hold_check(boot, saved)) return false;
    if (!store(boot, HELD, id)) return false;
    memcpy(boot->active, id, 36);
    return true;
}

bool station_hold_unidentified(StationHold *boot) {
    char saved[37];
    return !station_hold_check(boot, saved) && store(boot, UNIDENTIFIED, NULL);
}

bool station_hold_finish(StationHold *boot, const char *id, size_t length, StationAction result) {
    if (!id || length != 36 || !station_uuid7(id) || memcmp(boot->active, id, 36)) return false;
    memset(boot->active, 0, sizeof boot->active);
    char saved[37];
    if (result != OBS_CANDIDATE || read_state(boot, saved) != HELD || memcmp(saved, id, 36))
        return false;
    // A write can reach flash even before commit. Keep the candidate held
    // until its own commit succeeds, then publish the release with the same ID.
    return store(boot, PENDING, saved) && store(boot, CLEAR, saved);
}
