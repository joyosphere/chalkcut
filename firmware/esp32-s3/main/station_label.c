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

// A one-dot block is narrower than one D glyph. Keep the ID for ^HV only.
static const char member_field[] = "^FO184,724^ADN,18,10^FB1,1^FN1^FS^FN1^FD";
// member-a@example.invalid or member-b@example.invalid, centred as 24 D glyphs.
#define MEMBER_END(letter) "^FS^FH_^HV1,36,JOB[,]_0D_0A,L^FS^FO256,724^ADN,18,10^FH_^FD" \
    "_6D_65_6D_62_65_72_2D_" letter "_40_65_78_61_6D_70_6C_65_2E_69_6E_76_61_6C_69_64^FS^PQ1^XZ"
static const char member_a[] = MEMBER_END("61"), member_b[] = MEMBER_END("62");
_Static_assert(AFTER_MARKER + sizeof member_field - 1 + 36 + sizeof member_a - 1 <= STATION_LABEL_SIZE,
               "member label fits the response buffer");

size_t station_label(const StationJob *job, char *out, size_t capacity, StationPayload *payload) {
    if (!job || !out || !payload || capacity < STATION_LABEL_SIZE ||
        job->id[36] || !station_uuid7(job->id) || job->marker_bits[36]) return 0;
    if (job->member && job->member != 'a' && job->member != 'b') return 0;

    char cells[36];
    for (size_t i = 0; i < sizeof cells; i++) {
        char bit = job->marker_bits[i];
        if (bit != '0' && bit != '1') return 0;
        cells[i] = bit == '0' ? '1' : '0'; // Ledger 0 and raster 1 both mean black.
    }

    // The raster also preserves output on failure. Only infallible copies follow.
    if (!station_raster(cells, sizeof cells, out + MARKER, STATION_RASTER_SIZE)) return 0;
    memcpy(out, prefix, MARKER);
    const char *end = job->member == 'a' ? member_a : member_b;
    size_t field_size = job->member ? sizeof member_field - 1 : sizeof middle - 1;
    size_t end_size = job->member ? sizeof member_a - 1 : sizeof suffix - 1;
    size_t id = AFTER_MARKER + field_size;
    memcpy(out + AFTER_MARKER, job->member ? member_field : middle, field_size);
    memcpy(out + id, job->id, 36);
    memcpy(out + id + 36, job->member ? end : suffix, end_size);
    memcpy(payload->id, job->id, sizeof payload->id);
    payload->bytes = out;
    payload->size = id + 36 + end_size;
    return payload->size;
}
