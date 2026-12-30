#pragma once
#include <stdbool.h>
#include <stddef.h>

// One NVS owner, initialized and serialized by the app. Wipe input and result after use.
// LF only, including the final LF in n. Send at most one line or fragment per call.
// ssid <1..32 bytes> | pass <8..63 printable ASCII> | host <DNS name:port>
// token <64 lowercase hex> | clear <ssid|pass|host|token|all> | status
// Mutates input. Static reply without LF, NULL while discarding fragments through LF.
enum { STATION_LINE_MAX = 265 };
const char *station_provision(char *line, size_t n);
// Use ssid/password with a separate SNTP server. host/port are for HTTPS only.
// Failure zeros out. Power loss before commit can leave old, new or missing data.
// Reads revalidate, but cannot detect a stale valid value. Reprovision after interruption.
typedef struct { char ssid[33], password[64], host[260]; unsigned short port; } StationSettings;
bool station_provision_read(StationSettings *out);
