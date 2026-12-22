// A collection run: what the collectors see in a rack (Redfish, NVOS, LLDP and FDB, the fabric, host tools, power
// meters, label scans), and the reconciliation that compares it with the DCIM and turns every difference into a
// finding. The "truth" is the DCIM plus the seeded faults that are still in the field; the DCIM is the asset model
// plus any changes accepted into it. Findings come from comparing the two, not from the fault list: the faults only
// say what is physically different, the comparison has to find it.
import { assetsForRack, serialFor, type Asset } from "./assets";
import { faultsForRack, RESOLUTIONS, type Fault, type FaultType } from "./faults";
import { rackByKey, type RackDef } from "./fleet";
import { linksForRack, nvlinksPerTray, type Link } from "./topology";

export type Category = "inventory" | "cabling" | "power" | "label";
export type Severity = "critical" | "major" | "minor" | "info";
export type ResolutionKind = "update_dcim" | "field_fix" | "scan" | "acknowledge";

/** What has been done about a fault: recorded in the ledger. A field fix shows only after the next collection. */
export interface Resolution { fault_id: string; kind: ResolutionKind; at: number; applied: boolean }

export interface Finding {
  id: string;
  fault_id: string | null; // the fault behind it, so it can be resolved
  rack_key: string;
  site: string;
  cluster: string;
  category: Category;
  severity: Severity;
  type: FaultType | "unexplained";
  title: string;
  subject: string; // asset id or link id
  subject_name: string;
  u: number | null;
  expected: string;
  observed: string;
  method: string; // which collector saw it
  fix: string;
  resolutions: ResolutionKind[];
  status: "open" | "pending_verification" | "acknowledged";
}

export interface ObservedAsset { id: string; serial: string | null; present: boolean; reachable: boolean; firmware: string | null; via: string }
export interface ObservedLink {
  id: string;
  up: boolean;
  far_node: string | null;
  far_port: string | null;
  gbps: number | null;
  via: "LLDP" | "FDB" | "ibnetdiscover" | "meter" | "PDU outlet" | "none";
  kw: number | null;
}

export interface Coverage {
  assets: number; verified: number; mismatched: number; missing: number; unverified: number; label_pending: number;
  links: number; links_verified: number; links_mismatched: number; links_down: number; links_via_fdb: number;
  power_inputs: number; power_verified: number; power_mismatched: number;
  nvlink_expected: number; nvlink_up: number;
}

export interface RackState {
  rack_key: string;
  collected_at: number;
  dcim: Map<string, string>; // asset id -> serial the DCIM holds now
  dcimLinks: Map<string, { b_node: string; b_port: string }>;
  observed: Map<string, ObservedAsset>;
  observedLinks: Map<string, ObservedLink>;
  extraNeighbors: { tor: string; port: string; mac: string; name: string }[];
  nvlink: { tray: string; expected: number; up: number }[];
  findings: Finding[];
  coverage: Coverage;
}

export const newSerial = (a: Asset) => serialFor(`${a.id}|replacement`, a.category);

/** A relative id under a device, so a tray's parts can be matched to the other tray's parts in a swap. */
const under = (deviceId: string, id: string) => (id === deviceId ? "" : id.startsWith(deviceId + "/") ? id.slice(deviceId.length) : null);


