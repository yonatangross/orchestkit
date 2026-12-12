"""Exercise the Python SDK interfaces used by shipped examples without an API call.

The `memory` extra in pyproject.toml allows a range of Anthropic SDK majors. The shipped
examples use the client constructor, sync `messages.create` and `messages.stream`, and the
async client's awaited `messages.create` (the example that showed them was
removed in the 2026-12-11 skill cut; the extra still allows the same majors). Each call shape is bound to
the installed SDK's signature here, so a major that drops or renames one fails this test.

Without the SDK the test skips, so a plain local run stays green. CI sets
ORK_REQUIRE_MEMORY_SDK=1 (.github/workflows/memory-sdk-compat.yml), which turns that skip into a
failure: a job that never installed the extra cannot pass as a skip.
"""

import asyncio
import inspect
import os

import pytest

if os.environ.get("ORK_REQUIRE_MEMORY_SDK") == "1":
    import anthropic
else:
    anthropic = pytest.importorskip("anthropic")

KWARGS = dict(model="fixture", max_tokens=16, messages=[{"role": "user", "content": "hi"}])


def test_memory_sdk_sync_interfaces():
    with anthropic.Anthropic(api_key="fixture") as client:
        inspect.signature(client.messages.create).bind(**KWARGS)
        inspect.signature(client.messages.stream).bind(**KWARGS)


def test_memory_sdk_async_create():
    async def check():
        async with anthropic.AsyncAnthropic(api_key="fixture") as client:
            create = client.messages.create
            inspect.signature(create).bind(**KWARGS)
            # The example awaits it, so the call must return a coroutine. The SDK wraps
            # create in a plain function, so iscoroutinefunction is the wrong probe. The
            # coroutine is closed unawaited: no request is ever sent.
            pending = create(**KWARGS)
            assert inspect.iscoroutine(pending)
            pending.close()

    asyncio.run(check())
