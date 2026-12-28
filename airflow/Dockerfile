FROM node:26.14.0-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c AS node
FROM apache/airflow:3.4.1-python3.12@sha256:b988b8debfe3aa993395fb5d276547e50c0e4dd38f53ecac457cb38586b8e3e7
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/lib/x86_64-linux-gnu/libatomic.so.1* /usr/lib/x86_64-linux-gnu/
ENV AIRFLOW_HOME=/work/airflow AIRFLOW__CORE__DAGS_FOLDER=/opt/evaluation/dags \
    AIRFLOW__CORE__LOAD_EXAMPLES=False AIRFLOW__CORE__PARALLELISM=1 \
    AIRFLOW__CORE__EXECUTOR=LocalExecutor AIRFLOW__CORE__EXECUTION_API_SERVER_URL=http://127.0.0.1:8080/execution/ \
    AIRFLOW__CORE__DAGS_ARE_PAUSED_AT_CREATION=True \
    AIRFLOW__CORE__TEST_CONNECTION=Disabled AIRFLOW__CORE__HIDE_SENSITIVE_VAR_CONN_FIELDS=True \
    AIRFLOW__CORE__MAX_ACTIVE_RUNS_PER_DAG=1 AIRFLOW__CORE__MAX_ACTIVE_TASKS_PER_DAG=1 \
    AIRFLOW__LOGGING__LOGGING_LEVEL=WARNING AIRFLOW__CORE__LAZY_LOAD_PLUGINS=True \
    AIRFLOW__CORE__DAGBAG_IMPORT_TIMEOUT=60 AIRFLOW__SCHEDULER__ENABLE_HEALTH_CHECK=False
WORKDIR /opt/evaluation
COPY package.json ./
COPY src/evaluation.ts src/evaluation-store.ts src/evaluation-portfolio.ts src/nav-review.ts src/evaluation-cli.ts src/evaluation-types.ts ./src/
COPY airflow/dags/kis_evaluation.py ./dags/
COPY airflow/check.py ./
USER airflow
ENTRYPOINT ["python","/opt/evaluation/check.py"]
