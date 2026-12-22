// What each generation of rack holds, as NVIDIA and its partners publish it, laid out U by U.
// Counts that are published are used as given; the rest (part numbers, exact U positions, firmware strings, the
// count of NVLink cable cartridges and SOCAMM modules on Vera Rubin) are illustrative, and the UI says so.
//
// Sources, per generation (NVIDIA DGX user guides, docs.nvidia.com/dgx; see README):
// - DGX H100/H200 (dgxh100-user-guide): 8U, 8 GPUs, 2 Xeon 8480C, 32 DIMMs (2 TB), 4 NVSwitch, compute ports
//   OSFP1P1..OSFP4P2 (4 twin-port OSFP cages for 8 single-port ConnectX-7, 400G InfiniBand), 2 dual-port ConnectX-7
//   400GbE cards (slots 1 and 2) and dual-port 100GbE in slot 3, 8 x 3.84 TB U.2 (RAID 0), 2 x 1.92 TB M.2 (RAID 1),
//   1 GbE BMC, 6 x 3.3 kW PSUs (4+2), 10.2 kW max.
// - DGX GB200 NVL72 (dgxgb200-user-guide): 18 compute trays (2 Grace, 4 Blackwell; 4 single-port 400G ConnectX-7 OSFP
//   on computenet, 2 dual-port BlueField-3 with the left port on storagenet and the right on dgxnet, BMC RJ45 and
//   2 BlueField-3 BMC RJ45 on ipminet, 4 x 3.84 TB E1.S in RAID 0, 1 x 1.92 TB M.2 boot), 9 NVLink switch trays
//   (2 NVSwitch, 72 NVLink ports each; BMC and 2 management RJ45 on ipminet), 2 ToR management switches, 8 power
//   shelves of 6 x 5.5 kW (33 kW each, N+N), about 120 kW per rack. Interface names are the guide's.
// - DGX GB300 NVL72: as GB200, with 4 single-port 800G ConnectX-8 OSFP and 1 BlueField-3 (right bay) per tray.
// - DGX Vera Rubin NVL72 (dgxvr-user-guide): 18 trays (2 Vera, 4 Rubin; 2 ConnectX-9 I/O cards whose 8 interfaces
//   C1_1..C7_2 are on computenet, 1 BlueField-4 with the left port on dgxnet, the right on storagenet and an RJ45 on
//   ipminet, BMC RJ45, 4 E1.S cache + 1 E1.S boot), 9 NVLink 6 switch trays (4 NVSwitch, 72 ports each), 2 ToR
//   switches, 4 power shelves (3U, 110 kW, 6 x 18.3 kW PSUs, two 100 A whips at 415-480 V AC, 54 V DC bus bar).
// - Vera Rubin, from NVIDIA's Vera Rubin NVL72 AI factory reference architecture: 4 ConnectX-9 modules of 2
//   SuperNICs, one OSFP cage (1.6 Tb/s) per module, 8 x 800GbE per tray on two planes; 16 x 96 GB SOCAMM per tray;
//   B4240V BlueField-4 (2 x 400G QSFP112); SN2201 ToRs powered from the bus bar; up to 227 kW per rack.
//   From Lenovo's product guide (LP2527): NVIDIA part numbers 900-9X9BE-00PB-SF0 (CX9 bay, 2 per tray) and
//   900-9D4A4-00CB-SA0 (BlueField-4), MSN2201-CSMRC, 7.68 TB E1.S data and 1.92 TB E1.S boot drives, 4 cable
//   cartridges, a 5000 A bus bar. Stack order from Supermicro's datasheet.
// Not published, so illustrative: exact U slots, optic part numbers, firmware strings, which plane each ConnectX-9
// interface is on, and the ToR port mapping.

export type Gen = "H100" | "H200" | "GB200" | "GB300" | "VR";
export type Builder = "DGX" | "OEM-A" | "OEM-B";
export type DeviceKind =
  | "server" | "compute_tray" | "switch_tray" | "power_shelf" | "tor_switch" | "pdu" | "cartridge" | "manifold" | "busbar" | "leak_sensor";
