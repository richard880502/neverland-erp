# Neverland ERP Remote MCP

Neverland ERP exposes a protected, stateless Streamable HTTP MCP endpoint at:

```text
https://<erp-domain>/mcp
```

It uses a credential separate from the ERP browser session. The access token and refresh token are random opaque values; only their SHA-256 hashes are stored. Revoking a connection invalidates both kinds of token immediately.

## Deployment

1. Deploy the app behind HTTPS and set its public, canonical URL:

   ```dotenv
   NEXT_PUBLIC_APP_URL=https://erp.example.com
   ```

2. Apply the database migration:

   ```bash
   npm run db:migrate
   ```

3. The authorization server supports Client ID Metadata Documents (CIMD) and retains Dynamic Client Registration at `/register` for backward compatibility. Web clients must register HTTPS callbacks and use an exact registered redirect URI. Native/CLI clients may register only HTTP loopback callbacks on `127.0.0.1`, `[::1]`, or `localhost`; for those loopback callbacks the host, path, and query must match the registered URI, while the ephemeral port may change between authorization attempts.

4. Configure edge rate limiting as a second layer for `/mcp`, `/authorize`, `/token`, and `/revoke`. The application has per-instance guardrails, but edge limits work across replicas.

## Discovery and OAuth

The deployment serves:

```text
/.well-known/oauth-protected-resource
/.well-known/oauth-protected-resource/mcp
/.well-known/oauth-authorization-server
/authorize
/token
/revoke
```

Only Authorization Code + PKCE `S256` is accepted. Implicit and password grants are not exposed. Tokens are audience-bound to `https://<erp-domain>/mcp`; a token cannot be replayed against another endpoint. The authorization metadata advertises `offline_access`, which is selected by default so ChatGPT can use the rotating refresh token without requiring frequent sign-in.

Authorization responses include the RFC 9207 `iss` parameter, exactly matching the authorization metadata issuer. The MCP endpoint supports the 2026-07-28 stateless request envelope in addition to the 2025 legacy initialize handshake. Modern callers include `MCP-Protocol-Version`, `Mcp-Method`, and, for `tools/call`, `Mcp-Name`, plus per-request `params._meta` with the protocol version, client info, and client capabilities. `server/discover` reports supported versions, capabilities, and server identity. Requests do not require sticky routing or an `Mcp-Session-Id`. Tool catalogs remain private to the connection's role and OAuth scopes (`ttlMs: 0`, `cacheScope: private`).

When an MCP client first calls `/mcp` without a token, it receives a `401` and a `WWW-Authenticate` header pointing at the protected-resource metadata. The host then opens the Neverland ERP login page, where the user sees a consent screen. Read scopes are selected by default; the following are unchecked until explicitly approved:

- `inventory:write`
- `movements:reverse`
- `sync:run`
- `billing:write`
- `finance:write`

`billing:read` is a normal read scope and is part of the default read-only grant set. `billing:write` is intentionally separated so an assistant can inspect and preview receivables without gaining authority to create or void financial documents.

ERP roles are still authoritative. Effective permission is the intersection of the OAuth scope and the role: a Viewer cannot gain write capability by requesting a write scope. Billing writes are available only to Staff/Admin users.

## Inventory write tools

With `inventory:write`, Staff/Admin users can use the following two-phase tools:

- `create_inventory_movement` — general stock ledger events.
- `create_sales_return` — replenishes warehouse inventory and subtracts sold quantity/revenue. Requires the original sales channel and transaction price so net sales reporting remains correct.
- `create_purchase_return` — removes stock from the warehouse for supplier returns without deleting or editing the original receive event.
- `create_consignment_direct_fulfillment` — deducts stock from a CONSIGNMENT source while attributing the sale to a DIRECT channel. Commit creates `CONSIGN_RETURN` and `SHIP` inside one Serializable transaction.

The read tool `list_inventory_movements` recognizes `SALES_RETURN` and `PURCHASE_RETURN`. `get_sales_summary` and `get_sales_by_channel` include `SALES_RETURN` with a negative sign, so returned quantity and refund amount reduce net quantity and net revenue.

## Shipment (經銷出貨單) tools

Shipment notes use the same domain services as `/shipments` and `/api/shipments`. Reads need `inventory:read` and are available to every ERP role; writes need `inventory:write` and a Staff/Admin role, and are two-phase (preview → `confirmationToken`).

