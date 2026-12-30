#pragma once
#include <stdbool.h>
#include "station_observation.h"

// Zero once at boot. Serialize all operations for the printer, including claims.
typedef struct { bool seen; char active[36]; } StationHold;

// Check at startup and before every claim. On hold, id is the job or empty when
// unidentified or unreadable. After reboot, a lost namespace looks like first use.
bool station_hold_check(StationHold *boot, char id[37]);

// Only true permits dispatch for this 36-byte lowercase UUIDv7, once.
bool station_hold_set(StationHold *boot, const char *id, size_t length);

// Only for a claimed body that failed validation. No candidate can release it.
bool station_hold_unidentified(StationHold *boot);

// Finish once, with the live observation's terminal action, or OBS_UNKNOWN on
// any other exit. Only a recorded candidate for this attempt releases the hold.
bool station_hold_finish(StationHold *boot, const char *id, size_t length, StationAction result);
