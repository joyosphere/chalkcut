#pragma once
#include <stdbool.h>
#include "station_client.h"

typedef struct {
    const char *dictionary_version, *marker_bits;
} StationMarker;

// Bound both strings by the transport, independent of any particular dictionary.
typedef struct {
    char id[37];
    char marker_bits[sizeof ((StationClaim *)0)->bytes];
    char dictionary_version[sizeof ((StationClaim *)0)->bytes];
    char member; // 'a' or 'b' for a member label, zero for the original response fixture.
} StationJob;

// Supply the result and bytes of the same request, plus trusted NUL-terminated
// pairs. Keep output separate from inputs. On failure no job remains in out.
bool station_job_decode(TrialResult result, const StationClaim *claim,
                        const StationMarker *markers, size_t count, StationJob *out);
