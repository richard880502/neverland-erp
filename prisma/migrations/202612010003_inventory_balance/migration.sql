-- StockMovement remains the source of truth. Backfill and install the
-- transactional trigger under one write-excluding lock, so concurrent imports
-- and application writes cannot fall through the migration gap.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE "StockMovement" IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE "InventoryBalance" (
  "productId" TEXT NOT NULL,
  "channelKey" TEXT NOT NULL,
  "type" "MovementType" NOT NULL,
  "quantity" BIGINT NOT NULL,
  "movementCount" BIGINT NOT NULL CHECK ("movementCount" >= 0),
  PRIMARY KEY ("productId", "channelKey", "type"),
  CONSTRAINT "InventoryBalance_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO "InventoryBalance" ("productId", "channelKey", "type", "quantity", "movementCount")
SELECT "productId", COALESCE('1' || "channelId", '0'), "type", SUM("quantity"), COUNT(*)
FROM "StockMovement" WHERE "quantity" <> 0 GROUP BY 1, 2, 3;

CREATE FUNCTION inventory_balance_apply(p_product TEXT, p_channel TEXT, p_type "MovementType", p_quantity BIGINT, p_count BIGINT)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF p_quantity = 0 AND p_count = 0 THEN RETURN; END IF;
  IF p_count > 0 THEN
    INSERT INTO "InventoryBalance" ("productId", "channelKey", "type", "quantity", "movementCount")
    VALUES (p_product, COALESCE('1' || p_channel, '0'), p_type, p_quantity, p_count)
    ON CONFLICT ("productId", "channelKey", "type") DO UPDATE
    SET "quantity" = "InventoryBalance"."quantity" + EXCLUDED."quantity",
        "movementCount" = "InventoryBalance"."movementCount" + EXCLUDED."movementCount";
  ELSE
    UPDATE "InventoryBalance"
      SET "quantity" = "quantity" + p_quantity, "movementCount" = "movementCount" + p_count
    WHERE "productId" = p_product AND "channelKey" = COALESCE('1' || p_channel, '0') AND "type" = p_type;
    IF NOT FOUND THEN RAISE EXCEPTION 'InventoryBalance missing for ledger update'; END IF;
    DELETE FROM "InventoryBalance" WHERE "productId" = p_product
      AND "channelKey" = COALESCE('1' || p_channel, '0') AND "type" = p_type AND "movementCount" = 0;
  END IF;
END;
$$;

CREATE FUNCTION inventory_balance_from_movement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."productId" = NEW."productId" AND OLD."channelId" IS NOT DISTINCT FROM NEW."channelId" AND OLD."type" = NEW."type" THEN
      PERFORM inventory_balance_apply(NEW."productId", NEW."channelId", NEW."type",
        NEW."quantity"::BIGINT - OLD."quantity"::BIGINT,
        (NEW."quantity" <> 0)::INT - (OLD."quantity" <> 0)::INT);
      RETURN NEW;
    END IF;
  END IF;
  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    IF OLD."quantity" <> 0 THEN
      PERFORM inventory_balance_apply(OLD."productId", OLD."channelId", OLD."type", -OLD."quantity"::BIGINT, -1);
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    IF NEW."quantity" <> 0 THEN
      PERFORM inventory_balance_apply(NEW."productId", NEW."channelId", NEW."type", NEW."quantity"::BIGINT, 1);
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER stock_movement_inventory_balance
AFTER INSERT OR DELETE OR UPDATE OF "productId", "channelId", "type", "quantity" ON "StockMovement"
FOR EACH ROW EXECUTE FUNCTION inventory_balance_from_movement();

-- TRUNCATE bypasses row triggers; keep the projection in sync for maintenance.
CREATE FUNCTION inventory_balance_after_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "InventoryBalance";
  RETURN NULL;
END;
$$;
CREATE TRIGGER stock_movement_inventory_balance_truncate
AFTER TRUNCATE ON "StockMovement" FOR EACH STATEMENT EXECUTE FUNCTION inventory_balance_after_truncate();
COMMIT;
