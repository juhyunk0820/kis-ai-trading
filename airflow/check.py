"""Isolated one-shot validation. Only a frozen, credential-free snapshot enters via stdin."""
import json
import pathlib
import subprocess
import sys
import time
import resource

def command(*args):
    start = time.monotonic()
    result = subprocess.run(list(args), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, timeout=210)
    if result.returncode:
        if fixture:
            print(result.stdout.decode(errors="replace")[-1800:], file=sys.stderr)
        raise RuntimeError("verification command failed")
    return round(time.monotonic() - start, 3)

def publication(folder):
    paths = list(pathlib.Path(folder).glob("published/*/record.json"))
    if len(paths) != 1:
        raise RuntimeError("expected one publication")
    return json.loads(paths[0].read_bytes())

def check():
    frozen = "/input/snapshot.json"
    pathlib.Path(frozen).write_bytes(raw)
    standalone = command("node", "src/evaluation-cli.ts", "run", "/work/reference", frozen)
    command("airflow", "db", "migrate")
    dag = command("airflow", "dags", "test", "kis_ai_evaluation", "-f", "/opt/evaluation/dags/kis_evaluation.py")
    expected = publication("/work/reference")
    actual = publication("/work/results")
    if expected != actual:
        raise RuntimeError("mismatch")
    result = actual["result"]
    print(json.dumps(dict(mode=result["mode"], matching=True, runs=result["runCount"],
                          records=len(result["records"]), standaloneSeconds=standalone,
                          dagSeconds=dag, peakChildKiB=resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)))

fixture = False
try:
    raw = sys.stdin.buffer.read(134217729)
    if len(raw) > 134217728:
        raise ValueError("input too large")
    mode = json.loads(raw)["mode"]
    if mode not in ("fixture", "paper"):
        raise ValueError("forbidden mode")
    fixture = mode == "fixture"
    check()
except Exception as exc:
    print("Evaluation check failed:", type(exc).__name__, file=sys.stderr)
    sys.exit(1)
