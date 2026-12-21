---
name: create-fastapi-app
description: Generate a FastAPI application template with project-specific configuration. Use when creating new FastAPI applications.
user-invocable: false
argument-hint: "[app-name]"
---

Create FastAPI app: $ARGUMENTS

## Project Context (Auto-Detected)

- **Python Version**: !`python --version 2>/dev/null || echo "Python 3.x"`
- **Project Root**: !`basename $(git rev-parse --show-toplevel 2>/dev/null) || echo "project"`
- **Database**: !`grep -r "sqlalchemy\|asyncpg\|psycopg" pyproject.toml requirements.txt 2>/dev/null | head -1 | grep -oE 'sqlalchemy|asyncpg|psycopg' || echo "Not detected"`
- **Redis**: !`grep -r "redis" pyproject.toml requirements.txt 2>/dev/null | head -1 | grep -oE 'redis' || echo "Not detected"`
- **Existing Structure**: !`ls -la 2>/dev/null | grep -E 'app|src|backend' | head -3 | awk '{print $NF}' || echo "No app/src/backend found"`
- **Current Dependencies**: !`grep -r "fastapi\|uvicorn\|pydantic" pyproject.toml requirements.txt 2>/dev/null | head -3 || echo "No FastAPI deps found"`

## Your Task

Create a production-ready FastAPI application: **$ARGUMENTS**

Review the auto-detected project context above, then customize the template below with your application's routes, middleware, and database configuration.

## FastAPI Application Template

Generate a production-ready FastAPI application with the following structure:

```python
"""
$ARGUMENTS - FastAPI Production Application

Generated: !`date +%Y-%m-%d`
Python: !`python --version 2>/dev/null | cut -d' ' -f2 || echo "3.x"`
"""

import uuid
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from functools import lru_cache

!`grep -q "redis" pyproject.toml requirements.txt 2>/dev/null && echo "import redis.asyncio as redis" || echo "# Redis not detected - install redis if needed"`
import structlog
from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict
!`grep -q "sqlalchemy" pyproject.toml requirements.txt 2>/dev/null && echo "from sqlalchemy import text" || echo "# SQLAlchemy not detected"`
!`grep -q "sqlalchemy" pyproject.toml requirements.txt 2>/dev/null && echo "from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine" || echo "# SQLAlchemy not detected"`
from starlette.middleware.base import BaseHTTPMiddleware

# ============================================================================
# Configuration
# ============================================================================

class Settings(BaseSettings):
    """Application settings from environment."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
    )

    # App
    app_name: str = "$ARGUMENTS"
    app_version: str = "1.0.0"
    debug: bool = False

    # Database
!`grep -q "sqlalchemy\|asyncpg" pyproject.toml requirements.txt 2>/dev/null && echo '    database_url: str = "postgresql+asyncpg://user:pass@localhost/db"' || echo '    # database_url: str = "postgresql+asyncpg://user:pass@localhost/db"  # Uncomment if using database"'`
    db_pool_size: int = Field(default=5, ge=1, le=20)
    db_max_overflow: int = Field(default=10, ge=0, le=50)

    # Redis
!`grep -q "redis" pyproject.toml requirements.txt 2>/dev/null && echo '    redis_url: str = "redis://localhost:6379"' || echo '    # redis_url: str = "redis://localhost:6379"  # Uncomment if using Redis"'`

    # CORS
    cors_origins: list[str] = ["http://localhost:3000"]

    # Auth
    jwt_secret: str = "change-me-in-production"
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 15


@lru_cache
def get_settings() -> Settings:
    """Cached settings singleton."""
    return Settings()


# ============================================================================
# Logging
# ============================================================================

structlog.configure(
    processors=[
        structlog.stdlib.add_log_level,
        structlog.processors.TimeStamper(fmt="iso"),
        structlog.processors.JSONRenderer(),
    ],
    wrapper_class=structlog.stdlib.BoundLogger,
)

logger = structlog.get_logger()


# ============================================================================
# Middleware (RequestIDMiddleware, TimingMiddleware, LoggingMiddleware)
# See references/fastapi-app-boilerplate.md for full implementations
# ============================================================================

# Import: from starlette.middleware.base import BaseHTTPMiddleware
# RequestIDMiddleware - adds X-Request-ID header (uuid4)
# TimingMiddleware - adds X-Response-Time header
# LoggingMiddleware - structured request logging with structlog


# ============================================================================
# Lifespan
# ============================================================================

@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan with resource management."""
    settings = get_settings()
    logger.info("application_starting", version=settings.app_version)

    # STARTUP
!`grep -q "sqlalchemy" pyproject.toml requirements.txt 2>/dev/null && echo '    # Database
    app.state.db_engine = create_async_engine(
        settings.database_url,
        pool_size=settings.db_pool_size,
        max_overflow=settings.db_max_overflow,
        pool_pre_ping=True,
    )
    async with app.state.db_engine.connect() as conn:
        await conn.execute(text("SELECT 1"))
    logger.info("database_connected")' || echo '    # Database setup skipped - SQLAlchemy not detected'`

