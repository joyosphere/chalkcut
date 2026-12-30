#include <assert.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>
#include "esp_log.h"
#include "station_provision.h"
#include "station_token.h"

typedef struct { char bytes[300]; size_t n; } Blob;
static Blob saved[7] = {[4]={"jobs",4}, {"trial",5}, {"hold",4}}, pending[7], protected[3];
static const char *names[] = {"cc_net","cc_station","cc_jobs","chalkcut_e2p","hold"};
static const char *keys[] = {"ssid","pass","host","bearer","count","attempt","paused"};
static int failures, checks, writes, fault;
#define CHECK(x) do { checks++; if (!(x)) { failures++; fprintf(stderr, "%s:%d %s\n", __func__, __LINE__, #x); } } while (0)

int nvs_open(const char *name, nvs_open_mode_t mode, int *h) {
    (void)mode;
    memcpy(pending, saved, sizeof saved);
    for (*h = 0; *h < 5; ++*h) if (!strcmp(name, names[*h])) return ESP_OK;
    return ESP_ERR_INVALID_ARG;
}
static int index_of(int h, const char *key) {
    for (int i = 0; i < 7; i++) if (!strcmp(key, keys[i]) && h == (i < 3 ? 0 : i-2)) return i;
    assert(0);
}
int nvs_get_blob(int h, const char *key, void *data, size_t *n) {
    Blob b = saved[index_of(h,key)];
    if (!b.n) return ESP_ERR_NVS_NOT_FOUND;
    if (*n < b.n) return ESP_ERR_NVS_INVALID_LENGTH;
    memcpy(data, b.bytes, *n = b.n);
    return fault == 3 ? 9 : ESP_OK;
}
int nvs_set_blob(int h, const char *key, const void *data, size_t n) {
    Blob *b = &pending[index_of(h,key)]; writes++;
    assert(n <= sizeof b->bytes);
    memcpy(b->bytes, data, b->n = n);
    return fault == 1 ? 9 : ESP_OK;
}
int nvs_erase_key(int h, const char *key) {
    Blob *b = &pending[index_of(h,key)]; writes++;
    if (!b->n) return ESP_ERR_NVS_NOT_FOUND;
    b->n = 0;
    return ESP_OK;
}
int nvs_commit(int h) {
    (void)h;
    if (fault == 4) return 9;
    if (fault == 2) { fault = 0; return 9; }
    memcpy(saved, pending, sizeof saved);
    return ESP_OK;
}
void nvs_close(int h) { (void)h; memset(pending, 0, sizeof pending); }