/** How a device's identity and parts are read: over Redfish, NVOS, the switch's own OS, the PDU, or only from its label. */
export type Capture = "redfish" | "nvos" | "switch_os" | "pdu" | "label";
export type PoClass = "compute" | "network" | "facility";
/** The network a port is cabled to. "power" is an AC input. */
export type Net = "compute" | "storage" | "inband" | "oob" | "nvmgmt" | "uplink" | "power";

export interface PartSpec { category: string; count: number; part: string }

export interface PortSpec {
  id: string; // unique within the device, e.g. "OSFP2P1", "Left BF3 P1", "C3_1", "BMC", "PSU2"
  /** Linux interface name on the host, where the DGX guide gives one. */
  ifname?: string;
  /** Compute fabric plane and rail, where the fabric has more than one plane (Vera Rubin: 2 planes x 4 rails). */
  plane?: "A" | "B";
  rail?: number;
  net: Net;
  connector: "OSFP" | "QSFP112" | "RJ45" | "C20" | "IEC 60309";
  /** Part number of the optic in this port, if it takes one. One optic per port. */
  optic?: string;
  /** Link speed in Gb/s, for links that report one. */
  gbps?: number;
}

export interface DeviceSpec {
  key: string; // unique within the rack, e.g. "CT07", "ST03", "PS2", "SRV1"
  u: number | null; // lowest U, or null for 0U and rear parts (PDUs, cartridges, manifold, bus bar)
  h: number;
  name: string;
  kind: DeviceKind;
  model: string;
  capture: Capture;
  po_class: PoClass;
  parts: PartSpec[];
  ports: PortSpec[];
}

export interface GenSpec {
  gen: Gen;
  label: string;
  rackU: number;
  nvl: boolean; // an NVL72 rack (one NVLink domain)
  gpus: number;
  kw: number; // nominal IT load of a rack, for the power chain
  cooling: string;
  /** Firmware the cluster is meant to run, per device kind: the baseline that drift is measured from. */
  firmware: Partial<Record<DeviceKind, string>>;
  /** The validated software and firmware recipe the cluster should run: DGX OS 8.1.1 / BaseOS 10.1 release notes. */
  software: SoftwareBaseline;
  devices: DeviceSpec[];
}

export interface SoftwareBaseline {
  dgx_os: string; base_os: string; ubuntu: string; kernel: string; gpu_driver: string; cuda: string; doca_ofed: string;
  nccl: string; dcgm: string; nvsm: string; firmware_release: string;
}

// DGX OS 8.1.1 / BaseOS 10.1 (NVIDIA release notes, Dec 3, 2026). The notes list two ARM64 kernels (HWE and LTS)
// without saying which each ARM64 system uses; the HWE 64k kernel is used for Vera Rubin here, as its known issues
// call for that package, and the LTS kernel for GB200 and GB300.
const SW = (arch: "x86" | "gb" | "vr", firmware_release: string): SoftwareBaseline => ({
  dgx_os: "8.1.1", base_os: "10.1", ubuntu: "26.04",
  kernel: arch === "vr" ? "7.0.0-2024-nvidia-bos (ARM64 HWE)" : arch === "gb" ? "7.0.0-1025-nvidia (ARM64)" : "7.0.0-1025-nvidia (x86_64)",
  gpu_driver: "620.70.10", cuda: "13.5.0", doca_ofed: arch === "vr" ? "3.3.3-036000" : "3.6.0-070000",
  nccl: "2.32.6", dcgm: "4.8.0", nvsm: "26.09.02", firmware_release,
});

const range = (n: number, from = 1) => Array.from({ length: n }, (_, i) => i + from);
const pad = (n: number) => String(n).padStart(2, "0");

// ---------- shared pieces ----------

