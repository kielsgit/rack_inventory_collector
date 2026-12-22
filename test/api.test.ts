// The routes with no Durable Object and no Workers AI bound: every answer comes from code.
import { describe, expect, it } from "vitest";
import worker from "../src/index";

const env = { ASSETS: { fetch: async () => new Response("ui") } } as never;
const get = (p: string) => worker.fetch(new Request(`https://x${p}`), env);
const post = (p: string, b: unknown) => worker.fetch(new Request(`https://x${p}`, { method: "POST", body: JSON.stringify(b), headers: { "Content-Type": "application/json" } }), env);

describe("API", () => {
  it("serves meta and the overview", async () => {
    const m = await (await get("/api/meta")).json() as any;
    expect(m.gens.VR.rackU).toBe(48);
    const o = await (await get("/api/overview")).json() as any;
    expect(o.sites).toHaveLength(3);
    expect(o.total.findings_open).toBeGreaterThan(20);
  });

  it("serves a rack with assets, links and findings", async () => {
    const r = await (await get("/api/rack?key=NAR01-C3-R01")).json() as any;
    expect(r.rack.gen).toBe("VR");
    expect(r.assets.find((a: any) => a.id === "NAR01-C3-R01/CT04").status).toBe("mismatch");
    expect(r.links.some((l: any) => l.status === "mismatch")).toBe(true);
    expect(r.findings.length).toBeGreaterThan(0);
    expect((await get("/api/rack?key=NOPE")).status).toBe(404);
  });

  it("serves raw output and rejects bad methods", async () => {
    expect(await (await get("/api/raw?rack=NAR01-C3-R01&method=nvos")).text()).toMatch(/nv show platform inventory/);
    expect((await get("/api/raw?rack=NAR01-C3-R01&method=ssh")).status).toBe(400);
    expect((await get("/api/raw?rack=NAR01-C3-R01&method=redfish&device=XX")).status).toBe(400);
  });

  it("filters findings", async () => {
    const f = await (await get("/api/findings?site=MAD01&category=power")).json() as any;
    expect(f.count).toBeGreaterThan(0);
    expect(f.findings.every((x: any) => x.site === "MAD01" && x.category === "power")).toBe(true);
  });

  it("matches scanned labels in the rack, the site, or not at all", async () => {
    const r = await (await get("/api/rack?key=MAD01-C3-R01")).json() as any;
    const cc1 = r.assets.find((a: any) => a.id === "MAD01-C3-R01/CC1");
    expect((await (await post("/api/scan", { rack: "MAD01-C3-R01", value: cc1.dcim_serial })).json() as any).where).toBe("rack");
    const other = await (await get("/api/rack?key=MAD01-C3-R02")).json() as any;
    expect((await (await post("/api/scan", { rack: "MAD01-C3-R01", value: other.assets[3].dcim_serial })).json() as any).where).toBe("site");
    expect((await (await post("/api/scan", { rack: "MAD01-C3-R01", value: "ZZ0000000" })).json() as any).where).toBe("unknown");
  });

  it("checks resolutions against the fault", async () => {
    expect((await post("/api/resolve", { fault_id: "nope", kind: "update_dcim" })).status).toBe(400);
    expect((await post("/api/resolve", { fault_id: "MAD01-C3-R01:label_unscanned:MAD01-C3-R01/CC1+MAD01-C3-R01/CC2+MAD01-C3-R01/CC3+MAD01-C3-R01/CC4", kind: "update_dcim" })).status).toBe(400);
  });

  it("drafts work orders, explains racks and answers questions from code", async () => {
    const r = await (await get("/api/rack?key=NAR01-C3-R02")).json() as any;
    const w = await (await post("/api/workorder", { finding_id: r.findings[0].id })).json() as any;
    expect(w.work_order.source).toBe("template");
    expect((await (await post("/api/explain", { rack: "NAR01-C3-R02" })).json() as any).source).toBe("template");
    const c = await (await post("/api/chat", { question: "Which links are down in MAD01-C2-R02?" })).json() as any;
    expect(c.answer).toMatch(/CX8-4/);
  });

  it("exports CSVs that spreadsheets will not run as formulas", async () => {
    const t = await (await get("/api/assets.csv?rack=NAR01-C3-R01")).text();
    expect(t.split("\r\n")[0]).toMatch(/^rack,u,device/);
    expect(t.split("\r\n").length).toBeGreaterThan(300);
    expect(await (await get("/api/links.csv?cluster=NAR01-C3")).text()).toMatch(/NAR01-C3-A-LEAF1/);
    expect(await (await get("/api/findings.csv?site=NAR01")).text()).toMatch(/^rack,u,severity/);
  });
});