static Blob values[128];
static int count;
static void secrecy(const char *s) {
    for (int i = 0; i < count; i++)
        for (size_t j = 4; j <= values[i].n; j++)
            for (size_t k = 4; k <= strlen(s); k++)
                if (!memcmp(s+k-4, values[i].bytes+j-4, 4)) { CHECK(false); return; }
}
void record(const char *tag, const char *fmt, ...) {
    char msg[512]; va_list args; va_start(args, fmt);
    int n = vsnprintf(msg, sizeof msg, fmt, args);
    va_end(args);
    assert(n >= 0 && (size_t)n < sizeof msg);
    secrecy(tag); secrecy(msg);
}
static void send_line(char *line, size_t n, const char *reply, int at) {
    char *v = memchr(line,' ',n);
    if (v && (n < 6 || memcmp(line,"clear ",6))) {
        size_t len = n - (size_t)(++v-line) - (line[n-1] == '\n');
        assert(count < 128 && len <= sizeof values[0].bytes);
        memcpy(values[count].bytes,v,len);
        values[count++].n = len;
    }
    int before = writes;
    const char *s = station_provision(line, n);
    if (s) secrecy(s);
    CHECK(!memcmp(saved+4, protected, sizeof protected));
    if (!reply || strcmp(reply,"ok")) CHECK(writes == before || (reply && !strcmp(reply,"storage failed")));
    if (!(s && reply ? !strcmp(s,reply) : s == reply)) { failures++; fprintf(stderr, "reply:%d expected %s\n", at, reply ? reply : "silence"); }
    checks++;
}
#define SEND(line,reply) send_line((char[]){line}, sizeof(line)-1, reply, __LINE__)
static void set(int i, const char *value, const char *reply, int at) {
    char line[320];
    size_t n = snprintf(line, sizeof line, "%s %s\n", i == 3 ? "token" : keys[i], value);
    assert(n < sizeof line);
    send_line(line,n,reply,at);
}
#define SET(i,v,r) set(i,v,r,__LINE__)
static void absent(int i) {
    StationSettings out, zero = {0};
    char token[65], empty[65] = {0};
    memset(&out,1,sizeof out); memset(token,1,sizeof token);
    if (i == 3) CHECK(station_token_read(token) != ESP_OK && !memcmp(token,empty,65));
    else CHECK(!station_provision_read(&out) && !memcmp(&out,&zero,sizeof out));
}
int main(void) {
    char other[65], token[66], pass[65], ssid[34], host[262];
    memset(token,'b',64); token[64] = 0; memset(other,'a',64); other[64] = 0;
    memset(pass,'P',63); pass[63] = 0; memset(ssid,'S',32); ssid[32] = 0;
    snprintf(host,sizeof host,"%063d.%063d.%063d.%061d:65535",1,2,3,4);
    const char *first[] = {ssid,pass,host,token}, *next[] = {"Z","FAKE !@#","demo.invalid:1",other};
    memcpy(protected,saved+4,sizeof protected);
    absent(0);
    SEND("status\n","not set,not set,not set,not set");
    for (int i=0; i<4; i++) SET(i,first[i],"ok");
    for (int round=0; round<2; round++) {
        const char **want = round ? next : first;
        memset(pending,0,sizeof pending);
        for (int i=0; i<4; i++) CHECK(saved[i].n == strlen(want[i]) && !memcmp(saved[i].bytes,want[i],saved[i].n));
        StationSettings out = {0};
        CHECK(station_provision_read(&out) && !strcmp(out.ssid,want[0]) && !strcmp(out.password,want[1]));
        CHECK(out.port == (round ? 1 : 65535) && strlen(out.host) == strcspn(want[2],":") && !strncmp(out.host,want[2],strlen(out.host)));
        char readback[65];
        CHECK(station_token_read(readback) == ESP_OK && !strcmp(readback,want[3]));
        SEND("status\n","set,set,set,set");
        if (!round) for (int i=0; i<4; i++) SET(i,next[i],"ok");
    }
    SEND("clear ssid\n","ok"); SEND("status\n","not set,set,set,set"); absent(0);
    SEND("clear pass\n","ok"); SEND("status\n","not set,not set,set,set");
    SEND("clear host\n","ok"); SEND("status\n","not set,not set,not set,set");
    SEND("clear token\n","ok"); absent(3);
    for (int i=0; i<4; i++) memcpy(saved[i].bytes,next[i],saved[i].n = strlen(next[i]));
    for (int i=0; i<3; i++) {
        Blob original = saved[i];
        saved[i].bytes[0] = 0; absent(i);
        saved[i].n = 0; absent(i);
        saved[i] = original;
    }
    fault = 3; absent(0); SEND("status\n","storage failed"); fault = 0;
    for (int i=0; i<4; i++) for (int error=1; error<=4; error*=2) {
        fault = error; SET(i,first[i],"storage failed"); fault = 0;
        if (error == 4) { absent(0); SEND("status\n","storage failed"); }
        else absent(i);
        SET(i,next[i],"ok"); SEND("status\n","set,set,set,set");
    }
    fault = 2; SEND("clear all\n","storage failed"); fault = 0;
    CHECK(saved[0].n && !saved[1].n && !saved[2].n && !saved[3].n);
    SEND("clear all\n","ok"); SEND("clear all\n","ok");
    for (int i=0; i<4; i++) CHECK(!saved[i].n);
    SEND("status\n","not set,not set,not set,not set");
    SEND("ssid\n","malformed value"); SEND("status FAKE\n","unknown command");
    SEND("read HIDE\n","unknown command"); SEND("clear jobs\n","unknown command");
    SEND("ssid A\0B\n","malformed value"); SEND("pass WRONG\t!!\n","malformed value");
    for (int i=0; i<4; i++) { SET(i,"","malformed value"); SET(i,"FAKE\177BAD","malformed value"); }
    SET(1,"SHORT!!","malformed value"); SET(3,token+1,"malformed value");
    SEND("pass AAAAAAA\200\n","malformed value"); SEND("ssid X\nclear all\n","malformed value");
    token[1]='F'; SET(3,token,"malformed value");
    const char *bad[] = {"x","a:0","x:65536","x:65537","x:1x","x:","x/y:4","-a:5","a-:5","x..y:3",":5","x\r:3",NULL};
    for (int i=0; bad[i]; i++) SET(2,bad[i],"malformed value");
    strcat(ssid,"S"); strcat(pass,"P"); strcat(token,"a"); strcat(host,"9");
    for (int i=0; i<4; i++) SET(i,first[i],"too long");
    SET(2,host+1,"malformed value");
    strcpy(host+253,"5:1"); SET(2,host,"malformed value");
    SET(2,"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:5","malformed value");
    SET(0,next[0],"ok");
    char long_line[300]; memset(long_line,'Q',sizeof long_line);
    send_line(long_line,sizeof long_line,"too long",__LINE__);
    SEND("more",NULL); SEND("clear all\n",NULL);
    SEND("clear all","malformed value"); SEND("ssid X\n",NULL);
    SEND("status\n","set,not set,not set,not set");
    printf("%d checks, %d failures\n",checks,failures);
    return failures != 0;
}
