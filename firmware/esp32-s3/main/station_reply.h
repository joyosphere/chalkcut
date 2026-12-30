#pragma once
#include "station_observation.h"
#include <stdbool.h>

typedef struct {
    StationEvent event;
    uint32_t first, last;
} StationReply;

// Zero-initialize once per observation. 92 bytes, including one ~HS (82 bytes)
// or ^HV (up to 43). ZPL Programming Guide pp. 233–235: diagnostic flag g
// or bit 5 of mmm means error here, even though p. 235 omits ZD421.
typedef struct {
    uint32_t first, last;
    char bytes[82];
    uint8_t used;
    bool stopped;
} StationReplyParser;

// Feed each byte in order with its IN transfer number. True emits one reply.
// first/last are inclusive transfer numbers, not proof of query origin.
// Caller supplies at_us and query_us. Copy id before the next call.
// MALFORMED is terminal: further calls return false, with no resynchronization.
bool station_reply_byte(StationReplyParser *s, uint8_t byte, uint32_t transfer, StationReply *out);
// At observation end only, report a truncated reply using its actual range.
bool station_reply_end(StationReplyParser *s, StationReply *out);