/** NVIDIA SN2201 1GbE managed switch (MSN2201-CSMRC). In a Vera Rubin rack it runs from the DC bus bar, so it has
 *  no AC cords; elsewhere it has two AC power supplies. */
function torSwitch(key: string, u: number, n: number, dc = false): DeviceSpec {
  return {
    key, u, h: 1, name: `ToR management switch ${n}`, kind: "tor_switch", model: "MSN2201-CSMRC", capture: "switch_os", po_class: "network",
    parts: dc ? [{ category: "Fan", count: 4, part: "FAN-1U" }] : [{ category: "PSU", count: 2, part: "PSU-0.4K" }, { category: "Fan", count: 4, part: "FAN-1U" }],
    ports: [
      { id: "UPLINK 1", net: "uplink", connector: "QSFP112", optic: "QSFP28-100G-SR4", gbps: 100 },
      { id: "UPLINK 2", net: "uplink", connector: "QSFP112", optic: "QSFP28-100G-SR4", gbps: 100 },
      ...(dc ? [] : [{ id: "PSU1", net: "power" as Net, connector: "C20" as const }, { id: "PSU2", net: "power" as Net, connector: "C20" as const }]),
    ],
  };
}

const label = (key: string, name: string, kind: DeviceKind, model: string, u: number | null = null, h = 0): DeviceSpec => ({
  key, u, h, name, kind, model, capture: "label", po_class: "facility", parts: [], ports: [],
});

// ---------- HGX H100 / H200: four 8U servers, PSUs cabled to two rack PDUs ----------

function hgxServer(n: number, u: number, gpuPart: string): DeviceSpec {
  return {
    key: `SRV${n}`, u, h: 8, name: `8-GPU server ${n}`, kind: "server", model: "DGX-8GPU-8U", capture: "redfish", po_class: "compute",
    parts: [
      { category: "GPU", count: 8, part: gpuPart },
      { category: "CPU", count: 2, part: "XEON-8480C" },
      { category: "DIMM", count: 32, part: "DDR5-64G" },
      { category: "NIC", count: 8, part: "CX7-1P-400G" },
      { category: "NIC", count: 2, part: "CX7-2P-400GbE" },
      { category: "NIC", count: 1, part: "CX7-2P-100GbE" },
      { category: "NVSwitch", count: 4, part: "NVSWITCH-4" },
      { category: "NVMe", count: 8, part: "U2-3.84T" },
      { category: "Boot drive", count: 2, part: "M2-1.92T" },
      { category: "PSU", count: 6, part: "PSU-3.3K" },
    ],
    ports: [
      // 4 twin-port OSFP cages (OSFP1..OSFP4) carry the 8 single-port ConnectX-7 links; one twin-port optic per cage.
      ...range(8).map((i) => ({ id: `OSFP${Math.ceil(i / 2)}P${((i - 1) % 2) + 1}`, net: "compute" as Net, connector: "OSFP" as const, gbps: 400, optic: i % 2 === 1 ? "OSFP-2x400G-SR8" : undefined })),
      // Storage on port 1 of the two 400GbE cards; in-band management on the dual-port 100GbE card in slot 3.
      // Port 2 of slots 1 and 2 is left uncabled in this model.
      { id: "Slot1 P1", net: "storage", connector: "QSFP112", optic: "QSFP112-400G-SR4", gbps: 400 },
      { id: "Slot2 P1", net: "storage", connector: "QSFP112", optic: "QSFP112-400G-SR4", gbps: 400 },
      { id: "Slot3 P1", net: "inband", connector: "QSFP112", optic: "QSFP28-100G-SR4", gbps: 100 },
      { id: "Slot3 P2", net: "inband", connector: "QSFP112", optic: "QSFP28-100G-SR4", gbps: 100 },
      { id: "BMC", net: "oob", connector: "RJ45" },
      ...range(6).map((i) => ({ id: `PSU${i}`, net: "power" as Net, connector: "C20" as const })),
    ],
  };
}

