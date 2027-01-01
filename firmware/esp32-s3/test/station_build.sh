set -eu
dir=$(mktemp -d)
if idf.py -B "$dir" -D SDKCONFIG="$dir/sdkconfig" -D VIDEO_SYNC=ON -D STATION_BOOT_TAP=ON \
    reconfigure >"$dir/build.log" 2>&1; then echo "expected station-only BOOT option to be rejected"; exit 1; fi
grep -Fq "STATION_BOOT_TAP requires STATION_TRIAL=ON" "$dir/build.log"
refuses() {
    dir=$(mktemp -d)
    if idf.py -B "$dir" -D SDKCONFIG="$dir/sdkconfig" -D STATION_TRIAL=ON \
        -D STATION_CA="$2" -D STATION_MARKERS="$3" -D STATION_SNTP="$4" build >"$dir/build.log" 2>&1; then exit 1; fi
    grep -Fq -- "-D STATION_$1=" "$dir/build.log"
}
refuses CA "" "$2" time.test
refuses MARKERS "$1" "" time.test
refuses MARKERS "$1" "$1" time.test
refuses SNTP "$1" "$2" ""
refuses SNTP "$1" "$2" 'bad"clock'
dir=$(mktemp -d)
cp "$2" "$dir/station_markers.h"
idf.py -B "$dir" -D SDKCONFIG="$dir/sdkconfig" -D STATION_TRIAL=ON \
    -D STATION_CA="$1" -D STATION_MARKERS="$dir/station_markers.h" -D STATION_SNTP=time.test reconfigure >"$dir/build.log" 2>&1
cmp -s "$2" "$dir/station_markers.h"