!`grep -q "redis" pyproject.toml requirements.txt 2>/dev/null && echo '    # Redis
    app.state.redis = redis.from_url(
        settings.redis_url,
        encoding="utf-8",
        decode_responses=True,
    )
    await app.state.redis.ping()
    logger.info("redis_connected")' || echo '    # Redis setup skipped - Redis not detected'`

    # Startup time
    app.state.started_at = datetime.now(timezone.utc)
    logger.info("application_started")

    yield

    # SHUTDOWN
    logger.info("application_stopping")

!`grep -q "redis" pyproject.toml requirements.txt 2>/dev/null && echo '    await app.state.redis.close()' || echo '    # Redis cleanup skipped'`
!`grep -q "sqlalchemy" pyproject.toml requirements.txt 2>/dev/null && echo '    await app.state.db_engine.dispose()' || echo '    # Database cleanup skipped'`

    logger.info("application_stopped")


# ============================================================================
# Application
# ============================================================================

app = FastAPI(
    title=get_settings().app_name,
    version=get_settings().app_version,
    lifespan=lifespan,
)


# ============================================================================
# Middleware Registration (reverse order)
# ============================================================================

# Innermost (runs last)
app.add_middleware(LoggingMiddleware)
app.add_middleware(TimingMiddleware)
app.add_middleware(RequestIDMiddleware)

# Outermost (runs first)
app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Request-ID", "X-Response-Time"],
)


# ============================================================================
# Dependencies
# ============================================================================

!`grep -q "sqlalchemy" pyproject.toml requirements.txt 2>/dev/null && echo 'async def get_db(request: Request) -> AsyncGenerator[AsyncSession]:
    """Dependency to get database session."""
    async with AsyncSession(
        request.app.state.db_engine,
        expire_on_commit=False,
    ) as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise' || echo '# Database dependency skipped - SQLAlchemy not detected'`

!`grep -q "redis" pyproject.toml requirements.txt 2>/dev/null && echo 'async def get_redis(request: Request) -> redis.Redis:
    """Dependency to get Redis client."""
    return request.app.state.redis' || echo '# Redis dependency skipped - Redis not detected'`


# ============================================================================
# Exception Handlers (RFC 9457 problem+json format)
# See references/fastapi-app-boilerplate.md for full implementations
# ============================================================================

# HTTPException handler - returns application/problem+json with trace_id
# Generic Exception handler - logs via structlog, returns 500 with trace_id


# ============================================================================
# Routes
# ============================================================================

@app.get("/health")
async def health_check(request: Request):
    """Health check endpoint."""
    checks = {}

    # Database
!`grep -q "sqlalchemy" pyproject.toml requirements.txt 2>/dev/null && echo '    try:
        async with request.app.state.db_engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
        checks["database"] = "healthy"
    except Exception:
        logger.exception("health_check_failed", dependency="database")
        checks["database"] = "unhealthy"' || echo '    checks["database"] = "not configured"'`

    # Redis
!`grep -q "redis" pyproject.toml requirements.txt 2>/dev/null && echo '    try:
        await request.app.state.redis.ping()
        checks["redis"] = "healthy"
    except Exception:
        logger.exception("health_check_failed", dependency="redis")
        checks["redis"] = "unhealthy"' || echo '    checks["redis"] = "not configured"'`

    all_healthy = all(v == "healthy" for v in checks.values())
    status_code = 200 if all_healthy else 503

    return JSONResponse(
        status_code=status_code,
        content={
            "status": "healthy" if all_healthy else "unhealthy",
            "checks": checks,
            "uptime_seconds": (
                datetime.now(timezone.utc) - request.app.state.started_at
            ).total_seconds(),
        },
    )


@app.get("/")
async def root():
    """Root endpoint."""
    return {
        "name": get_settings().app_name,
        "version": get_settings().app_version,
        "docs": "/docs",
    }


# ============================================================================
# Run
# ============================================================================

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app:app",
        host="0.0.0.0",
        port=8000,
        reload=get_settings().debug,
    )
```

## Next Steps

1. Save this as `app.py` or `main.py` in your project
2. Install dependencies: `pip install fastapi==0.168.3 uvicorn==0.58.0 structlog==26.1.0`
!`grep -q "sqlalchemy" pyproject.toml requirements.txt 2>/dev/null && echo "3. Database is configured - ensure PostgreSQL is running" || echo "3. Add SQLAlchemy if you need database: pip install sqlalchemy==2.1.10 asyncpg==0.32.0"`
!`grep -q "redis" pyproject.toml requirements.txt 2>/dev/null && echo "4. Redis is configured - ensure Redis is running" || echo "4. Add Redis if you need caching: pip install redis==8.2.1"`
5. Run: `uvicorn app:app --reload`