function hgx(gen: "H100" | "H200"): GenSpec {
  const gpuPart = gen === "H100" ? "H100-SXM5-80G" : "H200-SXM5-141G";
  return {
    gen, label: gen === "H100" ? "HGX H100" : "HGX H200", rackU: 42, nvl: false, gpus: 32, kw: 41, cooling: "Air",
    firmware: { server: gen === "H100" ? "BMC 24.09.17" : "BMC 25.01.08", tor_switch: "Cumulus 5.9.2", pdu: "PDU 3.4.1" },
    software: SW("x86", "26.11.2"),
    devices: [
      hgxServer(1, 3, gpuPart), hgxServer(2, 11, gpuPart), hgxServer(3, 19, gpuPart), hgxServer(4, 27, gpuPart),
      torSwitch("TOR1", 41, 1),
      {
        key: "PDUA", u: null, h: 0, name: "Rack PDU A", kind: "pdu", model: "PDU-3PH-24C19", capture: "pdu", po_class: "facility", parts: [],
        ports: [{ id: "INPUT", net: "power", connector: "IEC 60309" }, { id: "MGMT", net: "oob", connector: "RJ45" }],
      },
      {
        key: "PDUB", u: null, h: 0, name: "Rack PDU B", kind: "pdu", model: "PDU-3PH-24C19", capture: "pdu", po_class: "facility", parts: [],
        ports: [{ id: "INPUT", net: "power", connector: "IEC 60309" }, { id: "MGMT", net: "oob", connector: "RJ45" }],
      },
    ],
  };
}

// ---------- NVL72 racks ----------

interface TrayDef { parts: PartSpec[]; ports: PortSpec[]; model: string }

const GB200_TRAY: TrayDef = {
  model: "GB200-CT-1U",
  parts: [
    { category: "CPU", count: 2, part: "GRACE-72C" },
    { category: "GPU", count: 4, part: "B200-186G" },
    { category: "NIC", count: 4, part: "CX7-1P-OSFP" },
    { category: "DPU", count: 2, part: "BF3-2P-QSFP112" },
    { category: "NVMe", count: 4, part: "E1S-3.84T" },
    { category: "Boot drive", count: 1, part: "M2-1.92T" },
  ],
  ports: [
    // Single-port ConnectX-7 OSFP in the left and right bays, with the guide's interface names.
    { id: "Left OSFP P3", ifname: "ibp3s0", net: "compute", connector: "OSFP", optic: "OSFP-400G-SR4", gbps: 400 },
    { id: "Left OSFP P4", ifname: "ibp2p3s0", net: "compute", connector: "OSFP", optic: "OSFP-400G-SR4", gbps: 400 },
    { id: "Right OSFP P3", ifname: "ibp16p3s0", net: "compute", connector: "OSFP", optic: "OSFP-400G-SR4", gbps: 400 },
    { id: "Right OSFP P4", ifname: "ibp11p3s0", net: "compute", connector: "OSFP", optic: "OSFP-400G-SR4", gbps: 400 },
    // BlueField-3: left port on storagenet, right port on dgxnet (in-band).
    { id: "Left BF3 P1", ifname: "enP6p3s0f0np0", net: "storage", connector: "QSFP112", optic: "QSFP112-400G-SR4", gbps: 400 },
    { id: "Left BF3 P2", ifname: "enP6p3s0f1np1", net: "inband", connector: "QSFP112", optic: "QSFP112-400G-SR4", gbps: 400 },
    { id: "Right BF3 P1", ifname: "enP22p3s0f0np0", net: "storage", connector: "QSFP112", optic: "QSFP112-400G-SR4", gbps: 400 },
    { id: "Right BF3 P2", ifname: "enP22p3s0f1np1", net: "inband", connector: "QSFP112", optic: "QSFP112-400G-SR4", gbps: 400 },
    { id: "BMC", net: "oob", connector: "RJ45" },
    { id: "Left BF3 BMC", net: "oob", connector: "RJ45" },
    { id: "Right BF3 BMC", net: "oob", connector: "RJ45" },
  ],
};

