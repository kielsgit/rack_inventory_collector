import { describe, expect, it } from "vitest";
import { allAssets, assetsForRack } from "../src/assets";
import { GENS } from "../src/catalog";
import { newSerial, rackState, type Resolution } from "../src/collect";
import { FAULTS, RESOLUTIONS, faultById } from "../src/faults";
import { CLUSTERS, rackByKey, racks } from "../src/fleet";
import { METHODS, rawOutput } from "../src/raw";
import { linksForRack } from "../src/topology";
import { codesIn, rackTemplate, ruleRoute, ungrounded, workOrder } from "../src/ai";

const fresh = (key: string, res: Resolution[] = [], scanned: string[] = [], at = 0) => rackState(key, res, new Set(scanned), at);
const res = (fault_id: string, kind: Resolution["kind"], applied = kind !== "field_fix"): Resolution => ({ fault_id, kind, at: 1, applied });

describe("the mock fleet", () => {
  it("has the clusters at each site, deployed in the last 2.5 years", () => {
    expect(CLUSTERS).toHaveLength(9);
    expect(racks()).toHaveLength(CLUSTERS.reduce((n, c) => n + c.racks, 0));
    for (const c of CLUSTERS) expect(c.deployed >= "2024-06-22" && c.deployed <= "2026-12-22").toBe(true);
    expect(new Set(CLUSTERS.map((c) => c.gen))).toEqual(new Set(["H100", "H200", "GB200", "GB300", "VR"]));
  });

  it("gives every asset a unique id and DCIM serial", () => {
    const a = allAssets();
    expect(new Set(a.map((x) => x.id)).size).toBe(a.length);
    expect(new Set(a.map((x) => x.serial)).size).toBe(a.length);
  });

  it("fits every device in its rack without overlap", () => {
    for (const g of Object.values(GENS)) {
      const used = new Map<number, string>();
      for (const d of g.devices) {
        if (d.u === null) continue;
        for (let u: number = d.u; u < d.u + d.h; u++) {
          expect(u, `${g.gen} ${d.key}`).toBeGreaterThan(0);
          expect(u).toBeLessThanOrEqual(g.rackU);
          expect(used.get(u), `${g.gen} U${u} ${d.key}`).toBeUndefined();
          used.set(u, d.key);
        }
      }
    }
  });

  it("puts a Vera Rubin tray's parts and optics under it", () => {
    const r = rackByKey("NAR01-C3-R01")!;
    const ct = assetsForRack(r).filter((a) => a.parent === "NAR01-C3-R01/CT01");
    const n = (cat: string) => ct.filter((a) => a.category === cat).length;
    expect(n("CPU")).toBe(2);
    expect(n("GPU")).toBe(4);
    expect(n("Transceiver")).toBe(6); // 4 twin-port OSFP (one per ConnectX-9 module) and 2 BlueField-4 ports
    expect(n("SOCAMM")).toBe(16);
    expect(ct.find((a) => a.category === "Transceiver")!.port).toBe("C1_1");
  });

  it("follows the DGX guides' port roles", () => {
    const net = (gen: keyof typeof GENS, key: string, port: string) => GENS[gen].devices.find((d) => d.key === key)!.ports.find((p) => p.id === port)!.net;
    expect(net("GB200", "CT01", "Left BF3 P1")).toBe("storage");
    expect(net("GB200", "CT01", "Left BF3 P2")).toBe("inband");
    expect(net("GB300", "CT01", "BF3 P1")).toBe("storage");
    expect(net("VR", "CT01", "BF4 P1")).toBe("inband");
    expect(net("VR", "CT01", "BF4 P2")).toBe("storage");
    expect(GENS.VR.devices.filter((d) => d.kind === "power_shelf").map((d) => d.h)).toEqual([3, 3, 3, 3]);
    expect(GENS.GB200.devices.filter((d) => d.kind === "power_shelf")).toHaveLength(8);
    expect(GENS.H100.devices.find((d) => d.key === "SRV1")!.ports.filter((p) => p.net === "compute").map((p) => p.id)).toEqual(["OSFP1P1", "OSFP1P2", "OSFP2P1", "OSFP2P2", "OSFP3P1", "OSFP3P2", "OSFP4P1", "OSFP4P2"]);
  });

  it("cables every port to a far end, and the compute fabric rail-optimized", () => {
    for (const r of racks()) {
      const links = linksForRack(r);
      expect(new Set(links.map((l) => l.id)).size).toBe(links.length);
      const far = links.filter((l) => l.net !== "power").map((l) => `${l.b_node} ${l.b_port}`);
      expect(new Set(far).size, r.key).toBe(far.length);
    }
    const vr = linksForRack(rackByKey("NAR01-C3-R02")!).filter((l) => l.net === "compute");
    expect(vr.every((l) => /^NAR01-C3-[AB]-LEAF[1-4]$/.test(l.b_node))).toBe(true);
    expect(vr.filter((l) => l.a_device === "NAR01-C3-R02/CT01")).toHaveLength(8);
  });
});