- `list_shipments` / `get_shipment` — drafts and dispatched notes with channel, deal type, line price snapshots, freight, claim status and sheet link.
- `save_shipment_draft` — create a draft, or replace an existing draft's fields and lines (`shipment`). Lines are `items` with `productId` or `sku`. The preview prices lines exactly as saving would (consignment at the channel settlement rate, first buyout at 50% of list price, snapshots kept while channel and deal type are unchanged) and shows warehouse stock. Drafts never change stock.
- `dispatch_shipment` — deducts the whole note from the warehouse in one transaction and creates the `CONSIGN_OUT` / `BUYOUT` movements; the preview shows each line's warehouse balance after dispatch.
- `update_shipment_freight` — fill in or correct freight (`freightActual`, `freightPaid`, `freightRecoverable`). After dispatch it also syncs the shipping group, movement shipping columns and the single finance expense; freight already on a billing statement is locked.
- `delete_shipment_draft` — destructive; drafts only. A Google Sheets tab already created is not removed.
- `render_shipment_sheet` — creates or refreshes the note's tab from the shipment template configured under 試算表公版.

A confirmation token is bound to the draft's `updatedAt` and the priced lines, so an edit on the ERP page or a price change after the preview makes the token invalid and requires a new preview.

## MCP shipping and finance parity (3.0.8)

- `create_inventory_movement` supports `shippingMethod`, `shippingFee`, `shippingPayer`, and `shippingGroupKey`. When omitted, channel defaults are applied by the shared ERP movement domain service.
- The preview includes resolved shipping details, expected expense amount, and an existing group expense reference. Changes to channel defaults invalidate an earlier confirmation token.
- `create_inventory_movements_batch` creates 1–100 unique SKU rows in one Serializable database transaction. It uses a server-generated shared shipping group key; company-paid or reimbursable shipping is recorded **once per batch**, not once per SKU. If any row fails, the whole database transaction rolls back.
- `list_inventory_movements` and `get_inventory_movement` expose actual shipping data for audit.
- `create_finance_transaction` mirrors the ERP's Finance creation service, requires `finance:write`, Staff/Admin role, and two-stage confirmation. It is for independent manual finance records: **do not** use it to duplicate a shipping expense already created automatically.
- `finance:write` is an explicit, high-risk OAuth grant, not enabled by default. Existing authorizations must grant the additional scope before the finance write tool appears.

### Shipping acceptance scenario

For an eleven-SKU shipment using postal shipping of NT$70 paid by the company, use `create_inventory_movements_batch` with 11 items, `type=SHIP`, `shippingMethod=郵局`, `shippingFee=70`, and `shippingPayer=COMPANY`. Preview must show one NT$70 expense; after confirmation all 11 inventory movements must exist with the same group key and one linked Finance expense. Invalid inventory must roll back every row and the financial expense. Reversing the last active movement in the group voids its corresponding finance expense.

## Billing tools