const GB300_TRAY: TrayDef = {
  model: "GB300-CT-1U",
  parts: [
    { category: "CPU", count: 2, part: "GRACE-72C" },
    { category: "GPU", count: 4, part: "B300-288G" },
    { category: "NIC", count: 4, part: "CX8-800G" },
    { category: "DPU", count: 1, part: "BF3-B3240" },
    { category: "NVMe", count: 4, part: "E1S-3.84T" },
    { category: "Boot drive", count: 1, part: "M2-1.92T" },
  ],
  ports: [
    ...range(4).map((i) => ({ id: `CX8-${i}`, net: "compute" as Net, connector: "OSFP" as const, optic: "OSFP-800G-2xDR4", gbps: 800 })),
    // One BlueField-3, in the right bay: left port on storagenet, right port on dgxnet.
    { id: "BF3 P1", ifname: "enP22p3s0f0np0", net: "storage", connector: "QSFP112", optic: "QSFP112-400G-SR4", gbps: 400 },
    { id: "BF3 P2", ifname: "enP22p3s0f1np1", net: "inband", connector: "QSFP112", optic: "QSFP112-400G-SR4", gbps: 400 },
    { id: "BMC", net: "oob", connector: "RJ45" },
    { id: "BF3 BMC", net: "oob", connector: "RJ45" },
  ],
};

const VR_CX9: [string, string][] = [
  ["C1_1", "enP1p3s0f0np0"], ["C1_2", "enP3p1s0f0np0"], ["C3_1", "enP4p3s0f0np0"], ["C3_2", "enP6p1s0f0np0"],
  ["C5_1", "enP12p3s0f0np0"], ["C5_2", "enP14p1s0f0np0"], ["C7_1", "enP9p3s0f0np0"], ["C7_2", "enP11p1s0f0np0"],
];

const VR_TRAY: TrayDef = {
  model: "VR200-CT-1U",
  parts: [
    { category: "CPU", count: 2, part: "VERA-88C" },
    { category: "GPU", count: 4, part: "RUBIN-288G" },
    { category: "SOCAMM", count: 16, part: "SOCAMM-LPDDR5X-96G" },
    { category: "NIC", count: 2, part: "900-9X9BE-00PB-SF0" },
    { category: "DPU", count: 1, part: "900-9D4A4-00CB-SA0" },
    { category: "NVMe", count: 4, part: "E1S-7.68T" },
    { category: "Boot drive", count: 1, part: "E1S-1.92T" },
  ],
  ports: [
    // 4 ConnectX-9 modules of 2 SuperNICs each, one OSFP cage per module (1.6 Tb/s), so one twin-port 2x800G optic
    // per cage. Interface Cn_1 goes to plane A and Cn_2 to plane B, on rail n of that plane: 8 x 800GbE per tray.
    ...VR_CX9.map(([id, ifname], i) => ({
      id, ifname, net: "compute" as Net, connector: "OSFP" as const, gbps: 800,
      plane: (id.endsWith("_1") ? "A" : "B") as "A" | "B", rail: Math.floor(i / 2) + 1,
      optic: id.endsWith("_1") ? "OSFP-2x800G-DR8" : undefined,
    })),
    // BlueField-4: left port on dgxnet (in-band), right port on storagenet.
    { id: "BF4 P1", ifname: "enP13p65s0f0np0", net: "inband", connector: "QSFP112", optic: "QSFP112-400G-SR4", gbps: 400 },
    { id: "BF4 P2", ifname: "enP5p65s0f0np0", net: "storage", connector: "QSFP112", optic: "QSFP112-400G-SR4", gbps: 400 },
    { id: "BMC", net: "oob", connector: "RJ45" },
    { id: "BF4 BMC", net: "oob", connector: "RJ45" },
  ],
};