export function rackState(rackKey: string, resolutions: Resolution[], scanned: Set<string>, collectedAt: number): RackState {
  const rack = rackByKey(rackKey)!;
  const assets = assetsForRack(rack);
  const links = linksForRack(rack);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const resOf = new Map(resolutions.map((r) => [r.fault_id, r]));
  const faults = faultsForRack(rack.key);
  /** Physically still there: no field fix has been applied (a fix that is only reported is not applied yet). */
  const inField = (f: Fault) => !(resOf.get(f.id)?.kind === "field_fix" && resOf.get(f.id)!.applied);
  /** The DCIM was changed to match the field. */
  const accepted = (f: Fault) => resOf.get(f.id)?.kind === "update_dcim";

  // ---------- the truth ----------
  const truthSerial = new Map(assets.map((a) => [a.id, a.serial]));
  const truthPresent = new Map(assets.map((a) => [a.id, true]));
  const truthFirmware = new Map(assets.filter((a) => a.kind === "device").map((a) => [a.id, a.firmware]));
  const reachable = new Map(assets.filter((a) => a.kind === "device").map((a) => [a.id, true]));
  const far = new Map(links.map((l) => [l.id, { b_node: l.b_node, b_port: l.b_port }]));
  const linkUp = new Map(links.map((l) => [l.id, true]));
  const linkGbps = new Map(links.map((l) => [l.id, l.gbps]));
  const lldp = new Map(links.map((l) => [l.id, true]));
  const extraNeighbors: RackState["extraNeighbors"] = [];
  const nvDown = new Map<string, number>();
  const psuOff = new Set<string>();

  // ---------- the DCIM, with what has been accepted into it ----------
  const dcim = new Map(assets.map((a) => [a.id, a.serial]));
  const dcimLinks = new Map(links.map((l) => [l.id, { b_node: l.b_node, b_port: l.b_port }]));

  const swapUnder = (m: Map<string, string>, a: string, b: string) => {
    const devA = `${rack.key}/${a}`, devB = `${rack.key}/${b}`;
    const pairs: [string, string][] = [];
    for (const x of assets) {
      const rel = under(devA, x.id);
      if (rel !== null && byId.has(devB + rel)) pairs.push([x.id, devB + rel]);
    }
    const before = new Map(m);
    for (const [x, y] of pairs) { m.set(x, before.get(y)!); m.set(y, before.get(x)!); }
  };

  for (const f of faults) {
    const live = inField(f);
    const t = f.targets;
    switch (f.type) {
      case "part_replaced": {
        // An RMA: the part (and, for a whole tray, everything in it) carries new serials.
        const root = t[0];
        for (const x of assets) {
          if (x.id !== root && !x.id.startsWith(root + "/")) continue;
          if (live) truthSerial.set(x.id, newSerial(x));
          if (accepted(f)) dcim.set(x.id, newSerial(x));
        }
        break;
      }
      case "tray_swap":
        if (live) swapUnder(truthSerial, t[0], t[1]);
        if (accepted(f)) swapUnder(dcim, t[0], t[1]);
        break;
      case "part_missing":
        if (live) truthPresent.set(t[0], false);
        break;
      case "firmware_drift":
        if (live) truthFirmware.set(t[0], String(f.data!.observed));
        break;
      case "bmc_unreachable":
        if (live) reachable.set(t[0], false);
        break;
      case "cable_swap":
      case "oob_swap": {
        if (live) { const a = far.get(t[0])!, b = far.get(t[1])!; far.set(t[0], b); far.set(t[1], a); }
        if (accepted(f)) { const a = dcimLinks.get(t[0])!, b = dcimLinks.get(t[1])!; dcimLinks.set(t[0], b); dcimLinks.set(t[1], a); }
        break;
      }
      case "wrong_switch":
        if (live) far.set(t[0], { b_node: String(f.data!.node), b_port: String(f.data!.port) });
        break;
      case "link_degraded":
        if (live) linkGbps.set(t[0], Number(f.data!.gbps));
        break;
      case "link_down":
        if (live) linkUp.set(t[0], false);
        break;
      case "no_lldp":
        // An OEM BMC with LLDP off: its port is still seen in the ToR's FDB by MAC. Acknowledging keeps it so.
        if (live) for (const dev of t) for (const l of links) if (l.a_device === dev && l.net === "oob") lldp.set(l.id, false);
        break;
      case "whip_wrong_circuit":
        if (live) far.set(t[0], { b_node: String(f.data!.circuit), b_port: String(f.data!.breaker) });
        if (accepted(f)) dcimLinks.set(t[0], { b_node: String(f.data!.circuit), b_port: String(f.data!.breaker) });
        break;
      case "psu_unplugged":
        if (live) psuOff.add(t[0]);
        break;
      case "unexpected_neighbor":
        if (live) extraNeighbors.push({ tor: t[0], port: String(f.data!.port), mac: String(f.data!.mac), name: String(f.data!.name) });
        break;
      case "nvlink_down":
        if (live) nvDown.set(t[0], Number(f.data!.down));
        break;
      case "label_unscanned":
        break;
    }
  }
  // A part that is not there has no link either.
  for (const l of links) if (l.optic && !truthPresent.get(l.optic)) linkUp.set(l.id, false);

  // ---------- what the collectors report ----------
  const observed = new Map<string, ObservedAsset>();
  const deviceOf = (a: Asset) => (a.kind === "device" ? a : a.parent ? byId.get(a.parent) : undefined);
  const labelPendingIds = new Set(
    faults.filter((f) => f.type === "label_unscanned").flatMap((f) => f.targets).filter((id) => !scanned.has(id)),
  );
  for (const a of assets) {
    const dev = deviceOf(a);
    const devReachable = !dev || dev.kind !== "device" ? true : reachable.get(dev.id) !== false;
    let via = a.capture;
    if (a.capture === "part") via = dev?.capture ?? "redfish";
    const labelOnly = via === "label" || a.kind === "rack";
    if (labelOnly || labelPendingIds.has(a.id)) {
      const pending = labelPendingIds.has(a.id);
      observed.set(a.id, { id: a.id, serial: pending ? null : truthSerial.get(a.id)!, present: true, reachable: !pending, firmware: null, via: "label scan" });
      continue;
    }
    observed.set(a.id, {
      id: a.id,
      serial: devReachable && truthPresent.get(a.id) ? truthSerial.get(a.id)! : null,
      present: truthPresent.get(a.id)!,
      reachable: devReachable,
      firmware: a.kind === "device" && devReachable ? truthFirmware.get(a.id) ?? null : null,
      via: via === "redfish" ? "Redfish" : via === "nvos" ? "NVOS" : via === "switch_os" ? "switch OS" : via === "pdu" ? "PDU" : via === "host" ? "host (ethtool -m)" : via,
    });
  }

  const observedLinks = new Map<string, ObservedLink>();
  const shelfLoad = new Map<string, number>();
  for (const l of links) {
    const f = far.get(l.id)!;
    if (l.net === "power") {
      const off = psuOff.has(l.id);
      observedLinks.set(l.id, { id: l.id, up: !off, far_node: f.b_node, far_port: f.b_port, gbps: null, via: l.b_device ? "PDU outlet" : "meter", kw: off ? 0 : l.kw });
      shelfLoad.set(l.id, off ? 0 : l.kw ?? 0);
      continue;
    }
    const up = linkUp.get(l.id)!;
    let via: ObservedLink["via"] = "LLDP";
    if (l.net === "compute") via = "ibnetdiscover";
    if (!lldp.get(l.id)) via = "FDB";
    if (!up) via = "none";
    observedLinks.set(l.id, {
      id: l.id, up, far_node: up ? f.b_node : null, far_port: up ? f.b_port : null, gbps: up ? linkGbps.get(l.id) ?? null : null,
      via, kw: null,
    });
  }
  // An unplugged PSU's share moves to the other supplies of the same server.
  for (const l of links) {
    if (!psuOff.has(l.id)) continue;
    const share = l.kw ?? 0;
    const siblings = links.filter((x) => x.net === "power" && x.a_device === l.a_device && x.id !== l.id && !psuOff.has(x.id));
    for (const s of siblings) observedLinks.get(s.id)!.kw = Math.round(((s.kw ?? 0) + share / siblings.length) * 10) / 10;
  }

  const nvlink = assets
    .filter((a) => a.device_kind === "compute_tray" && rack.spec.nvl)
    .map((a) => ({ tray: a.id, expected: nvlinksPerTray(rack.gen), up: nvlinksPerTray(rack.gen) - (nvDown.get(a.id) ?? 0) }));

  const findings = reconcile(rack, assets, links, dcim, dcimLinks, observed, observedLinks, extraNeighbors, nvlink, faults, resOf, labelPendingIds, truthFirmware);
  const coverage = coverageOf(assets, links, dcim, dcimLinks, observed, observedLinks, nvlink);
  return { rack_key: rack.key, collected_at: collectedAt, dcim, dcimLinks, observed, observedLinks, extraNeighbors, nvlink, findings, coverage };
}

