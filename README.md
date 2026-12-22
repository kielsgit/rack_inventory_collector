# rack_inventory_collector

Collects what is really in GPU racks (every serial, every cable's far end, every power input's circuit) and checks it against the DCIM, on **mock data**. It answers the question an asset and operations team asks after every install, RMA and move: *does the DCIM still match the racks, and if not, what exactly is different and who has to fix it?*

**Live demo: [collector.kielanderson.com](https://collector.kielanderson.com)** (once deployed). Press **Start here** for a guided tour.

![Fleet view: coverage tiles, clusters per site, collection methods](docs/fleet.png)

Built on Cloudflare Workers with Workers AI, the same way as [cf_ai_breakfix_rma_agent](https://github.com/kielsgit/cf_ai_breakfix_rma_agent) and rack_flow_compare: one Worker serves the API and the UI, code works out every fact, and the model only writes sentences about facts it is given. Every prompt used to build it is in [PROMPTS.md](PROMPTS.md).

> **Mock data.** Racks, serials, cabling, circuits and faults are generated from fixed seeds. Layouts, part numbers, firmware strings, and on Vera Rubin the cable cartridge and SOCAMM counts and the ConnectX-9 port layout, are illustrative, not vendor specifications. Raw output is shaped like Redfish, NVOS, LLDP, ibnetdiscover and ethtool output; it is not captured from hardware. Site descriptions are as supplied and not verified here. This is an independent prototype, not affiliated with any operator or vendor.

## The fleet

Nine clusters at three sites, deployed over the last 2.5 years, 35 racks and 16,571 assets:

| Site | Cluster | Generation | Built by | Racks | Last rack in service |
|---|---|---|---|---|---|
| NAR01 Narvik | NAR01-C1 | HGX H100 | DGX | 8 | 2024-09-20 |
| | NAR01-C2 | GB200 NVL72 | DGX | 4 | 2025-05-30 |
| | NAR01-C3 | Vera Rubin NVL72 | DGX | 3 | 2026-10-28 |
| WARD01 Ward County | WARD01-C1 | HGX H200 | OEM-A | 6 | 2025-02-14 |
| | WARD01-C2 | GB300 NVL72 | OEM-A | 4 | 2026-02-27 |
| | WARD01-C3 | Vera Rubin NVL72 | OEM-B | 3 | 2026-11-20 |
| MAD01 Madison | MAD01-C1 | GB200 NVL72 | OEM-B | 2 | 2025-09-12 |
| | MAD01-C2 | GB300 NVL72 | DGX | 3 | 2026-05-22 |
| | MAD01-C3 | Vera Rubin NVL72 | DGX | 2 | 2026-12-11 |

Tray contents, port roles and names, network names and power shelves follow NVIDIA's DGX user guides ([GB200/GB300](https://docs.nvidia.com/dgx/dgxgb200-user-guide/hardware.html), [Vera Rubin](https://docs.nvidia.com/dgx/dgxvr-user-guide/hardware.html), [H100/H200](https://docs.nvidia.com/dgx/dgxh100-user-guide/introduction-to-dgxh100.html)):

- **HGX H100/H200**: 8U servers with 8 GPUs, 2 Xeon 8480C, 32 DIMMs and 4 NVSwitch; compute ports OSFP1P1 to OSFP4P2 (4 twin-port OSFP cages for 8 single-port ConnectX-7); storage on the 400GbE cards in slots 1 and 2, in-band on the dual-port 100GbE card in slot 3; 8 U.2 and 2 M.2 drives; 6 x 3.3 kW PSUs.
- **GB200 NVL72**: per tray, 4 single-port 400G ConnectX-7 OSFP (Left/Right OSFP P3/P4) on computenet; 2 BlueField-3, left port on storagenet and right port on dgxnet; the tray BMC and 2 BlueField-3 BMC ports on ipminet; 4 x 3.84 TB E1.S and a 1.92 TB M.2. 9 NVLink switch trays with 2 NVSwitch, and 8 power shelves of 6 x 5.5 kW.
- **GB300 NVL72**: 4 single-port 800G ConnectX-8 OSFP and 1 BlueField-3 per tray.
- **Vera Rubin NVL72**: stacked top to bottom as 2 ToRs, 2 power shelves, 10 compute trays, 9 NVLink 6 switch trays, 8 compute trays and 2 power shelves ([Supermicro datasheet](https://www.supermicro.com/datasheet/datasheet_Supermicro_NVIDIA_Vera_Rubin_NVL72.pdf)), with the lowest 7U left for cabling and manifold clearance. Per tray: 2 Vera, 4 Rubin, 16 x 96 GB SOCAMM (768 GB per CPU); 4 ConnectX-9 modules of 2 SuperNICs, one OSFP cage per module with a twin-port 2 x 800G optic, giving the 8 interfaces C1_1 to C7_2 at 800GbE, four on each of two fabric planes ([reference architecture](https://docs.nvidia.com/reference-architectures/vera-rubin-nvl72-ai-factory/networking-hardware)); 1 BlueField-4 B4240V (2 x 400G QSFP112), left port on dgxnet and right port on storagenet; 4 x 7.68 TB E1.S cache and a 1.92 TB E1.S boot drive. 9 NVLink 6 switch trays with 4 NVSwitch, so 144 NVLink ports per compute tray; 4 cable cartridges; a 5000 A bus bar; 4 power shelves, 3U and 110 kW each, with 6 x 18.3 kW PSUs and two 100 A whips; 2 SN2201 ToRs (MSN2201-CSMRC) powered from the bus bar; up to 227 kW per rack. NVIDIA part numbers for the ConnectX-9 bay and BlueField-4 come from [Lenovo's product guide](https://lenovopress.lenovo.com/lp2527).
- **Software baseline**: each rack shows the recipe its cluster should run, from the [DGX OS 8.1.1 / BaseOS 10.1 release notes](https://docs.nvidia.com/baseos/dgx-os-8-user-guide/release-notes): Ubuntu 26.04, GPU driver 620.70.10, CUDA 13.5.0, DOCA-OFED 3.3.3-036000 on Vera Rubin and 3.6.0-070000 elsewhere, NCCL 2.32.6, DCGM 4.8.0, NVSM 26.09.02, and firmware release 1.0 (Vera Rubin), 2.1 (GB200, GB300) or 26.11.2 (H100, H200).
- The host interface names in the raw `ethtool -m` output (such as `ibp3s0` on GB200 and `enP1p3s0f0np0` on Vera Rubin) and the Redfish resource IDs (`Chassis_0`, `BMC_0`, `HGX_BMC_0`, FirmwareInventory) are the guides'.

Not published, so illustrative: exact U slots, optic part numbers, BMC firmware strings, which fabric plane each ConnectX-9 interface is on, the ToR port mapping, and on GB200 and GB300 the cable cartridge count and part numbers. Each rack says which of its details are illustrative.

Each rack is laid out U by U: HGX racks with four 8U servers, a ToR and two PDUs; NVL72 racks with compute trays, NVLink switch trays, power shelves, two ToRs, and the rear cable cartridges, manifold, bus bar and leak sensor. Every device has its parts (GPUs, CPUs, DIMMs or SOCAMM, NICs, DPUs, drives, PSUs, NVSwitch ASICs) and an optic in every port that takes one, each with a serial, an asset tag where it has one, a PO and line, and a shipment.

## How a rack is collected

| Method | Reaches | Returns |
|---|---|---|
| Redfish | BMC of each server, compute tray and power shelf | Chassis and slot, Assembly serials, FirmwareInventory, PSU input power, BMC port LLDP |
| NVOS | NVLink switch trays | `nv show platform inventory`, firmware, `cable-cartridge`, `chassis-location`, NVLink port state |
| LLDP and FDB | ToR, storage and in-band switches | Far end of each cable; MAC from the FDB and ARP table where a device sends no LLDP |
| Fabric discovery | Compute fabric | `ibnetdiscover` / `ibdiagnet` against the planned rail-optimized topology; link speed |
| Host optics | Server or tray OS | `ethtool -m`, `mlxlink`: optic part number and serial per NIC port |
| Power meters | Shelves, PSUs, PDUs, branch circuits | Load per input, outlet and breaker, matched by load |
| Label scans | Parts with no electronics | Rack, manifold, bus bar and cable cartridge labels |

A collection compares all of it with the DCIM and turns every difference into a finding with the evidence, which method saw it, and a fix. The coverage matrix behind this (every Vera Rubin component, how it is captured and what each method returns) is the Claude Sheet *Vera Rubin NVL72 inventory and cabling coverage*.

## What it shows

- **Fleet.** Coverage of assets, network links and power inputs against the DCIM, open findings, and each site's clusters with when they were deployed and last collected. *Collect site* runs a collection; each site's assets and cabling download as CSV.
- **Racks.** Pick a site and cluster; rack tiles are colored by their worst open finding. A rack shows:
  - **What the collection found**, a note written by Workers AI from the findings.
  - **Elevation**, front and rear, each device colored by what was collected: verified, differs from the DCIM, not found, not reachable, label not scanned. A device opens to its DCIM serial against the collected one, firmware against the cluster baseline, BMC MAC, asset tag, PO, shipment, parts and cables.
  - **Cabling**, every cable's far end in the DCIM against where it was found, by network, with devices matched by MAC and anything plugged in that the DCIM does not know.
  - **Power**, each input matched to its circuit and breaker, and load per circuit, planned against metered.
  - **Findings**, with the fixes that fit each one, work orders and the raw evidence.
  - **Raw output** for each method, for the rack or one device.
  - **Collect now**, and a label scan box (typed, a USB or Bluetooth scanner, or the demo buttons).
- **Findings.** Everything open across the fleet, filtered by site, category, severity and status, with CSV.
- **Ask.** Questions in plain words, answered from the inventory.
- **Start here**, a 14-step tour, and **Reset demo**.

![A Vera Rubin rack: two compute trays in each other's slots](docs/rack.png)

## Seeded faults

31 faults are seeded so a collection has something to find, each a kind that turns up in GPU data centers: a GPU, PSU, optic or whole tray replaced under RMA with no DCIM update; compute trays back in each other's slots; a missing optic or drive; firmware off the cluster baseline; a BMC that does not answer; crossed compute cables, a cable on the wrong storage switch, a link trained below speed, a link down; BMC cables swapped at the ToR; trays that send no LLDP; a whip on another circuit; a PSU cord left unplugged; cable cartridges, a manifold and a bus bar never scanned in; an unknown device on a ToR port; NVLink links down behind a cartridge. Every one is found, and nothing else is (unit test).

## Resolving a finding

Each finding offers only the fixes that fit it:

- **Update DCIM to match**: the field is right and the DCIM was stale (an RMA, an approved move). The finding clears at once.
- **Mark fixed in the field**: the field was wrong and a technician fixed it. The finding waits for the next collection, which is the only thing that can confirm the field; then it clears.
- **Acknowledge**: known and accepted (a BMC model that sends no LLDP). It stays, marked.
- **Scan the label**: the scan itself verifies the part.

*Draft work order* writes a ticket: location, expected and collected values, steps and a done-when line. Work orders are kept with the rack.

## Code computes, AI writes

Workers AI (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) is used three ways, under one rule: any number, or any name with letters and digits (a tray, port, serial or rack), in its answer that is not in the facts it was given makes the code-written version be used instead.

- **The rack note** is written from the rack's findings and coverage.
- **Work orders**: code fills every field and the steps; the model writes only the first paragraph.
- **Ask**: the model only picks one of five queries (fleet summary, findings, find an asset, rack status, links) and its arguments, as JSON; code runs it and writes the answer, which the model may reword under the same check. Without the model, keyword rules pick the query.

Each answer says whether it came from Workers AI or from code. AI requests are rate-limited for the shared demo.

## API

| Route | |
|---|---|
| `GET /api/meta` | Sites, clusters, generations and their layouts, methods |
| `GET /api/overview` | Coverage and findings per site, cluster and rack |
| `GET /api/rack?key=` | A rack: assets with DCIM and collected values, links, NVLink, findings, work orders |
| `GET /api/raw?rack=&method=&device=` | Raw output of one method (`redfish`, `nvos`, `lldp`, `fabric`, `host`, `power`, `labels`) |
| `POST /api/collect` | `{rack}`, `{cluster}` or `{site}` |
| `GET /api/findings` | Filter by `site`, `cluster`, `rack`, `category`, `severity`, `type`, `status` |
| `POST /api/resolve` | `{fault_id, kind}` or `{fault_id, reopen: true}` |
| `POST /api/scan` | `{rack, value}`: matched in the rack, then the site, then against collected serials |
| `POST /api/explain` | `{rack}` |
| `POST /api/workorder` | `{finding_id}`; `GET /api/workorders?rack=` |
| `POST /api/chat` | `{question}` |
| `GET /api/assets.csv`, `/api/links.csv`, `/api/findings.csv` | By `rack`, `cluster` or `site` |
| `POST /api/demo/reset` | Clears collections, resolutions, scans and work orders |

## Run it

```
npm install
npm test            # unit and API tests
npx tsc --noEmit    # type check
npm run deploy      # to Cloudflare, at collector.kielanderson.com
```

`wrangler.jsonc` serves the Worker at `collector.kielanderson.com` (a custom domain on the kielanderson.com zone, created on deploy) and on workers.dev. Locally, `wrangler dev` uses the `AI` binding remotely and needs you to be logged in. To run with no AI at all (all text is then written in code), copy `wrangler.jsonc` to `wrangler.local.jsonc`, delete the `ai` and `routes` lines, and run `npx wrangler dev -c wrangler.local.jsonc`. That file is git-ignored.

## Layout

```
src/catalog.ts    each generation's rack, U by U: devices, parts, ports, optics, firmware baseline
src/fleet.ts      sites, clusters, racks
src/assets.ts     every rack, device, part and optic with serial, tag, PO, shipment, MAC
src/topology.ts   every cable: rail-optimized compute fabric, storage, in-band, OOB, power chain
src/faults.ts     the seeded faults and the fixes that fit each kind
src/collect.ts    a collection: what each method sees, and the reconciliation into findings
src/raw.ts        raw output of each method, shaped like the real tools
src/ai.ts         rack note, work orders and chat, with the grounding check
src/ledger.ts     Durable Object (SQLite): collections, resolutions, scans, work orders, rate limits
src/index.ts      routes
public/           the UI (no build step)
test/             unit and API tests
```

## What it would need with real data

Collectors that run on the management network with the BMC, NVOS and switch credentials (a Redfish client, SSH or the NVOS API, an LLDP and FDB poller, the subnet manager, a host agent or SSH for `ethtool`, the metering system's API), a DCIM adapter in place of the mock ledger, and a ticketing adapter for work orders. The reconciliation and the findings would stay as they are.

## Limits

One collection is simulated from mock truth; there is no timing, partial failure or retry. Power matching assumes loads are distinct enough to match. NVLink is reported as links up per tray, not per port. The work order is a draft, not a ticket.