function switchTray(n: number, u: number, asics: number, model: string): DeviceSpec {
  return {
    key: `ST${pad(n)}`, u, h: 1, name: `NVLink switch tray ${n}`, kind: "switch_tray", model, capture: "nvos", po_class: "network",
    parts: [{ category: "NVSwitch", count: asics, part: asics === 4 ? "NVSWITCH-6" : "NVSWITCH-5" }],
    ports: [
      { id: "BMC", net: "oob", connector: "RJ45" },
      { id: "MGMT1", net: "nvmgmt", connector: "RJ45" },
      { id: "MGMT2", net: "nvmgmt", connector: "RJ45" },
    ],
  };
}

function shelf(n: number, u: number, h: number, psus: number, psuPart: string, inputs: number): DeviceSpec {
  return {
    key: `PS${n}`, u, h, name: `Power shelf ${n}`, kind: "power_shelf", model: psuPart.endsWith("18.3K") ? "PWR-SHELF-110K" : "PWR-SHELF-33K",
    capture: "redfish", po_class: "facility",
    parts: [{ category: "PSU", count: psus, part: psuPart }],
    ports: [
      ...range(inputs).map((i) => ({ id: inputs === 1 ? "AC IN" : `AC IN ${i}`, net: "power" as Net, connector: "IEC 60309" as const })),
      { id: "MGMT", net: "oob", connector: "RJ45" },
    ],
  };
}

function tray(n: number, u: number, def: TrayDef): DeviceSpec {
  return {
    key: `CT${pad(n)}`, u, h: 1, name: `Compute tray ${n}`, kind: "compute_tray", model: def.model, capture: "redfish", po_class: "compute",
    parts: def.parts, ports: def.ports,
  };
}

/** GB200 and GB300 racks: 48U, 2 ToR, 4 shelves, 10 trays, 9 switch trays, 8 trays, 4 shelves (top to bottom). */
function gbRack(gen: "GB200" | "GB300"): GenSpec {
  const def = gen === "GB200" ? GB200_TRAY : GB300_TRAY;
  const devices: DeviceSpec[] = [torSwitch("TOR1", 48, 1), torSwitch("TOR2", 47, 2)];
  for (let i = 1; i <= 4; i++) devices.push(shelf(i, 47 - i, 1, 6, "PSU-5.5K", 1)); // U46..U43
  for (let i = 1; i <= 10; i++) devices.push(tray(i, 43 - i, def)); // U42..U33
  for (let i = 1; i <= 9; i++) devices.push(switchTray(i, 33 - i, 2, gen === "GB200" ? "NVL5-ST-1U" : "NVL5-ST-1U-B")); // U32..U24
  for (let i = 11; i <= 18; i++) devices.push(tray(i, 34 - i, def)); // U23..U16
  for (let i = 5; i <= 8; i++) devices.push(shelf(i, 20 - i, 1, 6, "PSU-5.5K", 1)); // U15..U12
  devices.push(...rearParts(4));
  return {
    gen, label: gen === "GB200" ? "GB200 NVL72" : "GB300 NVL72", rackU: 48, nvl: true, gpus: 72, kw: gen === "GB200" ? 120 : 135,
    cooling: "Liquid (compute and switch trays), air (shelves, ToR)",
    firmware: {
      compute_tray: gen === "GB200" ? "BMC 25.06.2" : "BMC 26.04.1",
      switch_tray: gen === "GB200" ? "NVOS 25.02.4282" : "NVOS 25.06.1104",
      power_shelf: "PSHELF 2.3.0", tor_switch: "Cumulus 5.11.1",
    },
    software: SW("gb", "2.1"),
    devices,
  };
}

/** Vera Rubin NVL72, top to bottom as in Supermicro's datasheet: 2 ToR, 2 shelves (3U), 10 trays, 9 switch trays,
 *  8 trays, 2 shelves (3U). 41U active; the lowest 7U are left for cable management and manifold clearance. */
