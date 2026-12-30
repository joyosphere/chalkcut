#include <stdio.h>
#include <string.h>
#include "station_label.h"

int main(int argc, char **argv) {
    StationJob job = {0};
    if (argc != 4 || strlen(argv[1]) > sizeof job.id || strlen(argv[2]) >= sizeof job.marker_bits) return 2;
    const char *mode = argv[3];
    if (!strcmp(mode, "valid")) {
        StationClaim claim = {0};
        StationMarker marker = {"trial", argv[2]};
        int len = snprintf((char *)claim.bytes, sizeof claim.bytes,
            "{\"jobId\":\"%s\",\"markerBits\":\"%s\",\"dictionaryVersion\":\"trial\"}", argv[1], argv[2]);
        if (len < 0 || (size_t)len >= sizeof claim.bytes) return 2;
        claim.length = len;
        if (!station_job_decode(TRIAL_BODY, &claim, &marker, 1, &job)) return 2;
    } else {
        memcpy(job.id, argv[1], strlen(argv[1]));
        strcpy(job.marker_bits, argv[2]);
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
    if (strcmp(mode, "valid")) {
        printf("%zu %d %d", n, !memcmp(saved, storage, sizeof storage), !memcmp(before, &payload, sizeof before));
    } else {
        printf("%zu %zu %d %.37s\n", n, payload.size, payload.bytes == storage + 1, payload.id);
        fwrite(storage, 1, sizeof storage, stdout);
    }
    return 0;
}
