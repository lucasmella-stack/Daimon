"""Route modules mounted by ``daimon_host.server.create_app()``.

Each module builds an ``APIRouter`` over the shared ``AppState`` so the
endpoints hot-swap backends without a restart.
"""
