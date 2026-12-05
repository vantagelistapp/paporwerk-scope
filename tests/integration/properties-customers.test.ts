import { describe, it, expect } from "vitest";
import { makeTenant } from "../helpers/ctx";
import {
  createCustomer, createProject, createProperty, getProperty, listCustomers, listProperties, updateCustomer, updateProperty,
} from "@/server/services/projects";

describe("properties & customers isolation", () => {
  it("another org cannot read, list or update properties", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const prop = await createProperty(a, { name: "12 Elm St", addressLine1: "12 Elm St", city: "Springfield" });
    const proj = await createProject(a, { name: "Elm job", propertyId: prop.id });
    const got = await getProperty(a, prop.id);
    expect(got.projects.map((p) => p.id)).toEqual([proj.id]);
    await expect(getProperty(b, prop.id)).rejects.toThrow(/not found/i);
    await expect(updateProperty(b, prop.id, { name: "hacked" })).rejects.toThrow(/not found/i);
    expect((await listProperties(b)).find((r) => r.p.id === prop.id)).toBeUndefined();
    expect((await listProperties(a, "elm")).map((r) => r.p.id)).toContain(prop.id);
  });

  it("another org cannot read or update customers, nor attach them", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const c = await createCustomer(a, { name: "Dana Smith", email: "DANA@EXAMPLE.TEST" });
    expect(c.email).toBe("dana@example.test");
    await expect(updateCustomer(b, c.id, { name: "x" })).rejects.toThrow(/not found/i);
    expect((await listCustomers(b)).find((r) => r.id === c.id)).toBeUndefined();
    await expect(createProperty(b, { name: "B prop", customerId: c.id })).rejects.toThrow(/not found/i);
    await expect(createProject(b, { name: "B job", customerId: c.id })).rejects.toThrow(/not found/i);
    const updated = await updateCustomer(a, c.id, { name: "Dana Smith-Lee", phone: "555-0100" });
    expect(updated.name).toBe("Dana Smith-Lee");
  });

  it("viewers cannot create properties or customers", async () => {
    const v = await makeTenant({ role: "viewer" });
    await expect(createProperty(v, { name: "x" })).rejects.toThrow(/permission/i);
    await expect(createCustomer(v, { name: "x" })).rejects.toThrow(/permission/i);
  });
});
