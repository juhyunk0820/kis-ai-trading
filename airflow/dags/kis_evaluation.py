"""Manual, offline evaluation of one read-only snapshot. No broker or trading DB access."""
import errno
import json
import os
import re
import subprocess
from datetime import datetime, timedelta, timezone

from airflow.sdk import dag, task

try:
    from airflow.sdk.exceptions import AirflowFailException
except ImportError:  # Earlier Airflow 3.x releases.
    from airflow.exceptions import AirflowFailException


SNAPSHOT = "/input/snapshot.json"
WORKSPACE = "/work/results"
CLI = "/opt/evaluation/src/evaluation-cli.ts"
REVISION = re.compile(r"[0-9a-f]{64}")


@task(show_return_value_in_logs=False)
def evaluate(stage: str, revision: str | None = None) -> str:
    """Pass only the frozen input fingerprint between tasks."""
    if stage == "freeze_inputs":
        argument = SNAPSHOT
    elif isinstance(revision, str) and REVISION.fullmatch(revision):
        argument = revision
    else:
        raise AirflowFailException("Missing or invalid evaluation revision")

    try:
        process = subprocess.run(
            ["node", CLI, stage, WORKSPACE, argument],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=90,
            env={"PATH": os.environ.get("PATH", os.defpath), "TZ": "UTC", "LANG": "C.UTF-8"},
        )
    except subprocess.TimeoutExpired:
        raise RuntimeError("Evaluation process timed out") from None
    except OSError as exc:
        if exc.errno in (errno.EAGAIN, errno.EINTR, errno.EBUSY, errno.ETIMEDOUT):
            raise RuntimeError("Temporary evaluation process failure") from None
        raise AirflowFailException("Cannot start evaluation process") from None

    # A rejected input, conflicting publication or bad response needs inspection.
    # Never include process output or arbitrary JSON in Airflow exceptions or XCom.
    if process.returncode != 0:
        raise AirflowFailException("Evaluation stage failed")
    try:
        response = json.loads(process.stdout)
    except ValueError:
        raise AirflowFailException("Invalid evaluation response") from None
    if not isinstance(response, dict) or response.get("stage") != stage:
        raise AirflowFailException("Evaluation stage mismatch")
    actual = response.get("revision")
    if not isinstance(actual, str) or not REVISION.fullmatch(actual) or (revision and actual != revision):
        raise AirflowFailException("Evaluation revision mismatch")
    return actual


@dag(
    dag_id="kis_ai_evaluation",
    schedule=None,
    start_date=datetime(2026, 1, 1, tzinfo=timezone.utc),
    catchup=False,
    max_active_runs=1,
    max_active_tasks=1,
    default_args={
        "retries": 2,
        "retry_delay": timedelta(seconds=15),
        "execution_timeout": timedelta(minutes=2),
    },
)
def kis_ai_evaluation():
    revision = evaluate.override(task_id="freeze_inputs")("freeze_inputs")
    for stage in ("link_outcomes", "score_horizons", "validate_results", "publish_revision"):
        revision = evaluate.override(task_id=stage)(stage, revision)


evaluation_dag = kis_ai_evaluation()
