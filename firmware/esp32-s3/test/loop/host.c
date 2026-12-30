#include "station_loop.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

#define ID "01a2b378-bb04-7072-91df-cfcf6d1aa32c"
static StationLoop loop;
static struct {
    bool unreadable, missing_token, offline, failed_start, reenter, saved, bad_hold;
    StationSettings settings;
    CycleResult result;
    int claims, sends, active, peak, logs;
    int64_t us;
    const char *reply;
    char trace[1024], log[256];
} f;

static void mark(char c) {
    size_t n = strlen(f.trace);
    assert(n + 1 < sizeof f.trace);
    f.trace[n] = c;
}
static bool held(void) { mark('h'); return f.saved || f.bad_hold; }
static const char *provision(char *line, size_t n) {
    mark('p'); assert(n && n <= STATION_LINE_MAX && line[n-1] == '\n'); return f.reply;
}
static bool settings(StationSettings *s) { mark('s'); *s = f.settings; return !f.unreadable; }
static bool token(void) { mark('t'); return !f.missing_token; }
static bool start(const char *ssid, const char *pass) {
    mark('n'); assert(!strcmp(ssid, f.settings.ssid) && !strcmp(pass, f.settings.password)); return !f.failed_start;
}
static bool ready(void) { mark('r'); return !f.offline; }
static int64_t now(void) { mark('m'); return f.us; }
static void log_line(const char *line) {
    assert(!strstr(line, "fake-") && !strstr(line, "fake.invalid"));
    mark('l'); f.logs++; assert(strlen(line) < sizeof f.log); strcpy(f.log, line);
}
static void tick(void);
static CycleResult cycle(const char *host, unsigned short port, bool *entered) {
    mark('c'); assert(!strcmp(host, "fake.invalid") && port == 443);
    if (++f.active > f.peak) f.peak = f.active;
    if (f.reenter) { f.reenter = false; tick(); }
    if (held()) f.result = (CycleResult){.outcome=CYCLE_HELD};
    else {
        mark('a'); f.claims++;
        if (*f.result.id) { mark('x'); f.sends++; *entered = true; }
    }
    f.us += 40; f.active--;
    return f.result;
}
static const StationLoopIO io = {held, provision, settings, token, start, ready, now, cycle, log_line};
static void line(const char *p) { while (*p) station_loop_step(&loop, &io, *p++); }
static void tick(void) { station_loop_step(&loop, &io, -1); }
static void reset(void) {
    memset(&f, 0, sizeof f);
    loop = (StationLoop){0};
    f.reply = "ok";
    f.settings = (StationSettings){"fake", "fake-pass", "fake.invalid", 443};
    f.result = (CycleResult){.outcome=CYCLE_CANDIDATE, .id=ID, .recorded=true};
}
static void check(int claims, int sends) {
    assert(f.peak <= 1 && !f.active && f.claims == claims && f.sends == sends);
}

static void boot_to_cycle(void) {
    reset(); tick();
    assert(!strcmp(f.trace, "hstn"));
    tick(); check(1, 1);
    assert(!strcmp(f.trace, "hstnmstrchaxlm"));
}

static void cycle_log(void) {
    reset(); tick(); tick();
    assert(f.logs == 1 && !strcmp(f.log, "candidate id=" ID " recorded=1 entered=1")); check(1, 1);
}

static void missing_settings(void) {
    for (int i = 0; i < 6; ++i) {
        reset();
        if (i == 0) f.unreadable = true;
        if (i == 1) *f.settings.ssid = 0;
        if (i == 2) *f.settings.host = 0;
        if (i == 3) f.settings.port = 0;
        if (i == 4) f.settings.password[7] = 0;
        if (i == 5) f.missing_token = true;
        tick(); tick();
        assert(!strpbrk(f.trace, "ncax")); check(0, 0);
    }
}

static void readiness(void) {
    reset(); tick(); f.offline = true; tick();
    assert(!strchr(f.trace, 'c')); check(0, 0);
    f.offline = false; tick(); check(1, 1);
    f.offline = true; f.us += STATION_POLL_US; tick(); check(1, 1);
    f.missing_token = true; f.offline = false; tick(); check(1, 1);
}

static void start_once(void) {
    reset(); f.failed_start = true; tick(); f.failed_start = false; tick(); tick();
    assert(!strcmp(f.trace, "hstn")); check(0, 0);
}

