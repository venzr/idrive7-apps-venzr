#!/bin/sh
# import.sh - the history of Drag Timer, Virtual Dyno, Brake Test, G-Force and Flex Fuel, for the Performance app.
# Run once as root when the Store installs this item (component.json postInstall), or by hand over SSH.
#
# Every app on the head unit is a user of its own and cannot read another's folder, so this copies what those five apps
# saved into Performance's own folder (data/import/). Performance adds it to what it has itself (oldhistory.js).
# The old apps' files are only read: nothing of theirs is changed, moved or deleted, and no app or service is stopped.
OAP=${HISTORY_OAP:-/var/opt/public/oap}
NEW=venzr_performance
MAX_REC=${HISTORY_MAX_REC:-8000000}     # recordings copied, in bytes (an app may keep 20 MB in all)
MAX_FILE=5000000
MGR=$OAP/oap_12201
umask 077

say() { echo "history: $*"; }

# an installed app's user number: the app manager's registry, else its list
uid_of() {
    u=$(sed -n 's/.*"userId"[ ]*:[ ]*\([0-9][0-9]*\).*/\1/p' "$MGR/data/apps/$1.json" 2>/dev/null | head -n 1)
    [ -n "$u" ] || u=$(sed -n "s/^\([0-9][0-9]*\)=$1[ ]*\$/\1/p" "$MGR/security/uids.txt" 2>/dev/null | tail -n 1)
    echo "$u"
}
# its data folder, when there is one (a real folder, no link)
data_of() {
    u=$(uid_of "$1")
    [ -n "$u" ] && [ -d "$OAP/oap_$u/data" ] && [ ! -L "$OAP/oap_$u" ] && [ ! -L "$OAP/oap_$u/data" ] && echo "$OAP/oap_$u/data"
}
size_of() { wc -c < "$1" 2>/dev/null | tr -d ' '; }

to=$(data_of $NEW)
if [ -z "$to" ]; then
    say "Performance is not installed yet. Install it, then install this again."
    exit 1
fi
new_uid=$(uid_of $NEW)
new_gid=$(ls -nd "$to" | awk '{ print $4 }')

tmp=$(mktemp -d "$to/.import-XXXXXX") || { say "cannot write to Performance's folder"; exit 1; }
trap 'rm -rf "$tmp"' EXIT
n=0

take() {        # app id, its name, its files
    id=$1; name=$2; shift 2
    from=$(data_of "$id")
    if [ -z "$from" ]; then say "$name: not installed"; return; fi
    got=0
    for f in "$@" settings.json; do
        [ -f "$from/$f" ] && [ ! -L "$from/$f" ] || continue
        [ "$(size_of "$from/$f")" -le $MAX_FILE ] || { say "$name: $f is too large, left out"; continue; }
        mkdir -p "$tmp/$id"
        cp "$from/$f" "$tmp/$id/$f" || { say "cannot copy $name's $f (is the storage full?)"; exit 1; }
        [ "$f" = settings.json ] || got=$((got + 1))
    done
    # G-Force's recordings, the newest first, while they fit
    if [ "$id" = gforce ] && [ -f "$from/recordings/index.json" ] && [ ! -L "$from/recordings" ] && [ ! -L "$from/recordings/index.json" ]; then
        mkdir -p "$tmp/gforce/recordings"
        cp "$from/recordings/index.json" "$tmp/gforce/recordings/index.json" || exit 1
        sum=0; r=0; left=0
        for f in $(ls -t "$from/recordings" 2>/dev/null | grep '^[A-Za-z0-9_-]*\.csv$'); do
            [ -f "$from/recordings/$f" ] && [ ! -L "$from/recordings/$f" ] || continue
            b=$(size_of "$from/recordings/$f")
            if [ $((sum + b)) -gt "$MAX_REC" ]; then left=$((left + 1)); continue; fi
            cp "$from/recordings/$f" "$tmp/gforce/recordings/$f" || { say "cannot copy a recording (is the storage full?)"; exit 1; }
            sum=$((sum + b)); r=$((r + 1))
        done
        [ $r -gt 0 ] && got=$((got + 1))
        say "$name: $r recordings copied$([ $left -gt 0 ] && echo ", $left older ones left out for space")"
    fi
    if [ $got -gt 0 ]; then say "$name: history copied"; else say "$name: nothing saved yet"; fi
    n=$((n + got))
}

take draggy     "Drag Timer"   draggy_runs.json
take dyno       "Virtual Dyno" dyno_runs.json
take brake_test "Brake Test"   brake_runs.json
take gforce     "G-Force"      gforce_records.json
take flex_fuel  "Flex Fuel"    ethanol-history.json stations.json tank.json pulls.json bm3find.json

if [ $n -eq 0 ]; then say "no history found in the old apps: nothing to bring over"; exit 0; fi

# Performance's own from here on: it moves the files in and removes this folder
chown -R "$new_uid:$new_gid" "$tmp" && find "$tmp" -type d -exec chmod 770 {} \; && find "$tmp" -type f -exec chmod 660 {} \; ||
    { say "cannot hand the files to Performance"; exit 1; }
rm -rf "$to/import"
mv "$tmp" "$to/import" || { say "cannot put the files in place"; exit 1; }
trap - EXIT
sync
say "done. Open Performance: your history shows up within half a minute. The old apps still have theirs."
