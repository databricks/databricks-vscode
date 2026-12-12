"""Stand-ins for pyspark's Spark Connect session and Databricks Connect's builder.

`SESSION_MODULE` keeps pyspark's own rule (pyspark/sql/connect/session.py, the
same in Databricks Connect 14.3 to 18.x): the first session created becomes
the process's default and the thread's active session, and a later one doesn't
replace them. `CONNECT_MODULE` caches one session per environment, as
`DatabricksSession.builder` does, so `withEnvironment(env).getOrCreate()`
builds a second session next to one built without it.
"""

SESSION_MODULE = '''
import threading


class SparkSession:
    _lock = threading.RLock()
    _default_session = None
    _active_session = threading.local()

    def __init__(self, env=None):
        self.env = env

    def sql(self, query):
        return "sql:" + query

    @classmethod
    def _set_default_and_active_session(cls, session):
        with cls._lock:
            if cls._default_session is None:
                cls._default_session = session
        if getattr(cls._active_session, "session", None) is None:
            cls._active_session.session = session

    @classmethod
    def getActiveSession(cls):
        return getattr(cls._active_session, "session", None)

    @classmethod
    def active(cls):
        return cls.getActiveSession() or cls._default_session

    @classmethod
    def _create(cls, env=None):
        session = cls(env)
        cls._set_default_and_active_session(session)
        return session
'''

CONNECT_MODULE = '''
from pyspark.sql.connect.session import SparkSession as _RemoteSparkSession

_cache = {}


class _Builder:
    def __init__(self):
        self._env = None

    def withEnvironment(self, env):
        self._env = env
        return self

    def getOrCreate(self):
        if self._env not in _cache:
            _cache[self._env] = _RemoteSparkSession._create(self._env)
        return _cache[self._env]


class _NewBuilder:
    def __get__(self, instance, owner):
        return _Builder()


class DatabricksSession:
    builder = _NewBuilder()
'''
