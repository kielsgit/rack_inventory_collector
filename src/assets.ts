// Every rack, device, part and optic in the fleet, as the DCIM records it: serial, asset tag, PO and line, shipment,
// firmware baseline and management MAC. Seeded, so it is the same on every request.
import type { DeviceKind, DeviceSpec, PoClass } from "./catalog";
import { clusterById, racks, type RackDef } from "./fleet";
import { hashSeed, rng } from "./rng";

export type AssetKind = "rack" | "device" | "component";

export interface Asset {
  id: string;
  rack_key: string;
  site: string;
  cluster: string;
  rack_label: string;
  kind: AssetKind;
  device_kind: DeviceKind | "rack" | null; // for racks and devices
  device_key: string | null; // "CT07"; for components, their device's key
  category: string;
  name: string;
  parent: string | null;
  u: number | null;
  h: number;
  slot: number | null; // a component's position in its device, per category, from 1
  port: string | null; // an optic's port
  model: string;
  serial: string; // as the DCIM records it
  asset_tag: string | null; // racks and devices only
  po_number: string;
  po_line: number;
  po_class: PoClass;
  shipment_id: string;
  firmware: string | null; // devices with a controller: the cluster baseline
  mac: string | null; // devices with a BMC or management port: the MAC the management network should see
  capture: string; // how it is read: redfish, nvos, switch_os, pdu, label, host (optics), part (read with its device)
}

const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PREFIX: Record<string, string> = {
  rack: "RK", server: "SV", compute_tray: "CT", switch_tray: "NS", power_shelf: "PS", tor_switch: "MT", pdu: "PD",
  cartridge: "CC", manifold: "MF", busbar: "BB", leak_sensor: "LS",
  GPU: "GP", CPU: "CP", DIMM: "DM", SOCAMM: "SM", NIC: "NC", DPU: "DP", NVMe: "NV", "Boot drive": "BD", PSU: "PU", Fan: "FN",
  NVSwitch: "SW", Transceiver: "TR",
};

/** A serial for an asset: a 2-letter kind prefix and 10 seeded characters. */
export function serialFor(id: string, category: string): string {
  const r = rng(hashSeed(`serial|${id}`));
  let s = PREFIX[category] ?? "XX";
  for (let i = 0; i < 10; i++) s += ALPHA[Math.floor(r() * ALPHA.length)];
  return s;
}

export function macFor(id: string, port: string): string {
  const h = hashSeed(`mac|${id}|${port}`);
  const b = [0x7c, 0xfe, 0x90, (h >>> 16) & 0xff, (h >>> 8) & 0xff, h & 0xff];
  return b.map((x) => x.toString(16).padStart(2, "0")).join(":");
}

export function poNumber(cluster: string, cls: PoClass): string {
  return `45${String(hashSeed(`po|${cluster}|${cls}`) % 100_000_000).padStart(8, "0")}`;
}

/** Racks ship two to a shipment, in order. */
export const shipmentId = (rack: RackDef) => `SHP-${rack.cluster}-W${String(Math.floor(rack.index / 2) + 1).padStart(2, "0")}`;

const safe = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "_");
export const optId = (deviceId: string, portId: string) => `${deviceId}/OPT-${safe(portId)}`;

function tagFor(rack: RackDef, id: string): string {
  const yy = clusterById(rack.cluster)!.deployed.slice(2, 4);
  return `A${yy}-${rack.site.slice(0, 3)}-${String(hashSeed(`tag|${id}`) % 1_000_000).padStart(6, "0")}`;
}

const cache = new Map<string, Asset[]>();

export function assetsForRack(rack: RackDef): Asset[] {
  const hit = cache.get(rack.key);
  if (hit) return hit;
  const ship = shipmentId(rack);
  const lines: Record<PoClass, number> = { compute: 0, network: 0, facility: 0 };
  const nextLine = (c: PoClass) => (lines[c] += 10);
  const base = { rack_key: rack.key, site: rack.site, cluster: rack.cluster, rack_label: rack.id, shipment_id: ship };
  const out: Asset[] = [];
  const rackId = `${rack.key}/RACK`;
  out.push({
    ...base, id: rackId, kind: "rack", device_kind: "rack", device_key: null, category: "Rack", name: `Rack ${rack.id}`, parent: null,
    u: null, h: rack.spec.rackU, slot: null, port: null, model: `${rack.spec.label} rack`, serial: serialFor(rackId, "rack"),
    asset_tag: tagFor(rack, rackId), po_number: poNumber(rack.cluster, "facility"), po_line: nextLine("facility"), po_class: "facility",
    firmware: null, mac: null, capture: "label",
  });
  for (const d of rack.spec.devices) out.push(...deviceAssets(rack, d, base, nextLine));
  cache.set(rack.key, out);
  return out;
}

function deviceAssets(rack: RackDef, d: DeviceSpec, base: Pick<Asset, "rack_key" | "site" | "cluster" | "rack_label" | "shipment_id">, nextLine: (c: PoClass) => number): Asset[] {
  const id = `${rack.key}/${d.key}`;
  const po = poNumber(rack.cluster, d.po_class);
  const line = nextLine(d.po_class);
  const mgmt = d.ports.find((p) => p.net === "oob");
  const out: Asset[] = [{
    ...base, id, kind: "device", device_kind: d.kind, device_key: d.key, category: d.kind, name: d.name, parent: `${rack.key}/RACK`,
    u: d.u, h: d.h, slot: null, port: null, model: d.model, serial: serialFor(id, d.kind), asset_tag: tagFor(rack, id),
    po_number: po, po_line: line, po_class: d.po_class, firmware: rack.spec.firmware[d.kind] ?? null,
    mac: mgmt ? macFor(id, mgmt.id) : null, capture: d.capture,
  }];
  const comp = (cid: string, category: string, name: string, slot: number, model: string, port: string | null, capture: string): Asset => ({
    ...base, id: cid, kind: "component", device_kind: null, device_key: d.key, category, name, parent: id, u: null, h: 0, slot, port, model,
    serial: serialFor(cid, category), asset_tag: null, po_number: po, po_line: line, po_class: d.po_class, firmware: null, mac: null, capture,
  });
  const slots: Record<string, number> = {};
  for (const p of d.parts) {
    for (let i = 0; i < p.count; i++) {
      const slot = (slots[p.category] = (slots[p.category] ?? 0) + 1);
      out.push(comp(`${id}/${safe(p.category)}-${slot}`, p.category, `${p.category} ${slot}`, slot, p.part, null, d.capture === "label" ? "label" : "part"));
    }
  }
  let t = 0;
  for (const p of d.ports) {
    if (!p.optic) continue;
    t += 1;
    out.push(comp(optId(id, p.id), "Transceiver", `Transceiver ${t}`, t, p.optic, p.id, d.kind === "tor_switch" ? "switch_os" : "host"));
  }
  return out;
}

let allCache: Asset[] | null = null;
export function allAssets(): Asset[] {
  return (allCache ??= racks().flatMap(assetsForRack));
}

let byId: Map<string, Asset> | null = null;
export const assetById = (id: string) => (byId ??= new Map(allAssets().map((a) => [a.id, a]))).get(id);

let bySerial: Map<string, Asset> | null = null;
export const assetBySerial = (s: string) => (bySerial ??= new Map(allAssets().map((a) => [a.serial, a]))).get(s);

let byTag: Map<string, Asset> | null = null;
export const assetByTag = (s: string) => (byTag ??= new Map(allAssets().filter((a) => a.asset_tag).map((a) => [a.asset_tag!, a]))).get(s);
