#!/bin/sh
# One image, two roles. Coolify cannot override the start command of a Dockerfile
# build, so the role comes from ERP_PROCESS_ROLE.
set -e
if [ "${ERP_PROCESS_ROLE:-web}" = "worker" ]; then
  # The web service applies migrations; the worker only runs the Google Sheets queues.
  exec ./node_modules/.bin/tsx scripts/sheet-worker.ts
fi
npx prisma migrate deploy --config=./prisma.config.ts
npm run db:seed
exec node server.js
