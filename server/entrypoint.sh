#!/bin/sh
set -e

# Ensure Postgres extensions and apply pending migrations; refuse to start on failure.
node dist/db/migrate.js

exec node -r tsconfig-paths/register dist/index.js
