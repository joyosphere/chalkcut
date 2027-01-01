#include <string.h>
#include "station_job.h"
#include "station_id.h"

typedef struct {
    const char *next, *end;
} Cursor;

static void whitespace(Cursor *c) {
    while (c->next < c->end && memchr(" \t\r\n", *c->next, 4)) c->next++;
}

static bool take(Cursor *c, char token) {
    whitespace(c);
    if (c->next == c->end || *c->next != token) return false;
    c->next++;
    return true;
}

// The trial server sends plain identifiers, never JSON escapes or ZPL commands.
static bool identifier(Cursor *c, char *dest, size_t capacity) {
    if (!take(c, '"')) return false;
    size_t n = 0;
    while (c->next < c->end && *c->next != '"') {
        char ch = *c->next++;
        if (n + 1 >= capacity ||
            !((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
              (ch >= '0' && ch <= '9') || ch == '-' || ch == '_' || ch == '.')) return false;
        dest[n++] = ch;
    }
    dest[n] = 0;
    return n && take(c, '"');
}

static bool parse(Cursor c, StationJob *job) {
    if (!take(&c, '{')) return false;
    do {
        char key[sizeof "dictionaryVersion"];
        if (!identifier(&c, key, sizeof key) || !take(&c, ':')) return false;
        // Values cannot be empty, so a populated field also marks a duplicate.
        if (!strcmp(key, "jobId")) {
            if (job->id[0] || !identifier(&c, job->id, sizeof job->id)) return false;
        } else if (!strcmp(key, "markerBits")) {
            if (job->marker_bits[0] || !identifier(&c, job->marker_bits, sizeof job->marker_bits)) return false;
        } else if (!strcmp(key, "dictionaryVersion")) {
            if (job->dictionary_version[0] ||
                !identifier(&c, job->dictionary_version, sizeof job->dictionary_version)) return false;
        } else if (!strcmp(key, "memberKey")) {
            char value[sizeof "member-a"];
            if (job->member || !identifier(&c, value, sizeof value)) return false;
            if (!strcmp(value, "member-a")) job->member = 'a';
            else if (!strcmp(value, "member-b")) job->member = 'b';
            else return false;
        } else return false;
    } while (take(&c, ','));
    if (!job->id[0] || !job->marker_bits[0] || !job->dictionary_version[0] || !take(&c, '}')) return false;
    whitespace(&c);
    return c.next == c.end;
}

static bool trusted(const StationJob *job, const StationMarker *markers, size_t count) {
    const char *bits = job->marker_bits;
    size_t length = strspn(bits, "01");
    size_t side = 1;
    while (side * side < length) side++;
    if (bits[length] || side * side != length) return false;
    for (size_t i = 0; i < count; i++) {
        if (markers[i].dictionary_version && markers[i].marker_bits &&
            !strcmp(markers[i].dictionary_version, job->dictionary_version) &&
            !strcmp(markers[i].marker_bits, bits)) return true;
    }
    return false;
}

bool station_job_decode(TrialResult result, const StationClaim *claim,
                        const StationMarker *markers, size_t count, StationJob *out) {
    if (!out) return false;
    memset(out, 0, sizeof *out);
    if (result != TRIAL_BODY || !claim || !markers || !count ||
        !claim->length || claim->length > sizeof claim->bytes) return false;
    Cursor body = {claim->bytes, claim->bytes + claim->length};
    if (parse(body, out) && strlen(out->id) == 36 && station_uuid7(out->id) &&
        trusted(out, markers, count)) return true;
    memset(out, 0, sizeof *out);
    return false;
}
