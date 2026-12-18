import os
import sys
import logging
from runpy import run_path

def load_env_file(env_file_path: str) -> None:
    """Applies the extension's env file (`EnvFile.ts`) to os.environ.

    One KEY=value per line, split at the first "=". An empty value unsets the
    variable: that is how the file keeps ambient credentials out. The file is
    UTF-8 whatever the locale is (cp1252 on Windows).
    """
    with open(env_file_path, "r", encoding="utf-8") as f:
        for line in f.read().splitlines():
            if not line.strip() or "=" not in line:
                continue
            key, value = line.split("=", 1)
            if value == "":
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def load_env_from_leaf(path: str) -> str:
    curdir = path if os.path.isdir(path) else os.path.dirname(path)
    env_file_path = os.path.join(curdir, ".databricks", ".databricks.env")
    if os.path.exists(env_file_path):
        load_env_file(env_file_path)
        return curdir
    parent = os.path.dirname(curdir)
    if parent == curdir:
        return curdir
    return load_env_from_leaf(parent)


def _hand_over_session_slots(injected):
    """Lets the first session the user's code builds become pyspark's default and active one.

    pyspark makes the first session created the process's default and the thread's active
    session, and a later one doesn't replace them. `SparkSession.active()` (a Python UDTF
    called directly, libraries) and pyspark's own `SparkSession.builder.getOrCreate()` return
    that session. The bootstrap builds `spark` before the user's code, so without this a session
    the user builds, say `DatabricksSession.builder.withEnvironment(env).getOrCreate()`, never
    takes those slots, and that work runs without the user's UDF dependencies. Under plain
    `python` the user's session is the first one.

    It wraps pyspark's private `_set_default_and_active_session` once: the next session other
    than `injected` empties the slots `injected` holds, puts the original back and takes them.
    Without that private API (no Spark Connect) it does nothing.
    """
    try:
        from pyspark.sql.connect.session import SparkSession as RemoteSparkSession
    except Exception:
        return
    original = RemoteSparkSession.__dict__.get("_set_default_and_active_session")
    if not isinstance(original, classmethod) or not all(
            hasattr(RemoteSparkSession, name) for name in ("_lock", "_default_session", "_active_session")):
        return

    def _set_default_and_active_session(cls, session):
        if session is not injected:
            RemoteSparkSession._set_default_and_active_session = original
            with cls._lock:
                if cls._default_session is injected:
                    cls._default_session = None
            if getattr(cls._active_session, "session", None) is injected:
                cls._active_session.session = None
        original.__func__(cls, session)

    RemoteSparkSession._set_default_and_active_session = classmethod(_set_default_and_active_session)


script = sys.argv[1]
sys.argv = sys.argv[1:]
logging.debug(f"Running {script}")
logging.debug(f"args: {sys.argv[1:]}")

try: 
    cur_dir = os.path.dirname(script)
except Exception as e:
    logging.error(f"Failed to get current directory: {e}")
    cur_dir = os.getcwd()

# Suppress grpc warnings coming from databricks-connect with newer version of grpcio lib
os.environ["GRPC_VERBOSITY"] = "NONE"
# Ensures that dbutils.notebook.entry_point.getDbutils().notebook().getContext().notebookPath().get() returns the correct path
os.environ["DATABRICKS_SOURCE_FILE"] = script

project_dir = load_env_from_leaf(cur_dir)

log_level = os.environ.get("DATABRICKS_VSCODE_LOG_LEVEL")
log_level = log_level if log_level is not None else "WARN"

logging.basicConfig(level=log_level)

db_globals = {}

from databricks.sdk.runtime import dbutils  # noqa: E402
db_globals['dbutils'] = dbutils

# "table", "sc", "sqlContext" are missing.
#
# The import and the session build are handled separately on purpose. A failure to
# import Databricks Connect (or pyspark) means the Python environment itself is
# broken and the user's own script will hit the same error, so it is surfaced. The
# most common cause is a standalone "pyspark" package installed alongside
# databricks-connect: the two share the pyspark namespace and overwrite each other,
# and the resulting Java/protobuf error otherwise gives no hint at the cause. A
# failure to *build* the session (no configured compute, auth) is left quiet — many
# scripts create their own session and never touch the injected one. The session it
# builds hands pyspark's default and active session slots to the first session the
# user's file builds (`_hand_over_session_slots`).
try:
    from pyspark.sql import functions as udf, SparkSession
    from databricks.connect import DatabricksSession
except Exception as e:
    logging.error(
        "Failed to import Databricks Connect: %s. This usually means the Python "
        "environment is misconfigured. A common cause is a standalone 'pyspark' "
        "package installed alongside databricks-connect: they share the pyspark "
        "package and overwrite each other, so if your project depends on a "
        "standalone pyspark, remove it and re-run 'Set up Python environment'.", e)
else:
    try:
        spark: SparkSession = DatabricksSession.builder.getOrCreate()
        sql = spark.sql
        db_globals['spark'] = spark
        db_globals['sql'] = sql
        db_globals['udf'] = udf
        _hand_over_session_slots(spark)
    except Exception as e:
        logging.debug(f"Failed to create DatabricksSession: {e}")

# We do this to prevent importing widgets implementation prematurely
# The widget import should prompt users to use the implementation
# which has ipywidget support.
def getArgument(*args, **kwargs):
    return dbutils.widgets.getArgument(*args, **kwargs)

db_globals['getArgument'] = getArgument

sys.path.insert(0, project_dir)
sys.path.insert(0, cur_dir)

run_path(script, init_globals=db_globals, run_name="__main__")
