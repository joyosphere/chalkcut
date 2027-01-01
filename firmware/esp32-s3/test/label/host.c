#include <stdio.h>
#include <string.h>
#include "station_label.h"

int main(int argc, char **argv) {
    StationJob job = {0};
    if (argc != 4 || strlen(argv[1]) > sizeof job.id || strlen(argv[2]) >= sizeof job.marker_bits) return 2;
    const char *mode = argv[3];
    bool decode = !strcmp(mode, "valid") || mode[0] == '{';
    if (decode) {
        StationClaim claim = {0};
        StationMarker marker = {mode[0] == '{' ? "trial-6x6" : "trial", argv[2]};
        int len = mode[0] == '{' ? snprintf(claim.bytes, sizeof claim.bytes, "%s", mode) :
            snprintf((char *)claim.bytes, sizeof claim.bytes,
            "{\"jobId\":\"%s\",\"markerBits\":\"%s\",\"dictionaryVersion\":\"trial\"}", argv[1], argv[2]);
        if (len < 0 || (size_t)len >= sizeof claim.bytes) return 2;
        claim.length = len;
        if (!station_job_decode(TRIAL_BODY, &claim, &marker, 1, &job)) {
            printf("rejected");
            return 0;
        }
    } else {
        memcpy(job.id, argv[1], strlen(argv[1]));
        strcpy(job.marker_bits, argv[2]);
        if (!strcmp(mode, "unknown-member")) job.member = 'c';
    }

    char storage[STATION_LABEL_SIZE + 2], saved[sizeof storage];
    memset(storage, '#', sizeof storage);
    memcpy(saved, storage, sizeof saved);
    StationPayload payload = {.id = "old", .bytes = saved, .size = 3};
    unsigned char before[sizeof payload];
    memcpy(before, &payload, sizeof before);
    size_t capacity = STATION_LABEL_SIZE - (!strcmp(mode, "short") ? 1 : 0);
    size_t n = station_label(!strcmp(mode, "no-job") ? NULL : &job,
                             !strcmp(mode, "no-buffer") ? NULL : storage + 1, capacity,
                             !strcmp(mode, "no-payload") ? NULL : &payload);
    if (!decode) {
        printf("%zu %d %d", n, !memcmp(saved, storage, sizeof storage), !memcmp(before, &payload, sizeof before));
    } else {
        printf("%zu %zu %d %.37s\n", n, payload.size, payload.bytes == storage + 1, payload.id);
        if (n > STATION_LABEL_SIZE) return 2;
        fwrite(storage, 1, n + 2, stdout);
    }
    return 0;
}
