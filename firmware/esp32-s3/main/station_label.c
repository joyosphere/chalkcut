#include "station_label.h"
#include "station_id.h"
#include "station_raster.h"
#include "station_label_template.h"
#include <string.h>

enum {
    MARKER = sizeof prefix - 1,
    AFTER_MARKER = MARKER + STATION_RASTER_SIZE,
    ID = AFTER_MARKER + sizeof middle - 1,
    AFTER_ID = ID + 36
};
_Static_assert(AFTER_ID + sizeof suffix - 1 == STATION_LABEL_SIZE, "response label size");

size_t station_label(const StationJob *job, char *out, size_t capacity, StationPayload *payload) {
    if (!job || !out || !payload || capacity < STATION_LABEL_SIZE ||
        job->id[36] || !station_uuid7(job->id) || job->marker_bits[36]) return 0;

    char cells[36];
    for (size_t i = 0; i < sizeof cells; i++) {
        char bit = job->marker_bits[i];
        if (bit != '0' && bit != '1') return 0;
        cells[i] = bit == '0' ? '1' : '0'; // Ledger 0 and raster 1 both mean black.
    }

    // The raster also preserves output on failure. Only infallible copies follow.
    if (!station_raster(cells, sizeof cells, out + MARKER, STATION_RASTER_SIZE)) return 0;
    memcpy(out, prefix, MARKER);
    memcpy(out + AFTER_MARKER, middle, sizeof middle - 1);
    memcpy(out + ID, job->id, 36);
    memcpy(out + AFTER_ID, suffix, sizeof suffix - 1);
    memcpy(payload->id, job->id, sizeof payload->id);
    payload->bytes = out;
    payload->size = STATION_LABEL_SIZE;
    return payload->size;
}
