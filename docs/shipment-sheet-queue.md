# Asynchronous shipment sheet rendering

POST now returns HTTP 202 with jobId/status. GET on the same endpoint returns the latest job; MCP render_shipment_sheet keeps confirmation and get_shipment exposes sheetJob. Existing links may be stale while an update is pending.

The latest job is persisted on Shipment. Active duplicate requests reuse its ID. Short database transactions protect enqueue, claim and completion; external Sheets calls are outside transactions. A global five-minute lease serializes shipment renders across replicas, with ownership checked before external mutations and final persistence. Queued renders are cancelled on shipment mutation; running renders reject edits to that shipment without waiting on external I/O.

Failures/expired leases require an explicit retry. Existing remote metadata helps recover a tab if a prior remote request succeeded before the link was saved. Ambiguous remote timeout cannot guarantee exactly-once delivery: inspect the sheet before retrying. No blind automatic retry. Existing Next.js scheduler polls every five seconds, independently of automatic movement sync. Separate worker deployment and InventoryBalance are deferred.

Rollout: additive migration; do not run old and new render implementations concurrently. Verify actual Sheets generation and updates in staging, Web/MCP acceptance, concurrent requests, failure and retry. Mock integration test requires no Google credentials.
