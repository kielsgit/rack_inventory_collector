// What each collector would print or return for a rack, shaped like the real tools' output (Redfish JSON, NVOS
// tables, LLDP and FDB tables, ibnetdiscover lines, ethtool -m, meter readings), built from a collection. It is for
// showing the evidence behind a finding; the reconciliation reads the structured data, not this text.
import { assetsForRack, type Asset } from "./assets";
import type { RackState } from "./collect";
import { rackByKey } from "./fleet";
import { linksForRack } from "./topology";

export const METHODS = ["redfish", "nvos", "lldp", "fabric", "host", "power", "labels"] as const;
export type Method = (typeof METHODS)[number];

const col = (rows: string[][]) => {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
  return rows.map((r) => r.map((c, i) => (c ?? "").padEnd(w[i])).join("  ").trimEnd()).join("\n");
};

export function rawOutput(state: RackState, method: Method, deviceKey?: string): string {
  const rack = rackByKey(state.rack_key)!;
  const assets = assetsForRack(rack);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const pick = (a: Asset) => !deviceKey || a.device_key === deviceKey;
  const devices = assets.filter((a) => a.kind === "device" && pick(a));
  const obs = (id: string) => state.observed.get(id)!;
  const at = new Date(state.collected_at).toISOString().replace(".000", "");
  const head = `# ${rack.key} · ${method} · collected ${at}\n`;
  const portOf = (dev: Asset, portId: string) => rack.spec.devices.find((x) => x.key === dev.device_key)?.ports.find((p) => p.id === portId);
  /** The host interface name the DGX guide gives for the port, else one made from the port name. */
  const ifOf = (dev: Asset, portId: string) => portOf(dev, portId)?.ifname ?? portId.replace(/\s/g, "").toLowerCase();

  if (method === "redfish") {
    const docs = devices.filter((d) => d.capture === "redfish").slice(0, deviceKey ? 1 : 3).map((d) => {
      const o = obs(d.id);
      const host = `https://${d.device_key!.toLowerCase()}-bmc.${rack.key.toLowerCase()}`;
      if (!o.reachable) return `GET ${host}/redfish/v1/Chassis/Chassis_0\n  -> connect timeout after 10 s (no response)`;
      const parts = assets.filter((x) => x.parent === d.id && x.category !== "Transceiver");
      const doc = {
        "@odata.id": "/redfish/v1/Chassis/Chassis_0",
        Id: "Chassis_0",
        Model: d.model, SerialNumber: o.serial, PartNumber: d.model,
        Location: { PartLocation: { LocationType: "Slot", LocationOrdinalValue: d.u, ServiceLabel: `U${d.u}` } },
        Assembly: {
          "@odata.id": "/redfish/v1/Chassis/Chassis_0/Assembly",
          Assemblies: parts.map((x) => {
            const ox = obs(x.id);
            return ox.present ? { Name: x.name, Model: x.model, SerialNumber: ox.serial } : { Name: x.name, Status: { State: "Absent" } };
          }),
        },
      };
      const fw = {
        Members: [
          { Id: "BMC_0", Version: o.firmware },
          ...(d.device_kind === "compute_tray" ? [{ Id: "HGX_BMC_0", Version: o.firmware }] : []),
        ],
      };
      return `GET ${host}/redfish/v1/Chassis/Chassis_0?$expand=.($levels=2)\n${JSON.stringify(doc, null, 2)}\n\n` +
        `GET ${host}/redfish/v1/UpdateService/FirmwareInventory?expand=.($levels=1)   (abridged)\n${JSON.stringify(fw, null, 2)}`;
    });
    return head + "Resource IDs (Chassis_0, BMC_0, HGX_BMC_0) as in the DGX GB200 guide's Redfish commands; response fields are illustrative.\n\n" + (docs.length ? docs.join("\n\n") + (deviceKey || devices.filter((d) => d.capture === "redfish").length <= 3 ? "" : `\n\n… ${devices.filter((d) => d.capture === "redfish").length - 3} more devices; pick a device to see its document`) : "No Redfish devices here.");
  }

  if (method === "nvos") {
    const trays = devices.filter((d) => d.device_kind === "switch_tray");
    if (!rack.spec.nvl) return head + "No NVLink switch trays in this rack (HGX servers use NVLink inside each server).";
    const out: string[] = [];
    for (const t of trays.slice(0, deviceKey ? 1 : 2)) {
      const o = obs(t.id);
      out.push(`admin@${t.device_key!.toLowerCase()}:~$ nv show platform inventory\n` + col([
        ["", "Hw version", "Model", "Serial", "State", "Type"],
        ["SWITCH", "A2", t.model, o.serial ?? "N/A", "ok", "switch"],
        ...assets.filter((x) => x.parent === t.id).map((x) => [x.name.replace(" ", ""), "A1", x.model, obs(x.id).serial ?? "N/A", "ok", "asic"]),
      ]));
      out.push(`admin@${t.device_key!.toLowerCase()}:~$ nv show platform firmware\n` + col([["", "actual-firmware"], ["NVOS", o.firmware ?? "N/A"]]));
    }
    if (!deviceKey) {
      const carts = assets.filter((a) => a.device_kind === "cartridge");
      out.push(`admin@st01:~$ nv show platform cable-cartridge\n` + col([
        ["Name", "Slot ID", "Tray ID", "Serial", "Part Number"],
        ...carts.map((c, i) => [`cartridge${i + 1}`, String(i + 1), "0", obs(c.id).serial ?? state.dcim.get(c.id)!, c.model]),
      ]));
      out.push(`admin@st01:~$ nv show platform chassis-location   (per compute tray, from each tray's BMC)\n` + col([
        ["Tray", "tray-index", "slot-number (U)", "chassis-sn"],
        ...assets.filter((a) => a.device_kind === "compute_tray").map((a) => [a.device_key!, String(Number(a.device_key!.slice(2))), String(a.u), obs(a.id).serial ?? "N/A"]),
      ]));
      out.push(`admin@st01:~$ nv show cluster apps running\n` + col([
        ["Name", "Status"], ["nmx-controller", "ok"], ["nmx-telemetry", "ok"], ["fabric-manager", "ok"], ["nvlink-subnet-manager", "ok"],
      ]));
      out.push(`NVLink port state per compute tray (NVOS)\n` + col([["Tray", "Links up", "Expected"], ...state.nvlink.map((n) => [byId.get(n.tray)!.device_key!, String(n.up), String(n.expected)])]));
    }
    return head + out.join("\n\n");
  }

  if (method === "lldp") {
    const links = linksForRack(rack).filter((l) => (l.net === "oob" || l.net === "nvmgmt" || l.net === "storage" || l.net === "inband") && (!deviceKey || l.a_device.endsWith("/" + deviceKey)));
    const rows = [["Switch", "Port", "Neighbor", "Neighbor port", "Seen by", "MAC"]];
    for (const l of links) {
      const o = state.observedLinks.get(l.id)!;
      const a = byId.get(l.a_device)!;
      rows.push([o.far_node ?? "-", o.far_port ?? "-", o.up ? a.name : "(no link)", o.up ? l.a_port : "", o.via, l.net === "oob" ? a.mac ?? "" : ""]);
    }
    for (const n of state.extraNeighbors) rows.push([`${rack.key}-${byId.get(n.tor)!.device_key}`, n.port, n.name, "eth0", "LLDP", n.mac]);
    return head + `lldpctl / nv show interface lldp, with the ToR FDB where a device sends no LLDP\n` + col(rows);
  }

  if (method === "fabric") {
    const links = linksForRack(rack).filter((l) => l.net === "compute" && (!deviceKey || l.a_device.endsWith("/" + deviceKey)));
    const lines = links.map((l) => {
      const o = state.observedLinks.get(l.id)!;
      const a = byId.get(l.a_device)!;
      const host = `"H-${a.device_key!.toLowerCase()}-${rack.key.toLowerCase()} ${l.a_port}"`;
      return o.up ? `${host}[1] -> "S-${o.far_node!.toLowerCase()}"[${o.far_port!.slice(1)}]   # ${o.gbps}G` : `${host}[1] -> (no link)   # port down`;
    });
    return head + `ibnetdiscover (compute fabric), compared with the planned topology by ibdiagnet -t\n` + (lines.join("\n") || "No compute links.");
  }

  if (method === "host") {
    const sw = rack.spec.software;
    const swLine = `Target software: DGX OS ${sw.dgx_os} (BaseOS ${sw.base_os}), Ubuntu ${sw.ubuntu}, kernel ${sw.kernel}, GPU driver ${sw.gpu_driver}, DOCA-OFED ${sw.doca_ofed}, firmware release ${sw.firmware_release}\n\n`;
    const optics = assets.filter((a) => a.category === "Transceiver" && pick(a) && a.capture === "host").slice(0, deviceKey ? 40 : 8);
    const blocks = optics.map((x) => {
      const o = obs(x.id);
      const dev = byId.get(x.parent!)!;
      if (!o.reachable) return `${dev.device_key} ${x.port}: host unreachable`;
      if (!o.present) return `$ ethtool -m ${ifOf(dev, x.port!)}   (${dev.device_key} ${x.port})\nCannot get module EEPROM information: No such device or address`;
      return `$ ethtool -m ${ifOf(dev, x.port!)}   (${dev.device_key} ${x.port})\n` + col([
        ["Identifier", ":", portOf(dev, x.port!)?.connector === "OSFP" ? "0x19 (OSFP)" : "0x18 (QSFP112)"],
        ["Vendor name", ":", "NVIDIA"], ["Vendor PN", ":", x.model], ["Vendor SN", ":", o.serial ?? ""],
      ]);
    });
    return head + swLine + (blocks.join("\n\n") || "No host-side optics here.") + (!deviceKey && optics.length === 8 ? "\n\n… pick a device to see all its optics" : "");
  }

  if (method === "power") {
    const links = linksForRack(rack).filter((l) => l.net === "power" && (!deviceKey || l.a_device.endsWith("/" + deviceKey)));
    return head + `Power: input readings from Redfish (shelves, PSUs) and PDU outlets, matched to branch-circuit meters\n` + col([
      ["Device", "Input", "Seen on", "Circuit or outlet", "kW"],
      ...links.map((l) => { const o = state.observedLinks.get(l.id)!; return [byId.get(l.a_device)!.name, l.a_port, o.far_node ?? "-", o.far_port ?? "-", o.kw === null ? "-" : o.kw.toFixed(1)]; }),
    ]);
  }

  // labels
  const labels = assets.filter((a) => (a.capture === "label" || a.kind === "rack" || a.device_kind === "cartridge") && pick(a));
  return head + `Label scans recorded for parts with no management controller\n` + col([
    ["Part", "Label", "Scanned"], ...labels.map((a) => [a.name, state.dcim.get(a.id)!, obs(a.id).reachable ? "yes" : "no scan"]),
  ]);
}
