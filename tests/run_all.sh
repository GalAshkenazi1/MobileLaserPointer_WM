#!/bin/sh
# Run every test suite. Usage: sh tests/run_all.sh
cd "$(dirname "$0")/.." || exit 1
status=0
node --check host.js && node --check phone.js && node --check host-exit.js || status=1
echo "== host harness";     node tests/host_harness.js --check       || status=1
echo "== put-down detector"; node tests/putdown_detector_test.js     || status=1
echo "== phone flow";       node tests/phone_flow_test.js            || status=1
echo "== exit button";      node tests/exit_button_test.js           || status=1
echo "== python (overlay launcher)"
python3 -m py_compile laser_overlay.py overlay_native.py mouse_backend.py || status=1
python3 -m unittest discover -s tests -p 'test_*.py' || status=1
[ $status -eq 0 ] && echo "ALL PASSED" || echo "SOME TESTS FAILED"
exit $status
