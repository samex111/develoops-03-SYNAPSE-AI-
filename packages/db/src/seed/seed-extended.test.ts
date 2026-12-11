import { describe, expect, it } from "vitest";
import { applyChanges, computeKpis, project } from "@sto/shared";
import { memoryDb } from "../client.ts";
import { loadOpsData } from "../ops.ts";
import { seedOpsData, writeSeed } from "./index.ts";

describe("extended seed profile", () => {
  it("loads, is mostly healthy, and breaks when the primary supplier stops", async () => {
    const db = await memoryDb();
    await writeSeed(db, { profile: "extended" });
    const data = await loadOpsData(db);
    expect(data.products.length).toBeGreaterThan(1);
    expect(data.orders.length).toBeGreaterThan(20);
    expect(data.forecast.length).toBeGreaterThan(0);

    const base = computeKpis(data, project(data));
    expect(base.ordersAtRisk).toBeLessThanOrEqual(Math.ceil(base.ordersTotal * 0.2));

    const paused = applyChanges(data, [{ kind: "supplier_shutdown", id: "S-CCS", value: true }]);
    expect(computeKpis(paused, project(paused)).ordersAtRisk).toBeGreaterThan(base.ordersAtRisk);
  });

  it("keeps the starter profile as the default and untouched", async () => {
    const db = await memoryDb();
    await writeSeed(db);
    expect((await loadOpsData(db)).orders).toHaveLength(seedOpsData().orders.length);
  });
});
