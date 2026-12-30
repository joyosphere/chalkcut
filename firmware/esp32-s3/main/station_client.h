#pragma once
#include <stddef.h>

typedef struct { const char *host, *ca_pem; unsigned short port; } StationServer;
typedef struct { size_t length; char bytes[512]; } StationClaim;
typedef enum { TRIAL_UNKNOWN, TRIAL_BODY, TRIAL_EMPTY, TRIAL_RECORDED } TrialResult;

TrialResult station_claim(StationServer server, StationClaim *out);
TrialResult station_report(StationServer server, const char *id, size_t length);