// ---------- reconciliation ----------

function reconcile(
  rack: RackDef, assets: Asset[], links: Link[], dcim: Map<string, string>, dcimLinks: RackState["dcimLinks"],
  observed: Map<string, ObservedAsset>, observedLinks: Map<string, ObservedLink>, extra: RackState["extraNeighbors"],
  nvlink: RackState["nvlink"], faults: Fault[], resOf: Map<string, Resolution>, labelPending: Set<string>, firmwareSeen: Map<string, string | null>,
): Finding[] {
  const out: Finding[] = [];
  const byId = new Map(assets.map((a) => [a.id, a]));
  const bySerialInDcim = new Map(assets.map((a) => [dcim.get(a.id)!, a]));
  const linkById = new Map(links.map((l) => [l.id, l]));
  /** The fault that explains a subject, to offer its resolutions; null when nothing does (a true surprise). */
  const faultFor = (type: FaultType, subject: string) => faults.find((f) => f.type === type && (f.targets.includes(subject) || f.targets.some((t) => subject.startsWith(`${rack.key}/${t}`) || subject.startsWith(t + "/"))));
  const statusOf = (f: Fault | undefined): Finding["status"] => {
    const r = f && resOf.get(f.id);
    if (!r) return "open";
    if (r.kind === "acknowledge") return "acknowledged";
    if (r.kind === "field_fix" && !r.applied) return "pending_verification";
    return "open";
  };
  const deviceU = (id: string) => { const a = byId.get(id); const d = a?.kind === "device" ? a : a?.parent ? byId.get(a.parent) : undefined; return d?.u ?? null; };
  const push = (f: Fault | undefined, x: Omit<Finding, "id" | "fault_id" | "rack_key" | "site" | "cluster" | "resolutions" | "status" | "u">) => {
    const resolutions = f ? RESOLUTIONS[f.type] : (["field_fix"] as ResolutionKind[]);
    out.push({
      ...x, id: `${rack.key}:${x.type}:${x.subject}`, fault_id: f?.id ?? null, rack_key: rack.key, site: rack.site, cluster: rack.cluster,
      u: deviceU(x.subject.split("|").length > 1 ? linkById.get(x.subject)!.a_device : x.subject), resolutions, status: statusOf(f),
    });
  };

  // Tray swaps first: two devices each carrying the other's serial.
  const swapped = new Set<string>();
  for (const a of assets) {
    if (a.kind !== "device" || swapped.has(a.id)) continue;
    const o = observed.get(a.id)!;
    if (!o.serial || o.serial === dcim.get(a.id)) continue;
    const other = bySerialInDcim.get(o.serial);
    if (other && other.kind === "device" && other.id !== a.id && observed.get(other.id)!.serial === dcim.get(a.id)) {
      swapped.add(a.id); swapped.add(other.id);
      const f = faultFor("tray_swap", a.id) ?? faultFor("tray_swap", other.device_key!);
      push(f, {
        category: "inventory", severity: "major", type: "tray_swap", title: `${a.name} and ${other.name} are in each other's slots`,
        subject: a.id, subject_name: `${a.name} (U${a.u}) and ${other.name} (U${other.u})`,
        expected: `U${a.u}: ${dcim.get(a.id)}; U${other.u}: ${dcim.get(other.id)}`, observed: `U${a.u}: ${o.serial}; U${other.u}: ${observed.get(other.id)!.serial}`,
        method: rack.spec.nvl ? "Redfish chassis serial and NVOS chassis-location (tray index)" : "Redfish chassis serial",
        fix: `Either move the two trays back to the slots the DCIM has, or update the DCIM to the slots they are in. Check the NVLink and network cabling after a move.`,
      });
    }
  }
  const inSwappedDevice = (id: string) => [...swapped].some((d) => id.startsWith(d + "/"));

  for (const a of assets) {
    const o = observed.get(a.id)!;
    if (swapped.has(a.id) || inSwappedDevice(a.id)) continue;
    if (labelPending.has(a.id)) {
      const f = faultFor("label_unscanned", a.id);
      push(f, {
        category: "label", severity: "minor", type: "label_unscanned", title: `${a.name} has not been scanned`, subject: a.id, subject_name: a.name,
        expected: `Label ${dcim.get(a.id)} scanned at install`, observed: "No scan on record", method: "Label scan",
        fix: `Scan the label on ${a.name} in rack ${rack.id}. It has no electronics, so a scan is the only way to verify it.`,
      });
      continue;
    }
    if (!o.reachable) {
      if (a.kind === "device") {
        const f = faultFor("bmc_unreachable", a.id);
        const parts = assets.filter((x) => x.parent === a.id).length;
        push(f, {
          category: "inventory", severity: "major", type: "bmc_unreachable", title: `No Redfish answer from ${a.name}`, subject: a.id, subject_name: a.name,
          expected: `Redfish inventory of the device and its ${parts} parts`, observed: "BMC did not answer; nothing could be verified", method: "Redfish",
          fix: `Check the BMC network cable and the BMC itself (ping, then a BMC reset from the host or an AUX power cycle). The ${parts} parts stay unverified until it answers.`,
        });
      }
      continue;
    }
    if (!o.present) {
      const f = faultFor("part_missing", a.id);
      const dev = byId.get(a.parent!)!;
      push(f, {
        category: "inventory", severity: a.category === "Transceiver" ? "major" : "minor", type: "part_missing", title: `${a.name} not found in ${dev.name}`,
        subject: a.id, subject_name: `${dev.name}, ${a.port ? `port ${a.port}` : a.name}`,
        expected: `${a.model} ${dcim.get(a.id)}`, observed: "Not reported", method: o.via,
        fix: a.category === "Transceiver" ? `Check whether the optic in ${a.port} is seated or missing; reseat or replace it, then confirm the link comes up.` : `Reseat or replace ${a.name} in ${dev.name}.`,
      });
      continue;
    }
    if (o.serial && o.serial !== dcim.get(a.id)) {
      const f = faultFor("part_replaced", a.id);
      // A whole replaced device: report the device once, not every part in it.
      if (a.kind === "component" && f && f.targets[0] !== a.id) continue;
      const dev = a.parent ? byId.get(a.parent) : undefined;
      const children = assets.filter((x) => x.id.startsWith(a.id + "/")).length;
      push(f, {
        category: "inventory", severity: "major", type: "part_replaced",
        title: a.kind === "device" ? `${a.name} has a different serial than the DCIM (replaced?)` : `${a.name} in ${dev?.name} has a different serial than the DCIM`,
        subject: a.id, subject_name: a.kind === "device" ? a.name : `${dev?.name}, ${a.port ? `port ${a.port}` : a.name}`,
        expected: dcim.get(a.id)!, observed: o.serial, method: o.via,
        fix: `If this was an RMA, update the DCIM to ${o.serial}${children ? ` (and its ${children} parts)` : ""} and close the RMA record; if not, find out what was swapped.`,
      });
    }
    if (a.kind === "device" && a.firmware && o.firmware && o.firmware !== a.firmware) {
      const f = faultFor("firmware_drift", a.id);
      push(f, {
        category: "inventory", severity: "minor", type: "firmware_drift", title: `${a.name} is on ${o.firmware}, not the cluster baseline`, subject: a.id, subject_name: a.name,
        expected: a.firmware, observed: o.firmware, method: a.capture === "nvos" ? "NVOS (nv show platform firmware)" : "Redfish FirmwareInventory",
        fix: `Update ${a.name} to ${a.firmware} in the next maintenance window, with the rest of its firmware bundle.`,
      });
    }
  }
  void firmwareSeen;

  // Links.
  for (const l of links) {
    const o = observedLinks.get(l.id)!;
    const want = dcimLinks.get(l.id)!;
    const dev = byId.get(l.a_device)!;
    if (observed.get(l.a_device)?.reachable === false && l.net !== "oob" && l.net !== "power") continue;
    if (l.net === "power") {
      if (!o.up) {
        const f = faultFor("psu_unplugged", l.id);
        push(f, {
          category: "power", severity: "major", type: "psu_unplugged", title: `${dev.name} ${l.a_port} has no input power`, subject: l.id, subject_name: `${dev.name} ${l.a_port}`,
          expected: `${want.b_node} ${want.b_port}, about ${l.kw} kW`, observed: `0 kW on ${want.b_node} ${want.b_port}; the server reports ${l.a_port} without input`, method: "PDU outlet metering and Redfish PowerSupplies",
          fix: `Check the power cord from ${dev.name} ${l.a_port} to ${want.b_node} ${want.b_port}: the server has lost its PSU redundancy.`,
        });
        continue;
      }
      if (o.far_node !== want.b_node || o.far_port !== want.b_port) {
        const f = faultFor("whip_wrong_circuit", l.id);
        push(f, {
          category: "power", severity: "major", type: "whip_wrong_circuit", title: `${dev.name} ${l.a_port} is on a different circuit than the DCIM`, subject: l.id, subject_name: `${dev.name} ${l.a_port}`,
          expected: `${want.b_node} ${want.b_port}`, observed: `${o.far_node} ${o.far_port} (matched by load: ${o.kw} kW)`, method: "Power shelf input readings matched to branch-circuit meters",
          fix: `Trace the whip from ${dev.name} ${l.a_port}. If both feeds of the rack now share a panel, the rack has lost feed redundancy: move it back to ${want.b_node} ${want.b_port}; otherwise update the DCIM.`,
        });
      }
      continue;
    }
    if (!o.up) {
      const f = faultFor("link_down", l.id) ?? (l.optic ? faultFor("part_missing", l.optic) : undefined);
      push(f, {
        category: "cabling", severity: l.net === "compute" ? "major" : "minor", type: "link_down", title: `${dev.name} ${l.a_port} link is down`, subject: l.id, subject_name: `${dev.name} ${l.a_port}`,
        expected: `Up to ${want.b_node} ${want.b_port}${l.gbps ? ` at ${l.gbps}G` : ""}`, observed: "No link and no neighbor", method: l.net === "compute" ? "ibnetdiscover" : "LLDP",
        fix: `Check the cable and optic between ${dev.name} ${l.a_port} and ${want.b_node} ${want.b_port}: reseat both ends, then replace the optic or cable if it stays down.`,
      });
      continue;
    }
    if (o.far_node !== want.b_node || o.far_port !== want.b_port) {
      const other = links.find((x) => x.id !== l.id && dcimLinks.get(x.id)!.b_node === o.far_node && dcimLinks.get(x.id)!.b_port === o.far_port);
      const crossed = other && observedLinks.get(other.id)!.far_node === want.b_node && observedLinks.get(other.id)!.far_port === want.b_port;
      if (crossed && other && other.id < l.id) continue; // reported once, from the first of the pair
      const type: FaultType = crossed ? (l.net === "oob" ? "oob_swap" : "cable_swap") : "wrong_switch";
      const f = faultFor(type, l.id);
      const otherDev = other ? byId.get(other.a_device)! : null;
      push(f, {
        category: "cabling", severity: l.net === "compute" ? "major" : "minor", type,
        title: crossed ? `${dev.name} ${l.a_port} and ${otherDev!.name} ${other!.a_port} are crossed` : `${dev.name} ${l.a_port} goes to the wrong switch`,
        subject: l.id, subject_name: crossed ? `${dev.name} ${l.a_port} / ${otherDev!.name} ${other!.a_port}` : `${dev.name} ${l.a_port}`,
        expected: crossed ? `${dev.name} → ${want.b_node} ${want.b_port}; ${otherDev!.name} → ${o.far_node} ${o.far_port}` : `${want.b_node} ${want.b_port}`,
        observed: crossed ? `${dev.name} → ${o.far_node} ${o.far_port}; ${otherDev!.name} → ${want.b_node} ${want.b_port}` : `${o.far_node} ${o.far_port}`,
        method: o.via === "FDB" ? "ToR FDB (MAC per port)" : o.via === "ibnetdiscover" ? "ibnetdiscover (topology compared with the plan)" : "LLDP",
        fix: crossed
          ? `Swap the two cables at the switch end so each goes to the port in the plan${l.net === "compute" ? "; a crossed pair breaks the rail-optimized layout" : ""}.`
          : `Move the cable from ${o.far_node} ${o.far_port} to ${want.b_node} ${want.b_port}.`,
      });
      continue;
    }
    if (l.gbps && o.gbps && o.gbps < l.gbps) {
      const f = faultFor("link_degraded", l.id);
      push(f, {
        category: "cabling", severity: "major", type: "link_degraded", title: `${dev.name} ${l.a_port} is running at ${o.gbps}G, not ${l.gbps}G`, subject: l.id, subject_name: `${dev.name} ${l.a_port}`,
        expected: `${l.gbps}G to ${want.b_node} ${want.b_port}`, observed: `${o.gbps}G`, method: "ibdiagnet link speed check",
        fix: `Check the optic and fiber (mlxlink BER and module DDM): clean or replace, then confirm full speed.`,
      });
    }
  }
  // Ports matched by MAC because their device sends no LLDP: one note per rack, not one per port.
  const fdb = links.filter((l) => l.net === "oob" && observedLinks.get(l.id)!.via === "FDB" && observedLinks.get(l.id)!.far_port === dcimLinks.get(l.id)!.b_port);
  if (fdb.length) {
    const devs = [...new Set(fdb.map((l) => l.a_device))];
    const f = faultFor("no_lldp", devs[0]);
    const names = devs.map((d) => byId.get(d)!.name);
    push(f, {
      category: "cabling", severity: "info", type: "no_lldp", title: `${fdb.length} management ports send no LLDP; matched by MAC instead`,
      subject: fdb[0].id, subject_name: names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", "),
      expected: `LLDP from ${names.join(", ")}`, observed: `${fdb.length} MACs found on the expected ToR ports in the FDB: ${fdb.map((l) => `${byId.get(l.a_device)!.name} ${l.a_port} on ${observedLinks.get(l.id)!.far_port}`).join("; ")}`,
      method: "ToR FDB (MAC per port), with MACs from Redfish",
      fix: "The cables are right. Turn on LLDP in these BMCs (an OEM setting) so later checks do not depend on the MAC table, or accept FDB matching for this model.",
    });
  }
  for (const n of extra) {
    const f = faults.find((x) => x.type === "unexpected_neighbor" && x.targets[0] === n.tor);
    const tor = byId.get(n.tor)!;
    push(f, {
      category: "cabling", severity: "major", type: "unexpected_neighbor", title: `Unknown device on ${tor.name} ${n.port}`, subject: `${tor.id}#${n.port}`, subject_name: `${tor.name} ${n.port}`,
      expected: "Nothing connected (spare port)", observed: `MAC ${n.mac}, LLDP system name "${n.name}"`, method: "LLDP and FDB",
      fix: `Find and remove whatever is plugged into ${tor.name} ${n.port}, or record it in the DCIM if it is meant to be there. Consider shutting spare ports.`,
    });
  }
  for (const nv of nvlink) {
    if (nv.up >= nv.expected) continue;
    const tray = byId.get(nv.tray)!;
    const f = faultFor("nvlink_down", nv.tray);
    const cart = f?.targets[1] ? byId.get(f.targets[1]) : undefined;
    push(f, {
      category: "cabling", severity: "critical", type: "nvlink_down", title: `${tray.name}: ${nv.expected - nv.up} of ${nv.expected} NVLink links down`, subject: nv.tray, subject_name: tray.name,
      expected: `${nv.expected} of ${nv.expected} links up`, observed: `${nv.up} of ${nv.expected} up${cart ? `; the links down all run through ${cart.name}` : ""}`, method: "NVOS (NVLink port state) and cable cartridge EEPROM",
      fix: `Take the NVLink domain out of service, check that ${cart ? cart.name : "the cable cartridges"} and the tray connectors are fully seated, then reseat and retrain. GPUs in this tray cannot reach the full domain until fixed.`,
    });
  }
  const order: Record<Severity, number> = { critical: 0, major: 1, minor: 2, info: 3 };
  return out.sort((a, b) => order[a.severity] - order[b.severity] || (b.u ?? 0) - (a.u ?? 0) || a.id.localeCompare(b.id));
}

