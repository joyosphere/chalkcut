#include "station_raster.h"
#include <stdbool.h>
#include <string.h>

static const char prefix[] = "^FO96,84^GFA,46208,46208,76,";
static const char suffix[] = "^FS";
enum { SIDE = 8, DOTS = 76, HEX_PER_CELL = DOTS / 4, REPEATS = DOTS - 1 };

_Static_assert(sizeof prefix - 1 + SIDE * (SIDE * HEX_PER_CELL + REPEATS)
               + sizeof suffix - 1 == STATION_RASTER_SIZE, "marker field size");

size_t station_raster(const char *bits, size_t length, char *out, size_t capacity) {
    char cells[36];
    if (!bits || !out || length != sizeof cells || capacity < STATION_RASTER_SIZE) return 0;
    for (size_t i = 0; i < sizeof cells; i++) {
        if (bits[i] != '0' && bits[i] != '1') return 0;
        cells[i] = bits[i];
    }

    memcpy(out, prefix, sizeof prefix - 1);
    out += sizeof prefix - 1;
    size_t next = 0;
    for (int y = 0; y < SIDE; y++) {
        for (int x = 0; x < SIDE; x++) {
            bool border = !x || !y || x == SIDE - 1 || y == SIDE - 1;
            char bit = border ? '1' : cells[next++];
            memset(out, bit == '1' ? 'F' : '0', HEX_PER_CELL);
            out += HEX_PER_CELL;
        }
        memset(out, ':', REPEATS);
        out += REPEATS;
    }
    memcpy(out, suffix, sizeof suffix - 1);
    return STATION_RASTER_SIZE;
}
