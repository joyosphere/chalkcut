#pragma once
#include "station_dispatch.h"
#include "station_job.h"

#define STATION_LABEL_SIZE 4635

// Pass a decoded job and separate storage for bytes and payload. Keep the bytes
// alive and immutable while using the payload. No trailing NUL in the label.
// Returns its size, or zero without changing either output.
size_t station_label(const StationJob *job, char *out, size_t capacity, StationPayload *payload);