function coverageOf(
  assets: Asset[], links: Link[], dcim: Map<string, string>, dcimLinks: RackState["dcimLinks"], observed: Map<string, ObservedAsset>,
  observedLinks: Map<string, ObservedLink>, nvlink: RackState["nvlink"],
): Coverage {
  const c: Coverage = {
    assets: assets.length, verified: 0, mismatched: 0, missing: 0, unverified: 0, label_pending: 0,
    links: 0, links_verified: 0, links_mismatched: 0, links_down: 0, links_via_fdb: 0,
    power_inputs: 0, power_verified: 0, power_mismatched: 0,
    nvlink_expected: nvlink.reduce((n, x) => n + x.expected, 0), nvlink_up: nvlink.reduce((n, x) => n + x.up, 0),
  };
  for (const a of assets) {
    const o = observed.get(a.id)!;
    if (o.via === "label scan" && !o.reachable) c.label_pending++;
    else if (!o.reachable) c.unverified++;
    else if (!o.present) c.missing++;
    else if (o.serial === dcim.get(a.id)) c.verified++;
    else c.mismatched++;
  }
  for (const l of links) {
    const o = observedLinks.get(l.id)!, w = dcimLinks.get(l.id)!;
    const ok = o.up && o.far_node === w.b_node && o.far_port === w.b_port && (!l.gbps || !o.gbps || o.gbps >= l.gbps);
    if (l.net === "power") {
      c.power_inputs++;
      if (ok) c.power_verified++; else c.power_mismatched++;
      continue;
    }
    c.links++;
    if (!o.up) c.links_down++;
    else if (ok) c.links_verified++;
    else c.links_mismatched++;
    if (o.via === "FDB") c.links_via_fdb++;
  }
  return c;
}

/** Assets a label scan can verify: those with no controller. */
export const isLabelOnly = (a: Asset) => a.capture === "label" || a.kind === "rack";
