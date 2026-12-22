// The real world, as it differs from the DCIM: faults seeded into the mock fleet so a collection has something to
// find. Each is the kind that turns up in GPU data centers: a part swapped under RMA with no DCIM update, trays
// returned to the wrong slots, crossed or misrouted cables, a degraded link, a BMC that sends no LLDP, a whip on
// another circuit, a PSU cord left out, an unseated cable cartridge, and parts never scanned in.
// The list is fixed so the demo and its tour are the same for everyone; a reset brings every fault back.

export type FaultType =
  | "part_replaced" | "tray_swap" | "part_missing" | "firmware_drift" | "bmc_unreachable"
  | "cable_swap" | "wrong_switch" | "link_degraded" | "link_down" | "no_lldp" | "oob_swap"
  | "whip_wrong_circuit" | "psu_unplugged" | "label_unscanned" | "unexpected_neighbor" | "nvlink_down";

export interface Fault {
  id: string;
  rack: string;
  type: FaultType;
  /** Asset ids, link ids or device keys the fault is about, as its type expects. */
  targets: string[];
  /** Type-specific values: the new circuit, the observed firmware, the links down. */
  data?: Record<string, string | number>;
}

const F = (rack: string, type: FaultType, targets: string[], data?: Fault["data"]): Fault => ({
  id: `${rack}:${type}:${targets.join("+")}`, rack, type, targets, data,
});
const L = (rack: string, dev: string, port: string) => `${rack}|${dev}|${port}`;
const A = (rack: string, dev: string, part?: string) => (part ? `${rack}/${dev}/${part}` : `${rack}/${dev}`);

export const FAULTS: Fault[] = [
  // Narvik, Vera Rubin (newest DGX racks, still settling in)
  F("NAR01-C3-R01", "tray_swap", ["CT04", "CT05"]),
  F("NAR01-C3-R01", "cable_swap", [L("NAR01-C3-R01", "CT02", "CX9-1 P1"), L("NAR01-C3-R01", "CT03", "CX9-1 P1")]),
  F("NAR01-C3-R01", "whip_wrong_circuit", [L("NAR01-C3-R01", "PS2", "AC IN 2")], { circuit: "NAR01 RPP-3A", breaker: "CB-31" }),
  F("NAR01-C3-R02", "part_missing", [A("NAR01-C3-R02", "CT11", "OPT-BF4_P2")]),
  F("NAR01-C3-R02", "link_down", [L("NAR01-C3-R02", "CT11", "BF4 P2")]),
  F("NAR01-C3-R02", "firmware_drift", [A("NAR01-C3-R02", "CT07")], { observed: "BMC 26.07.1" }),
  F("NAR01-C3-R03", "nvlink_down", [A("NAR01-C3-R03", "CT09"), A("NAR01-C3-R03", "CC3")], { down: 36 }),
  F("NAR01-C3-R03", "label_unscanned", [A("NAR01-C3-R03", "MAN")]),
  // Narvik, H100 and GB200
  F("NAR01-C1-R03", "part_replaced", [A("NAR01-C1-R03", "SRV2", "GPU-5")]),
  F("NAR01-C1-R03", "psu_unplugged", [L("NAR01-C1-R03", "SRV1", "PSU4")]),
  F("NAR01-C1-R06", "part_missing", [A("NAR01-C1-R06", "SRV3", "NVMe-7")]),
  F("NAR01-C2-R02", "wrong_switch", [L("NAR01-C2-R02", "CT06", "BF3-1 P1")], { node: "NAR01-C2-STOR-B", port: "p24" }),
  F("NAR01-C2-R02", "link_degraded", [L("NAR01-C2-R02", "CT14", "CX7-2")], { gbps: 200 }),
  F("NAR01-C2-R04", "part_replaced", [A("NAR01-C2-R04", "PS3", "PSU-4")]),
  // Ward County
  F("WARD01-C1-R02", "oob_swap", [L("WARD01-C1-R02", "SRV2", "BMC"), L("WARD01-C1-R02", "SRV3", "BMC")]),
  F("WARD01-C1-R05", "bmc_unreachable", [A("WARD01-C1-R05", "SRV4")]),
  F("WARD01-C2-R03", "part_replaced", [A("WARD01-C2-R03", "CT08")]),
  F("WARD01-C2-R03", "firmware_drift", [A("WARD01-C2-R03", "CT08")], { observed: "BMC 25.11.4" }),
  F("WARD01-C2-R01", "part_replaced", [A("WARD01-C2-R01", "CT12", "OPT-CX8_3")]),
  F("WARD01-C3-R01", "no_lldp", [A("WARD01-C3-R01", "CT01"), A("WARD01-C3-R01", "CT02"), A("WARD01-C3-R01", "CT03")]),
  F("WARD01-C3-R02", "label_unscanned", [A("WARD01-C3-R02", "MAN"), A("WARD01-C3-R02", "BUS")]),
  F("WARD01-C3-R02", "cable_swap", [L("WARD01-C3-R02", "CT15", "CX9-2 P1"), L("WARD01-C3-R02", "CT16", "CX9-2 P1")]),
  F("WARD01-C3-R03", "tray_swap", ["CT01", "CT18"]),
  // Madison
  F("MAD01-C1-R01", "whip_wrong_circuit", [L("MAD01-C1-R01", "PS6", "AC IN")], { circuit: "MAD01 RPP-1A", breaker: "CB-12" }),
  F("MAD01-C1-R02", "part_replaced", [A("MAD01-C1-R02", "PS1", "PSU-2")]),
  F("MAD01-C2-R02", "unexpected_neighbor", [A("MAD01-C2-R02", "TOR2")], { port: "swp44", mac: "3c:ec:ef:41:9a:07", name: "unknown-laptop" }),
  F("MAD01-C2-R02", "link_down", [L("MAD01-C2-R02", "CT03", "CX8-4")]),
  F("MAD01-C3-R01", "label_unscanned", [A("MAD01-C3-R01", "CC1"), A("MAD01-C3-R01", "CC2"), A("MAD01-C3-R01", "CC3"), A("MAD01-C3-R01", "CC4")]),
  F("MAD01-C3-R01", "tray_swap", ["CT12", "CT13"]),
  F("MAD01-C3-R01", "link_degraded", [L("MAD01-C3-R01", "CT02", "CX9-2 P2")], { gbps: 800 }),
  F("MAD01-C3-R02", "firmware_drift", [A("MAD01-C3-R02", "ST05")], { observed: "NVOS 26.05.0118" }),
];

export const faultsForRack = (rack: string) => FAULTS.filter((f) => f.rack === rack);
export const faultById = (id: string) => FAULTS.find((f) => f.id === id);

/** How a finding from each fault can be closed. The first is the usual one. */
export const RESOLUTIONS: Record<FaultType, ("update_dcim" | "field_fix" | "scan" | "acknowledge")[]> = {
  part_replaced: ["update_dcim"],
  tray_swap: ["field_fix", "update_dcim"],
  part_missing: ["field_fix"],
  firmware_drift: ["field_fix"],
  bmc_unreachable: ["field_fix"],
  cable_swap: ["field_fix"],
  wrong_switch: ["field_fix"],
  link_degraded: ["field_fix"],
  link_down: ["field_fix"],
  no_lldp: ["acknowledge", "field_fix"],
  oob_swap: ["field_fix", "update_dcim"],
  whip_wrong_circuit: ["update_dcim", "field_fix"],
  psu_unplugged: ["field_fix"],
  label_unscanned: ["scan"],
  unexpected_neighbor: ["field_fix"],
  nvlink_down: ["field_fix"],
};
