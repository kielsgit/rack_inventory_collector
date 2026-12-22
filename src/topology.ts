// The cabling and power chain the DCIM says each rack should have. This is the "expected" side that a collection
// is compared with.
//
// - Compute fabric: rail-optimized. NIC port n of every node in a cluster goes to leaf switch n ("rail n"), on the
//   port numbered by the node's place in the cluster.
// - Storage and in-band: alternate between the A and B leaf of the cluster.
// - Out-of-band: every RJ45 management port goes to the rack's ToR switches, ToR 1 first, 46 ports each.
// - Power: NVL72 shelf inputs go to remote power panel (RPP) circuits, alternating feed A and B; HGX server PSUs go
//   to rack PDU A (PSU1-3) and B (PSU4-6), and each PDU to a circuit. NVL72 ToR switches take DC from the bus bar.
import { assetsForRack, optId } from "./assets";
import type { Net } from "./catalog";
import { racks, type RackDef } from "./fleet";

export interface Link {
  id: string; // `${rack}|${device key}|${port}`
  rack_key: string;
  net: Net;
  a_device: string; // asset id of the end that is in this rack
  a_name: string;
  a_port: string;
  b_node: string; // switch, PDU, ToR or circuit name
  b_port: string;
  b_device: string | null; // asset id when the far end is in the rack (ToR, PDU)
  gbps: number | null;
  medium: "fiber" | "copper" | "power";
  optic: string | null; // asset id of the optic in the near port
  kw: number | null; // expected load, for power links
}

const NODE_KINDS = new Set(["server", "compute_tray"]);
const TOR_PORTS = 46;

/** The panel and breaker that feed a rack's power input. */
export function circuitName(rack: RackDef, feed: "A" | "B") {
  return `${rack.site} RPP-${rack.cluster.split("-C")[1]}${feed}`;
}

const cache = new Map<string, Link[]>();