function vrRack(): GenSpec {
  const devices: DeviceSpec[] = [torSwitch("TOR1", 48, 1, true), torSwitch("TOR2", 47, 2, true)];
  devices.push(shelf(1, 44, 3, 6, "PSU-18.3K", 2), shelf(2, 41, 3, 6, "PSU-18.3K", 2)); // U44-46, U41-43
  for (let i = 1; i <= 10; i++) devices.push(tray(i, 41 - i, VR_TRAY)); // U40..U31
  for (let i = 1; i <= 9; i++) devices.push(switchTray(i, 31 - i, 4, "NVL6-ST-1U")); // U30..U22
  for (let i = 11; i <= 18; i++) devices.push(tray(i, 32 - i, VR_TRAY)); // U21..U14
  devices.push(shelf(3, 11, 3, 6, "PSU-18.3K", 2), shelf(4, 8, 3, 6, "PSU-18.3K", 2)); // U11-13, U8-10
  devices.push(...rearParts(4, "BUSBAR-5000A"));
  return {
    // 227 kW: the rack's thermal design power in NVIDIA's Vera Rubin NVL72 reference architecture.
    gen: "VR", label: "Vera Rubin NVL72", rackU: 48, nvl: true, gpus: 72, kw: 227,
    cooling: "Liquid (compute and switch trays), air (shelves, ToR)",
    firmware: { compute_tray: "BMC 26.09.3", switch_tray: "NVOS 26.08.0210", power_shelf: "PSHELF 3.1.2", tor_switch: "Cumulus 5.14.0" },
    software: SW("vr", "1.0"),
    devices,
  };
}

/** Parts at the back of an NVL72 rack that have no management controller, except the cartridges' EEPROM and leak sensors. */
function rearParts(cartridges: number, busbar = "BUSBAR-1400A"): DeviceSpec[] {
  return [
    ...range(cartridges).map((i) => ({ ...label(`CC${i}`, `NVLink cable cartridge ${i}`, "cartridge", "NVL-CARTRIDGE"), capture: "nvos" as Capture, po_class: "network" as PoClass })),
    label("MAN", "Liquid manifold", "manifold", "RACK-MANIFOLD"),
    label("BUS", "DC bus bar", "busbar", busbar),
    { ...label("LK1", "Leak sensor (drip pan)", "leak_sensor", "LEAK-ROPE"), capture: "redfish" as Capture },
  ];
}

export const GENS: Record<Gen, GenSpec> = { H100: hgx("H100"), H200: hgx("H200"), GB200: gbRack("GB200"), GB300: gbRack("GB300"), VR: vrRack() };

/** Which generations' counts or parts NVIDIA does not publish, so the UI can say what is illustrative. */
export const ILLUSTRATIVE: Record<Gen, string> = {
  H100: "Counts, port names and PSUs follow the DGX H100/H200 user guide. U positions, the ToR and PDUs, part numbers, optics and firmware strings are illustrative.",
  H200: "Counts, port names and PSUs follow the DGX H100/H200 user guide. U positions, the ToR and PDUs, part numbers, optics and firmware strings are illustrative.",
  GB200: "Tray contents, port roles, interface names and the eight power shelves follow the DGX GB200 user guide. U positions, ToR model, part numbers, optics, firmware strings and the cable cartridge count are illustrative.",
  GB300: "Tray contents and port roles follow the DGX GB200/GB300 user guide. U positions, ToR model, part numbers, optics, firmware strings and the cable cartridge count are illustrative.",
  VR: "Tray contents, ConnectX-9 and BlueField-4 ports, interface names, 16 x 96 GB SOCAMM per tray, the stack order, four 3U shelves, 4 cable cartridges, the 5000 A bus bar, the SN2201 ToRs, 227 kW and the software baseline follow NVIDIA, Lenovo and Supermicro documentation. Exact U slots, optic part numbers, the fabric plane each interface is on, ToR port mapping and BMC firmware strings are illustrative.",
};
