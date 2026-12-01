# Dedicated Google Sheets worker

Default deployments remain compatible: without ERP_SHEET_SYNC_MODE, Next.js runs the existing embedded scheduler. For resource isolation deploy the same production image as two services with independent processes and database pools.

| Service | Command | Environment |
| --- | --- | --- |
| ERP web | existing Docker CMD | ERP_SHEET_SYNC_MODE=external; ERP_DB_POOL_MAX=10 |
| ERP worker | existing Docker CMD (`scripts/docker-start.sh`) | ERP_PROCESS_ROLE=worker; ERP_DB_POOL_MAX=3 |

In Coolify configure the worker as an internal service with no public route or HTTP health check, restart policy, and the same DATABASE_URL and Google configuration as web. Use one worker replica initially: the existing product/movement queue does not guarantee cross-worker workbook serialization. Give SIGTERM a sufficiently long stop grace period for outstanding remote requests; forced termination relies on existing stale-job recovery. `scripts/docker-start.sh` picks the role from ERP_PROCESS_ROLE because Coolify cannot override the start command of a Dockerfile build; it `exec`s tsx directly, avoiding npm's signal forwarding. The worker role does not apply migrations. No new Redis or queue infrastructure is needed.

Run web migration before starting the new worker. During cutover avoid overlap between old embedded and external schedulers: disable the embedded scheduler, then start the single dedicated worker. Existing persisted jobs survive the short scheduling gap. Check worker logs and queued job progress; rollback by stopping worker and reverting ERP_SHEET_SYNC_MODE to embedded. Neither the PR nor merging it provisions the Coolify worker.

Each process uses ERP_DB_POOL_MAX (web default 10, dedicated worker default 3); reserve connections for migration, administration and other apps. Total ERP maximum is web replicas × web pool + worker replicas × worker pool. These are initial limits, not sizing recommendations without measurements. PostgreSQL pg_stat_activity application_name identifies each pool.

This isolates scheduled product/movement and shipment rendering, not every external operation: the existing explicitly triggered Web/MCP run_sheet_sync and billing export remain synchronous and can still compete for database resources. Avoid manual sync during scheduled processing until its concurrency contract is separately improved. The product queue is no longer started twice in the same flush; movement processing already calls it first. No database schema changes.
