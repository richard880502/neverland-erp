import assert from "node:assert/strict";
import test from "node:test";
import type { McpAuth } from "../lib/mcp/oauth";
import { callMcpTool, listMcpTools } from "../lib/mcp/registry";

function auth(role: McpAuth["role"], scopes: McpAuth["scopes"]): McpAuth {
  return { userId: "user", role, scopes, connectionId: "connection", clientId: "client" };
}

test("viewer discovery exposes only authorized read tools", () => {
  const names = listMcpTools(auth("VIEWER", ["inventory:read", "inventory:write"])).map((tool) => tool.name);
  assert.deepEqual(names, ["get_inventory", "get_inventory_by_channel", "get_low_stock", "list_shipments", "get_shipment"]);
});

test("staff discovery intersects role permissions with OAuth scopes", () => {
  const names = listMcpTools(auth("STAFF", ["inventory:write", "sync:run"])).map((tool) => tool.name);
  assert.deepEqual(names, [
    "create_inventory_movement",
    "create_inventory_movements_batch",
    "create_sales_return",
    "create_purchase_return",
    "create_consignment_direct_fulfillment",
    "save_shipment_draft",
    "dispatch_shipment",
    "update_shipment_freight",
    "delete_shipment_draft",
    "render_shipment_sheet",
  ]);
});

test("admin discovery includes explicitly granted admin tools", () => {
  const names = listMcpTools(auth("ADMIN", ["sync:run"])).map((tool) => tool.name);
  assert.deepEqual(names, ["run_sheet_sync"]);
});

test("billing discovery separates read and write scopes", () => {
  const viewerNames = listMcpTools(auth("VIEWER", ["billing:read", "billing:write"])).map((tool) => tool.name);
  assert.deepEqual(viewerNames, [
    "list_billing_statements",
    "get_billing_statement",
    "preview_billing_statement",
  ]);

  const staffNames = listMcpTools(auth("STAFF", ["billing:write"])).map((tool) => tool.name);
  assert.deepEqual(staffNames, [
    "create_billing_statement",
    "void_billing_statement",
    "create_billing_google_sheet",
  ]);
});

test("finance write tool requires Staff/Admin and explicit OAuth scope", () => {
  const staff = listMcpTools(auth("STAFF", ["finance:write"]));
  assert.deepEqual(staff.map((tool) => tool.name), ["create_finance_transaction"]);
  assert.deepEqual(staff[0].annotations, { readOnlyHint: false, idempotentHint: false, destructiveHint: false });
  assert.deepEqual(listMcpTools(auth("VIEWER", ["finance:write"])).map((tool) => tool.name), []);
  assert.deepEqual(listMcpTools(auth("STAFF", ["finance:read"])).map((tool) => tool.name).includes("create_finance_transaction"), false);
});

test("finance read scope exposes only read-only finance tools to every ERP role", () => {
  const expected = [
    "get_finance_summary",
    "list_finance_transactions",
    "get_finance_transaction",
    "list_finance_receivables",
    "list_missing_expense_invoices",
    "list_finance_categories",
  ];
  for (const role of ["VIEWER", "STAFF", "ADMIN"] as const) {
    const tools = listMcpTools(auth(role, ["finance:read"]));
    assert.deepEqual(tools.map((tool) => tool.name), expected);
    for (const definition of tools) {
      assert.deepEqual(definition.annotations, { readOnlyHint: true, idempotentHint: true, destructiveHint: false });
    }
  }
});

test("tool execution repeats the role and scope checks server-side", async () => {
  await assert.rejects(
    callMcpTool("create_inventory_movement", {}, auth("VIEWER", ["inventory:write"])),
    /角色權限不足/,
  );
  await assert.rejects(
    callMcpTool("create_sales_return", {}, auth("STAFF", ["inventory:read"])),
    /scope 不足/,
  );
  await assert.rejects(
    callMcpTool("create_billing_statement", {}, auth("VIEWER", ["billing:write"])),
    /角色權限不足/,
  );
  await assert.rejects(
    callMcpTool("create_billing_statement", {}, auth("STAFF", ["billing:read"])),
    /scope 不足/,
  );
  await assert.rejects(
    callMcpTool("get_finance_summary", {}, auth("STAFF", ["billing:read"])),
    /scope 不足/,
  );
});

test("inventory write tools advertise confirmation-relevant annotations", () => {
  const tools = listMcpTools(auth("ADMIN", ["inventory:write", "movements:reverse", "sync:run"]));
  for (const name of ["create_inventory_movement", "create_inventory_movements_batch", "create_sales_return", "create_purchase_return", "create_consignment_direct_fulfillment"]) {
    const definition = tools.find((tool) => tool.name === name);
    assert.deepEqual(definition?.annotations, { readOnlyHint: false, idempotentHint: false, destructiveHint: false });
    assert.ok(definition?.inputSchema.properties?.confirmationToken);
    assert.deepEqual(definition?.inputSchema.properties?.occurredOn, {
      type: "string",
      format: "date",
      description: "異動營運日期，格式 YYYY-MM-DD。使用者有指定日期時必須傳此欄位；未指定時才使用建立當下時間。",
    });
  }
  const reverse = tools.find((tool) => tool.name === "reverse_inventory_movement");
  const sync = tools.find((tool) => tool.name === "run_sheet_sync");
  assert.equal(reverse?.annotations.destructiveHint, true);
  assert.equal(sync?.annotations.readOnlyHint, false);
});