describe("a collection", () => {
  it("finds every seeded fault and nothing else", () => {
    const seen = new Set<string>();
    for (const r of racks()) for (const f of fresh(r.key).findings) {
      expect(f.fault_id, `${r.key} ${f.title}`).not.toBeNull();
      seen.add(f.fault_id!);
    }
    expect(FAULTS.filter((f) => !seen.has(f.id)).map((f) => f.id)).toEqual([]);
  });

  it("shows a clean rack as fully verified", () => {
    const s = fresh("NAR01-C1-R01");
    expect(s.findings).toEqual([]);
    expect(s.coverage.verified + s.coverage.label_pending).toBe(s.coverage.assets);
    expect(s.coverage.links_verified).toBe(s.coverage.links);
    expect(s.coverage.power_verified).toBe(s.coverage.power_inputs);
  });

  it("reports a tray swap once, by serial, not as many serial mismatches", () => {
    const f = fresh("NAR01-C3-R01").findings.filter((x) => x.fault_id === "NAR01-C3-R01:tray_swap:CT04+CT05");
    expect(f).toHaveLength(1);
    expect(f[0].category).toBe("inventory");
  });

  it("clears an RMA'd part once the DCIM is updated", () => {
    const id = "NAR01-C1-R03:part_replaced:NAR01-C1-R03/SRV2/GPU-5";
    expect(fresh("NAR01-C1-R03").findings.some((f) => f.fault_id === id)).toBe(true);
    const s = fresh("NAR01-C1-R03", [res(id, "update_dcim")]);
    expect(s.findings.some((f) => f.fault_id === id)).toBe(false);
    const gpu = assetsForRack(rackByKey("NAR01-C1-R03")!).find((a) => a.id === "NAR01-C1-R03/SRV2/GPU-5")!;
    expect(s.dcim.get(gpu.id)).toBe(newSerial(gpu));
  });

  it("keeps a reported field fix pending until the next collection sees it", () => {
    const id = "NAR01-C1-R03:psu_unplugged:NAR01-C1-R03|SRV1|PSU4";
    const pending = fresh("NAR01-C1-R03", [res(id, "field_fix", false)]).findings.find((f) => f.fault_id === id)!;
    expect(pending.status).toBe("pending_verification");
    expect(fresh("NAR01-C1-R03", [res(id, "field_fix", true)]).findings.some((f) => f.fault_id === id)).toBe(false);
  });

  it("marks an acknowledged finding and keeps it", () => {
    const id = "WARD01-C3-R01:no_lldp:WARD01-C3-R01/CT01+WARD01-C3-R01/CT02+WARD01-C3-R01/CT03";
    expect(faultById(id)).toBeTruthy();
    const f = fresh("WARD01-C3-R01", [res(id, "acknowledge")]).findings.find((x) => x.fault_id === id)!;
    expect(f.status).toBe("acknowledged");
  });

  it("verifies unscanned labels once they are scanned", () => {
    const ids = ["MAD01-C3-R01/CC1", "MAD01-C3-R01/CC2", "MAD01-C3-R01/CC3", "MAD01-C3-R01/CC4"];
    expect(fresh("MAD01-C3-R01").coverage.label_pending).toBe(4);
    const s = fresh("MAD01-C3-R01", [], ids);
    expect(s.coverage.label_pending).toBe(0);
    expect(s.findings.some((f) => f.type === "label_unscanned")).toBe(false);
  });

  it("offers only resolutions that fit each fault", () => {
    for (const f of FAULTS) expect(RESOLUTIONS[f.type].length).toBeGreaterThan(0);
    for (const r of racks()) for (const f of fresh(r.key).findings) expect(f.resolutions.length).toBeGreaterThan(0);
  });
});

