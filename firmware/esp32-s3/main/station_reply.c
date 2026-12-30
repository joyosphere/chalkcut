#include "station_reply.h"

_Static_assert(sizeof(StationReplyParser) == 92, "reply state size");

// D: digit, B: bit, R: print mode. E: error bit, W: work bit, P: work count.
// All other bytes (including constant fields) must match literally.
static const char layout[] =
    "\002DDD,E,E,DDDD,PPP,E,E,W,000,E,E,E\003\r\n"
    "\002DDD,D,E,E,B,R,D,W,PPPPPPPP,1,DDD\003\r\n"
    "\002DDDD,B\003\r\n";
_Static_assert(sizeof layout - 1 == sizeof ((StationReplyParser *)0)->bytes, "HS length");

static bool matches(char field, uint8_t byte) {
    switch (field) {
    case 'R':
        if (byte == 'K' || byte == 'S' || byte == 'A') return true;
        // fall through
    case 'D': case 'P':
        return byte >= '0' && byte <= '9';
    case 'B': case 'E': case 'W':
        return byte == '0' || byte == '1';
    default:
        return byte == field;
    }
}

static StationEventKind classify(const char *bytes) {
    const char *m = bytes + 37; // Second string, after STX.
    int settings = 100 * (m[0] - '0') + 10 * (m[1] - '0') + (m[2] - '0');
    if (settings > 255) return OBS_MALFORMED;
    if (settings & 32) return OBS_HS_ERROR;
    bool pending = false;
    for (size_t i = 0; i < sizeof layout - 1; ++i) {
        if (bytes[i] == '0') continue;
        if (layout[i] == 'E') return OBS_HS_ERROR;
        if (layout[i] == 'W' || layout[i] == 'P') pending = true;
    }
    return pending ? OBS_HS_PENDING : OBS_HS_CLEAN;
}

static bool emit(StationReplyParser *s, StationReply *out, StationEventKind kind) {
    *out = (StationReply){.event.kind = kind, .first = s->first, .last = s->last};
    if (kind == OBS_HV) {
        out->event.id = s->bytes + 4;
        out->event.length = s->used - 7;
    }
    s->used = 0;
    s->stopped = kind == OBS_MALFORMED;
    return true;
}

bool station_reply_byte(StationReplyParser *s, uint8_t byte, uint32_t transfer, StationReply *out) {
    if (s->stopped) return false;
    if (!s->used) s->first = transfer;
    s->last = transfer;
    size_t i = s->used++;
    s->bytes[i] = (char)byte;
    if (s->bytes[0] == 2) {
        if (!matches(layout[i], byte)) return emit(s, out, OBS_MALFORMED);
        return s->used == sizeof s->bytes && emit(s, out, classify(s->bytes));
    }

    if (i < 4) {
        if (byte != "JOB["[i]) return emit(s, out, OBS_MALFORMED);
    } else if (s->bytes[i - 1] == '\r') {
        return emit(s, out, byte == '\n' ? OBS_HV : OBS_MALFORMED);
    } else if (s->bytes[i - 1] == ']') {
        if (byte != '\r') return emit(s, out, OBS_MALFORMED);
    } else if (byte == ']') {
        if (i == 4) return emit(s, out, OBS_MALFORMED);
    } else if (i >= 4 + 36 || byte == '[' || byte == 2 || byte == '\r' || byte == '\n') {
        return emit(s, out, OBS_MALFORMED);
    }
    return false;
}

bool station_reply_end(StationReplyParser *s, StationReply *out) {
    return s->used && emit(s, out, OBS_MALFORMED);
}
