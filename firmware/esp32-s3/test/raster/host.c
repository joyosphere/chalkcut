#include "station_raster.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Keep guard bytes on both sides, even when advertising a smaller capacity.
int main(int argc, char **argv) {
    if (argc != 3) return 1;
    char storage[STATION_RASTER_SIZE + 4];
    memset(storage, '#', sizeof storage);
    char *out = storage + 1;
    char input[37] = {0};
    size_t length = fread(input, 1, sizeof input, stdin);
    const char *bits = input;
    if (!strcmp(argv[1], "no-input")) bits = NULL;
    if (!strcmp(argv[1], "no-output")) out = NULL;
    if (!strcmp(argv[1], "overlap")) bits = memcpy(out, input, length);
    size_t size = station_raster(bits, length, out, strtoul(argv[2], NULL, 10));
    printf("%zu\n", size);
    return fwrite(storage, 1, sizeof storage, stdout) == sizeof storage ? 0 : 1;
}
