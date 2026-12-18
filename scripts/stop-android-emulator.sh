#!/bin/sh
# CI only: stop the Android emulator within a fixed time, then force-kill it.
# ReactiveCircus/android-emulator-runner runs `adb emu kill` after the script and waits for the
# step's processes to end; an emulator that ignores it held a job until its time limit (a run
# whose tests had all passed). Run this as the last command of the action's script, so the
# action's own teardown finds nothing left to wait for. It never fails the job.
port="${EMULATOR_PORT:-5554}"
timeout 20 adb -s "emulator-$port" emu kill >/dev/null 2>&1
for _ in $(seq 1 30); do
  pgrep -f 'qemu-system|emulator/emulator' >/dev/null || exit 0
  sleep 1
done
echo "Emulator still running 30s after 'emu kill'; sending SIGKILL."
pkill -9 -f 'qemu-system|emulator/emulator'
sleep 2
exit 0