export function linksForRack(rack: RackDef): Link[] {
  const hit = cache.get(rack.key);
  if (hit) return hit;
  const devs = rack.spec.devices;
  const nodes = devs.filter((d) => NODE_KINDS.has(d.kind));
  const perRack = nodes.length;
  const out: Link[] = [];
  const devId = (k: string) => `${rack.key}/${k}`;
  const mk = (d: (typeof devs)[number], portId: string, net: Net, b_node: string, b_port: string, b_device: string | null, extra: Partial<Link> = {}): Link => {
    const p = d.ports.find((x) => x.id === portId)!;
    return {
      id: `${rack.key}|${d.key}|${portId}`, rack_key: rack.key, net, a_device: devId(d.key), a_name: d.name, a_port: portId,
      b_node, b_port, b_device, gbps: p.gbps ?? null, medium: p.optic ? "fiber" : net === "power" ? "power" : "copper",
      optic: p.optic ? optId(devId(d.key), portId) : null, kw: null, ...extra,
    };
  };

  // Compute, storage and in-band fabrics.
  nodes.forEach((d, i) => {
    const globalNode = rack.index * perRack + i + 1;
    let rail = 0, s = 0, m = 0;
    for (const p of d.ports) {
      // Rail-optimized: rail n of every tray to leaf n. Where the fabric has two planes (Vera Rubin), each plane has its own leaves.
      if (p.net === "compute") {
        ++rail;
        out.push(mk(d, p.id, "compute", p.plane ? `${rack.cluster}-${p.plane}-LEAF${p.rail}` : `${rack.cluster}-LEAF${rail}`, `p${globalNode}`, null));
      }
      if (p.net === "storage") out.push(mk(d, p.id, "storage", `${rack.cluster}-STOR-${s++ % 2 ? "B" : "A"}`, `p${globalNode}`, null));
      if (p.net === "inband") out.push(mk(d, p.id, "inband", `${rack.cluster}-INB-${m++ % 2 ? "B" : "A"}`, `p${globalNode}`, null));
    }
  });

  // Out-of-band and NVLink management: fill ToR 1, then ToR 2.
  const mgmtOrder: [string, string][] = [];
  const add = (kind: string, test: (portId: string) => boolean) => {
    for (const d of devs) if (d.kind === kind) for (const p of d.ports) if ((p.net === "oob" || p.net === "nvmgmt") && test(p.id)) mgmtOrder.push([d.key, p.id]);
  };
  add("server", () => true);
  add("compute_tray", (p) => p === "BMC");
  add("compute_tray", (p) => p !== "BMC");
  add("switch_tray", (p) => p === "BMC");
  add("switch_tray", (p) => p === "MGMT1");
  add("switch_tray", (p) => p === "MGMT2");
  add("power_shelf", () => true);
  add("pdu", () => true);
  mgmtOrder.forEach(([k, portId], i) => {
    const tor = i < TOR_PORTS ? "TOR1" : "TOR2";
    const d = devs.find((x) => x.key === k)!;
    const net = d.ports.find((p) => p.id === portId)!.net;
    out.push(mk(d, portId, net, `${rack.key}-${tor}`, `swp${(i % TOR_PORTS) + 1}`, devId(tor)));
  });
  // Each ToR has one uplink to each aggregation switch; a rack's ToRs take adjacent ports there.
  const aggBase = (rack.index + (parseInt(rack.cluster.split("-C")[1]) - 1) * 16) * 2;
  devs.filter((d) => d.kind === "tor_switch").forEach((t, ti) => {
    t.ports.filter((p) => p.net === "uplink").forEach((p, j) => out.push(mk(t, p.id, "uplink", `${rack.site}-OOB-AGG${j + 1}`, `swp${aggBase + ti + 1}`, null)));
  });

  // Power.
  const shelves = devs.filter((d) => d.kind === "power_shelf");
  if (shelves.length) {
    const inputs = shelves.flatMap((d) => d.ports.filter((p) => p.net === "power").map((p) => ({ d, p })));
    const kwEach = Math.round((rack.spec.kw / inputs.length) * 10) / 10;
    const breaker = { A: rack.index * Math.ceil(inputs.length / 2), B: rack.index * Math.ceil(inputs.length / 2) };
    inputs.forEach(({ d, p }, i) => {
      const feed = i % 2 ? "B" : "A";
      breaker[feed] += 1;
      out.push(mk(d, p.id, "power", circuitName(rack, feed), `CB-${String(breaker[feed]).padStart(2, "0")}`, null, { kw: kwEach }));
    });
  } else {
    const srv = devs.filter((d) => d.kind === "server");
    const kwPsu = Math.round(((rack.spec.kw - 1) / (srv.length * 6)) * 10) / 10;
    srv.forEach((d, i) => {
      for (let k = 1; k <= 6; k++) {
        const pdu = k <= 3 ? "PDUA" : "PDUB";
        out.push(mk(d, `PSU${k}`, "power", `${rack.key} ${pdu === "PDUA" ? "PDU A" : "PDU B"}`, `Outlet ${i * 3 + ((k - 1) % 3) + 1}`, devId(pdu), { kw: kwPsu }));
      }
    });
    for (const t of devs.filter((d) => d.kind === "tor_switch")) {
      out.push(mk(t, "PSU1", "power", `${rack.key} PDU A`, "Outlet 13", devId("PDUA"), { kw: 0.2 }));
      out.push(mk(t, "PSU2", "power", `${rack.key} PDU B`, "Outlet 13", devId("PDUB"), { kw: 0.2 }));
    }
    const half = Math.round(((rack.spec.kw) / 2) * 10) / 10;
    const pa = devs.find((d) => d.key === "PDUA")!, pb = devs.find((d) => d.key === "PDUB")!;
    out.push(mk(pa, "INPUT", "power", circuitName(rack, "A"), `CB-${String(rack.index + 1).padStart(2, "0")}`, null, { kw: half }));
    out.push(mk(pb, "INPUT", "power", circuitName(rack, "B"), `CB-${String(rack.index + 1).padStart(2, "0")}`, null, { kw: half }));
  }
  cache.set(rack.key, out);
  return out;
}

/** NVLink: each compute tray's GPUs reach the switch trays over the backplane; NVOS reports how many links are up. */
/** NVLink ports per compute tray: the rack's switch tray ports (9 trays x ASICs x 72) shared by the 18 compute trays.
 *  Blackwell: 9 x 2 x 72 / 18 = 72 (4 GPUs x 18 links). Vera Rubin: 9 x 4 x 72 / 18 = 144. */
export const nvlinksPerTray = (gen: string) => (gen === "VR" ? 144 : 72);

export function allLinks(): Link[] {
  return racks().flatMap(linksForRack);
}

/** Every asset id that a link touches, for lookups from the UI. */
export function linksForDevice(rack: RackDef, deviceId: string): Link[] {
  return linksForRack(rack).filter((l) => l.a_device === deviceId || l.b_device === deviceId);
}

export const _forTests = { assetsForRack };
