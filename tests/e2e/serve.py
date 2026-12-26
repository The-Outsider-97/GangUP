"""The GangUP server for the browser test: lite agents, free ports, and phones that come over the loopback address (a test computer need not have a network).

    python3 tests/e2e/serve.py        prints one line of JSON with the port of the host page, then serves until it is ended
"""
import json
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
from slai import phones  # noqa: E402
from slai.server import serve  # noqa: E402

phones.AWAY_S = 2.0  # a minute is long for a test; tests_py/test_phones.py checks the real one

LOOPBACK = [{"address": "127.0.0.1", "name": "test", "virtual": False, "likely": True, "linkLocal": False}]

if __name__ == "__main__":
    scratch = tempfile.mkdtemp()
    srv = serve("127.0.0.1", 0, quiet=True, adaptive=os.path.join(scratch, "adaptive.json"), phones={"port": 0, "addresses": lambda: LOOPBACK})
    print(json.dumps({"port": srv.server_address[1]}), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        srv.phones.close()
