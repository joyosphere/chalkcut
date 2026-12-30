#pragma once
#include <stdbool.h>
#include <string.h>

static inline bool station_uuid7(const char *id) {
    for (int i = 0; i < 36; i++) {
        char c = id[i];
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (c != '-') return false;
        } else if (!(c >= '0' && c <= '9') && !(c >= 'a' && c <= 'f')) {
            return false;
        }
    }
    return id[14] == '7' && strchr("89ab", id[19]) != NULL;
}