test("inventory writes reject ambiguous or invalid explicit dates before execution", async () => {
  const staff = auth("STAFF", ["inventory:write"]);
  await assert.rejects(
    callMcpTool("create_inventory_movement", {
      sku: "ANY",
      type: "RECEIVE",
      quantity: 1,
      occurredOn: "2026-08-31",
      occurredAt: "2026-09-02T00:00:00Z",
    }, staff),
    /只能擇一/,
  );
  await assert.rejects(
    callMcpTool("create_inventory_movement", {
      sku: "ANY",
      type: "RECEIVE",
      quantity: 1,
      occurredOn: "2026-02-31",
    }, staff),
    /有效的 YYYY-MM-DD/,
  );
});

test("billing write tools require confirmation and advertise risk correctly", () => {
  const tools = listMcpTools(auth("ADMIN", ["billing:write"]));
  const create = tools.find((tool) => tool.name === "create_billing_statement");
  const voidTool = tools.find((tool) => tool.name === "void_billing_statement");
  const googleSheet = tools.find((tool) => tool.name === "create_billing_google_sheet");

  assert.ok(create?.inputSchema.properties?.confirmationToken);
  assert.deepEqual(create?.annotations, { readOnlyHint: false, idempotentHint: false, destructiveHint: false });
  assert.ok(voidTool?.inputSchema.properties?.confirmationToken);
  assert.equal(voidTool?.annotations.destructiveHint, true);
  assert.ok(googleSheet?.inputSchema.properties?.confirmationToken);
  assert.deepEqual(googleSheet?.annotations, { readOnlyHint: false, idempotentHint: true, destructiveHint: false });
});

test("dedicated return and fulfillment tools require business-critical fields", () => {
  const tools = listMcpTools(auth("STAFF", ["inventory:write"]));
  assert.deepEqual(tools.find((tool) => tool.name === "create_sales_return")?.inputSchema.required, ["sku", "quantity", "channelId", "unitPrice"]);
  assert.deepEqual(tools.find((tool) => tool.name === "create_purchase_return")?.inputSchema.required, ["sku", "quantity"]);
  assert.deepEqual(tools.find((tool) => tool.name === "create_consignment_direct_fulfillment")?.inputSchema.required, ["sku", "sourceChannelId", "salesChannelId", "quantity", "unitPrice"]);
});

test("movement query schema includes return event types", () => {
  const movementList = listMcpTools(auth("STAFF", ["movements:read"])).find((tool) => tool.name === "list_inventory_movements");
  const typeSchema = movementList?.inputSchema.properties?.type as { enum?: string[] } | undefined;
  assert.ok(typeSchema?.enum?.includes("SALES_RETURN"));
  assert.ok(typeSchema?.enum?.includes("PURCHASE_RETURN"));
});

test("shipment tools: reads for every role, writes need Staff/Admin, inventory:write and a confirmation token", async () => {
  for (const role of ["VIEWER", "STAFF", "ADMIN"] as const) {
    const reads = listMcpTools(auth(role, ["inventory:read"])).filter((tool) => tool.name.includes("shipment"));
    assert.deepEqual(reads.map((tool) => tool.name), ["list_shipments", "get_shipment"]);
    for (const definition of reads) assert.deepEqual(definition.annotations, { readOnlyHint: true, idempotentHint: true, destructiveHint: false });
  }
  assert.deepEqual(listMcpTools(auth("VIEWER", ["inventory:write"])).map((tool) => tool.name), []);

  const writes = listMcpTools(auth("STAFF", ["inventory:write"])).filter((tool) => tool.name.includes("shipment"));
  assert.deepEqual(writes.map((tool) => tool.name), ["save_shipment_draft", "dispatch_shipment", "update_shipment_freight", "delete_shipment_draft", "render_shipment_sheet"]);
  for (const definition of writes) {
    assert.equal(definition.annotations.readOnlyHint, false);
    assert.ok(definition.inputSchema.properties?.confirmationToken, `${definition.name} must take a confirmationToken`);
  }
  assert.equal(writes.find((tool) => tool.name === "delete_shipment_draft")?.annotations.destructiveHint, true);

  await assert.rejects(callMcpTool("dispatch_shipment", { shipment: "x" }, auth("VIEWER", ["inventory:write"])), /角色權限不足/);
  await assert.rejects(callMcpTool("save_shipment_draft", {}, auth("STAFF", ["inventory:read"])), /scope 不足/);
  await assert.rejects(callMcpTool("list_shipments", {}, auth("STAFF", ["billing:read"])), /scope 不足/);
});