Billing PDF and Excel downloads are now handled by Google Sheets (File → Download). The legacy ERP `/api/billing/:id/export/pdf` and `/api/billing/:id/export/xlsx` endpoints and the LibreOffice-based renderer were retired in [#84](https://github.com/richard880502/neverland-erp/issues/84). The `create_billing_google_sheet` MCP tool, BillingStatement database records, totals and audit trails are unchanged.


With `billing:read`, any ERP role can discover the read-only Billing tools permitted by its OAuth grant:

- `list_billing_statements` — filters by channel, company / statement number keyword, status and issued-date range.
- `get_billing_statement` — returns the immutable customer, item and pricing snapshot for a BillingStatement ID or `BL-...` statement number.
- `preview_billing_statement` — reads `CONSIGN_SOLD` or `BUYOUT` movements for a period and calculates suggested quantities, settlement price, tax, shipping and total without creating a BillingStatement.

With `billing:write`, Staff/Admin users can use:

- `create_billing_statement` — accepts manual items or items copied from a preview. Items can be addressed by `productId` or SKU. The first call returns a financial preview and a five-minute `confirmationToken`; the second identical call commits the BillingStatement.
- `void_billing_statement` — destructive two-phase action for `ISSUED` statements only. Paid or already-void statements remain protected by the Billing domain service.
- `create_billing_google_sheet` — two-phase external write that creates or opens the matching `BL-...` tab in the existing `Neverland請款單` workbook. Existing tabs are returned without overwriting manual edits.

Billing confirmation snapshots include the channel and product update state. If customer master data or product pricing changes between preview and commit, the old confirmation token no longer matches and the assistant must show a fresh preview before committing. Database BillingStatement data remains the source of truth; the Google Sheet is still the document / manual-editing layer and is written by the ERP Service Account rather than the MCP user's Google identity.

Successful Billing writes also add MCP-specific audit events containing `source=MCP`, `connectionId` and `clientId`, in addition to the existing Billing domain audit events.

## ChatGPT / Codex acceptance test

1. In the MCP host, add a custom remote MCP server with `https://<erp-domain>/mcp`.
2. Start the connection. The MCP host automatically registers its public client, then opens Neverland ERP login.
3. Sign in to Neverland ERP, select only the scopes required, and approve.
4. Scan tools. Verify `get_inventory`, `get_low_stock`, `get_sheet_sync_status`, and—with `billing:read`—the three Billing read tools work.
5. With an Inventory/Admin account and `inventory:write`, ask for a movement. The host must present confirmation because the tool is non-read-only and non-idempotent. For reversal, the tool is additionally marked destructive. Verify approval creates an immutable movement, audit record, and Google Sheet queue item.
6. Verify `create_sales_return` preview shows warehouse/sold before-and-after plus refund amount, then commit and confirm net sales decrease.
7. Verify `create_purchase_return` rejects a quantity larger than current warehouse stock and, after confirmation, reduces warehouse stock.
8. Verify `create_consignment_direct_fulfillment` rejects non-CONSIGNMENT sources and non-DIRECT sales channels. A valid commit must create both movements together and attribute revenue only to the direct channel.
9. With `billing:read`, preview a consignment period and confirm suggested quantity and calculated total match ERP Billing rules. Then grant `billing:write`, call `create_billing_statement`, confirm the returned preview, repeat with its `confirmationToken`, and verify a `BL-YYYYMM-xxx` statement is created.
10. Confirm `void_billing_statement` requires a second explicit approval and that a Viewer cannot execute Billing writes even if `billing:write` was requested.
11. Confirm `create_billing_google_sheet` requires approval and returns the generated / existing Google Sheet tab URL without overwriting an existing `BL-...` tab.
12. Open **設定 → AI Assistants / MCP**, revoke the connection, then confirm both a current access token and refresh-token reconnect fail.

For Codex CLI:

```bash
codex mcp add neverland-erp --url https://<erp-domain>/mcp --oauth-client-registration dcr
codex mcp login neverland-erp
```

The browser returns to a short-lived loopback callback after login and consent. `application_type=native`, PKCE S256, loopback host/path/query matching, ephemeral loopback ports, and refresh-token rotation are supported. The authorization code still stores the exact redirect URI used for that authorization attempt, and the token exchange must send that exact same URI.

## Operational notes

- MCP never exposes passwords, TOTP secrets, backup codes, session tokens, service-account credentials, raw Prisma access, SQL, or filesystem operations.
- Inventory write tools reuse the ERP domain services and retain Serializable transactions, stock/consignment constraints, immutable reversal behavior, outbox queue, and audit logs.
- Billing write tools reuse `createBillingStatement`, `voidBillingStatement`, and `openBillingGoogleSheet`; MCP does not bypass Billing totals, role checks, statement status rules, or Google Sheet duplicate protection.
- High-risk write tools use a server-side two-phase flow in addition to MCP annotations. The first call returns a five-minute, connection-bound, single-use `confirmationToken` and performs no write. After explicit user approval, the client repeats the exact same arguments with that token. Changed arguments, expired/replayed tokens, a different user/connection/client, and domain-state conflicts are rejected.
- Keep `NEXT_PUBLIC_APP_URL` stable. Changing it invalidates the OAuth resource audience and requires re-authorizing clients.

## MCP 2026-07-28 protocol compatibility and CI

The endpoint serves both modern requests (which carry a per-request `_meta` envelope) and older ChatGPT/Codex requests using `initialize`. Modern calls must provide matching `MCP-Protocol-Version` and `Mcp-Method` headers; `tools/call` also requires a matching `Mcp-Name`. Mismatches fail with JSON-RPC `-32020`, rather than silently dispatching a different operation. Unknown modern protocol revisions return an error containing the supported versions.

Run `npm test` (the existing CI test job) to enforce `tests/mcp-protocol.test.ts`. Tests cover discovery, modern result envelopes, role-aware tool discovery, header mismatch, unsupported revisions, legacy handshake, and OAuth discovery challenge. Run `npm run test:integration` for database-backed OAuth/permission checks. These checks are synthetic; production ChatGPT OAuth and Codex CLI login/refresh/revoke still need separate live acceptance before closing Issue #2.

Modern discovery example:

```http
POST /mcp HTTP/1.1
Authorization: Bearer <access-token>
Content-Type: application/json
Accept: application/json, text/event-stream
MCP-Protocol-Version: 2026-07-28
Mcp-Method: server/discover

{"jsonrpc":"2.0","id":"discover-1","method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"erp-client","version":"1.0.0"},"io.modelcontextprotocol/clientCapabilities":{}}}}
```
