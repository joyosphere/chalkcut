#pragma once
#include <stddef.h>

#define STATION_RASTER_SIZE 1847

// 36 trusted row-major ASCII bits (1 = black). Ledger marker_bits use 0 for black:
// the integration boundary must invert them exactly once before this call,
// which cannot detect a missing or repeated inversion. Input may overlap output.
// Returns the field length without a NUL, or zero without changing output.
size_t station_raster(const char *bits, size_t length, char *out, size_t capacity);
