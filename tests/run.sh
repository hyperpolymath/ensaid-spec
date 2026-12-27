#!/bin/sh
# SPDX-License-Identifier: MPL-2.0
set -eu
if command -v bun >/dev/null 2>&1; then
    exec bun tests/interaction-record.mjs "$@"
fi
if command -v deno >/dev/null 2>&1; then
    exec deno run --frozen --allow-read=docs/examples,spec/schemas tests/interaction-record.mjs "$@"
fi
exec node tests/interaction-record.mjs "$@"
