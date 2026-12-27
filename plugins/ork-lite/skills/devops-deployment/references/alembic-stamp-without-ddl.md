# The "stamp-without-DDL" anti-pattern

A failure mode that compounds silently. Worth understanding before running the rescue skill.

## The anti-pattern

1. Developer runs `alembic upgrade head`.
2. A migration fails mid-chain (duplicate CREATE TABLE, type cast error, constraint violation, etc.).
3. Developer doesn't root-cause, instead runs `alembic stamp head` to mark "this is done."
4. Future deploys see alembic_version at HEAD and don't run any migrations.
5. The failed migration's DDL is never applied, tables/columns don't exist.
6. Features depending on those tables either error at runtime (noisy) or silently no-op (worse).
7. `pg_dump` of the env produces a small dump missing real tables.
8. If the stamped env is used to restore another, the drift propagates.

## Why it's so easy to miss

- Alembic's status checks (`alembic current`, `alembic heads`) say "clean, at head."
- Apps boot fine if they don't exercise the missing tables on startup.
- Celery tasks that write to missing tables fail with `UndefinedTableError` logged at WARNING level (because broad try/except), no alerts fire.
- Silent on reads because the feature code gets no rows and returns empty lists, which is a valid state.

## How to detect

Run regularly:
```bash
uv run --locked alembic check
```

Anything reporting "Detected added table" = drift. Also useful:

```bash
# Grep Loki / container logs for UndefinedTable
docker logs api 2>&1 | grep -iE "UndefinedTable|relation \".*\" does not exist"

# Sanity check dump sizes
ls -lh backups/*.dump | awk '{print $5, $9}'
# If a prod dump is under 1MB, it's suspicious.
```

## How to prevent

- **CI gate**: `.github/workflows/alembic-gate.yml`, on PR touch `alembic/versions/` or `app/models/`, spin up empty PG, run `alembic upgrade head`, then `alembic check`, hard-fail on added/removed table drift.

- **Never stamp past a failed upgrade.** Fix the migration. If the chain is broken (e.g. duplicate CREATE), modify the offending migration to be idempotent (DROP IF EXISTS, CREATE TABLE IF NOT EXISTS).

- **Prefer `op.execute()` with raw SQL including IF NOT EXISTS** for migrations that create things whose existence might pre-date the migration's author (seeds, enum types, trgm indexes).

- **Nightly health sweep**: `.github/workflows/nightly-health.yml`, runs ty + tsc + ruff + eslint against dev HEAD, opens issues on regression.

## Related anti-patterns

- `alembic downgrade -1 && alembic upgrade +1` to "reset" a migration, same risk if the drop isn't clean.
- Running `CREATE TABLE` directly in psql to unblock a broken migration, diverges from code.
- Hand-editing `alembic_version` in psql, same as stamp.

## Glossary

- **Stamped**: alembic_version row was updated without running the migration's DDL.
- **Drift**: DB schema doesn't match what models (or migration history) say it should.
- **Catchup migration**: an idempotent migration that reconciles drift. Every statement uses IF NOT EXISTS or DO $$ EXCEPTION to be safely re-runnable.
