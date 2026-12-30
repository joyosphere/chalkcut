#define main client_suite
#include "host.c"
#undef main

// The compiler calls these observers before the automatic arrays expire.
static bool token_zero, request_zero, no_tls;
static void observe_token(char (*v)[65]) { token_zero = !memcmp(*v, (char[65]){0}, 65); }
static void observe_request(char (*v)[512]) { request_zero = !memcmp(*v, (char[512]){0}, 512); }
#define esp_tls_init() (no_tls ? NULL : esp_tls_init())
#include "observed.c"

#define VERIFY(name, call) do { \
    token_zero = request_zero = false; \
    CHECK(name, call); CHECK(name##_token, token_zero); CHECK(name##_request, request_zero); \
} while (0)

int main(void) {
    char large[513];
    memset(large, 'a', 512);
    large[512] = 0;
    VERIFY(invalid, station_claim((StationServer){0}, &claim) == TRIAL_UNKNOWN);
    fault = MISSING;
    VERIFY(missing, station_claim(server, &claim) == TRIAL_UNKNOWN);
    fault = NORMAL;
    VERIFY(truncated, station_claim((StationServer){large, "test", 443}, &claim) == TRIAL_UNKNOWN);
    no_tls = true;
    VERIFY(init, station_claim(server, &claim) == TRIAL_UNKNOWN);
    no_tls = false;
    fault = SHORT;
    VERIFY(short_write, receive(EMPTY, TRIAL_UNKNOWN, ""));
    fault = NORMAL;
    VERIFY(success, report(EMPTY, TRIAL_RECORDED));
    printf("%d tests, %d failed\n", tests, failures);
    return failures != 0;
}