describe("raw collector output", () => {
  it("prints each method for every generation", () => {
    for (const key of ["NAR01-C1-R01", "NAR01-C2-R01", "WARD01-C2-R01", "NAR01-C3-R01"]) {
      const s = fresh(key);
      for (const m of METHODS) expect(rawOutput(s, m).length, `${key} ${m}`).toBeGreaterThan(40);
    }
  });

  it("shows the evidence for findings", () => {
    expect(rawOutput(fresh("WARD01-C1-R05"), "redfish", "SRV4")).toMatch(/connect timeout/);
    expect(rawOutput(fresh("NAR01-C3-R02"), "host", "CT11")).toMatch(/No such device/);
    expect(rawOutput(fresh("MAD01-C2-R02"), "lldp")).toMatch(/unknown-laptop/);
    expect(rawOutput(fresh("NAR01-C3-R03"), "nvos")).toMatch(/cable-cartridge/);
    expect(rawOutput(fresh("NAR01-C3-R01"), "power")).toMatch(/NAR01 RPP-3A/);
    const doc = rawOutput(fresh("NAR01-C3-R01"), "redfish", "CT01");
    expect(JSON.parse(doc.slice(doc.indexOf("{"), doc.lastIndexOf("\n\nGET"))).Assembly.Assemblies.length).toBeGreaterThan(5);
    expect(doc).toMatch(/FirmwareInventory/);
    expect(rawOutput(fresh("NAR01-C3-R01"), "host", "CT01")).toMatch(/ethtool -m enP1p3s0f0np0/);
    expect(rawOutput(fresh("NAR01-C2-R01"), "host", "CT01")).toMatch(/ethtool -m ibp3s0/);
  });
});

describe("Workers AI guard rails", () => {
  it("rejects numbers and codes that are not in the facts", () => {
    const facts = "Rack NAR01-C3-R01: CT04 and CT05 swapped. 3 findings.";
    expect(ungrounded("CT04 and CT05 are swapped in NAR01-C3-R01; 3 findings.", facts)).toEqual([]);
    expect(ungrounded("CT07 is swapped; 9 findings.", facts)).toEqual(expect.arrayContaining(["9", "CT07"]));
    expect(codesIn("serial CT1234567890 at U12")).toEqual(["CT1234567890", "U12"]);
  });

  it("writes a template note and work order without the model", async () => {
    const s = fresh("NAR01-C3-R01");
    expect(rackTemplate("NAR01-C3-R01", s.findings, s.coverage)).toMatch(/findings are open/);
    const w = await workOrder(undefined, s.findings[0]);
    expect(w.source).toBe("template");
    expect(w.text).toMatch(/Steps:\n1\./);
    expect(w.title).toMatch(/^\[(CRITICAL|MAJOR|MINOR|INFO)\] NAR01-C3-R01/);
  });

  it("routes questions by keywords when the model is not there", () => {
    expect(ruleRoute("What is wrong with power in Madison?")).toEqual({ tool: "list_findings", args: { site: "MAD01", category: "power" } });
    expect(ruleRoute("Show NAR01-C3-R01").tool).toBe("rack_status");
    expect(ruleRoute("Which links are down in MAD01-C2-R02?").args).toMatchObject({ rack: "MAD01-C2-R02", status: "down" });
    expect(ruleRoute("How is the fleet doing?").tool).toBe("fleet_summary");
  });
});