static void no_overlap(void) {
    reset(); f.reenter = true; tick(); tick();
    assert(f.peak == 1); check(1, 1);
}

static void poll_interval(void) {
    for (int empty = 0; empty < 2; ++empty) {
        reset();
        if (empty) f.result = (CycleResult){.outcome=CYCLE_NO_JOB};
        tick(); tick(); f.us += STATION_POLL_US - 1; tick();
        assert(f.claims == 1 && f.logs == 1); check(1, !empty);
        f.us++; f.result = (CycleResult){.outcome=CYCLE_NO_JOB}; tick();
        assert(f.logs == 2 && !strcmp(f.log, "empty id= recorded=0 entered=0")); check(2, !empty);
    }
}

static void stop_claiming(void) {
    const CycleOutcome stop[] = {CYCLE_CLAIM_UNKNOWN, CYCLE_CANDIDATE, CYCLE_UNKNOWN, CYCLE_NOT_SENT, CYCLE_INVALID_JOB};
    for (int i = 0; i < 5; ++i) {
        reset(); f.result.outcome = stop[i]; f.result.hold_failed = i == 1;
        if (!i || i >= 3) f.result = (CycleResult){.outcome=stop[i]};
        tick(); tick(); check(1, i == 1 || i == 2);
        if (i == 1) assert(strstr(f.log, "hold failed"));
        f.claims = f.sends = 0; f.us += STATION_POLL_US; tick(); tick();
        assert(f.logs == 1); check(0, 0);
    }
}

static void held_boot(void) {
    for (int bad = 0; bad <= 1; ++bad) {
        reset(); f.saved = !bad; f.bad_hold = bad; tick(); tick();
        assert(!strcmp(f.trace, "hl") && strstr(f.log, "staff confirmation needed"));
        f.saved = f.bad_hold = false; tick(); check(0, 0);
    }
}

static void held_reconnect(void) {
    reset(); tick(); f.offline = true; tick(); f.saved = true; f.offline = false; tick();
    assert(strstr(f.log, "staff confirmation needed")); check(0, 0);
    loop = (StationLoop){0}; tick(); tick(); check(0, 0);
    assert(!strpbrk(f.trace, "ax") && f.logs == 2);
    reset(); f.result.outcome = CYCLE_UNKNOWN; tick(); tick(); check(1, 1);
    f.saved = true; loop = (StationLoop){0}; tick(); tick(); check(1, 1);
}

static void whole_lines(void) {
    reset(); line("token fake-secret"); tick();
    assert(!strcmp(f.trace, "h")); check(0, 0);
    line("\n"); assert(!strcmp(f.trace, "hpl") && !strcmp(f.log, "ok"));
    assert(!memcmp(loop.line, (char[STATION_LINE_MAX]){0}, sizeof loop.line)); check(0, 0);
}

static void long_line(void) {
    reset();
    for (int i = 0; i < STATION_LINE_MAX; ++i) line("a");
    line("clear all\n");
    assert(!strcmp(f.trace, "hl") && !strcmp(f.log, "too long")); check(0, 0);
    for (int i = 1; i < STATION_LINE_MAX; ++i) line("a");
    line("\n"); assert(!strcmp(f.trace, "hlpl")); check(0, 0);
}

static void storage_failure(void) {
    for (int running = 0; running <= 1; ++running) {
        reset();
        if (running) { tick(); tick(); check(1, 1); f.claims = f.sends = 0; }
        f.reply = "storage failed"; line("token fake-secret\n");
        assert(!strcmp(f.log, "storage failed"));
        f.us += STATION_POLL_US; tick(); tick(); check(0, 0);
        assert(!strpbrk(strchr(f.trace, 'p'), "stncax"));
    }
}

static void changed_settings(void) {
    reset(); tick(); line("pass fake-change\n"); tick(); check(0, 0);
    assert(!strcmp(f.trace, "hstnpl"));
}

int main(void) {
    boot_to_cycle(); cycle_log(); missing_settings(); readiness(); start_once();
    no_overlap(); poll_interval(); stop_claiming(); held_boot(); held_reconnect();
    whole_lines(); long_line(); storage_failure(); changed_settings();
    puts("14 station loop tests passed");
}
