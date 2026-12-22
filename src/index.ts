// Routes: JSON for the UI, the raw collector output, CSV exports, Workers AI (explain, work orders, chat) and the
// demo's controls. The UI itself is served from ./public.
import { explainRack, phrase, route, workOrder, type ToolCall } from "./ai";
import { assetById, assetBySerial, assetByTag, assetsForRack, type Asset } from "./assets";
import { GENS, ILLUSTRATIVE } from "./catalog";
import { isLabelOnly, rackState, type Finding, type RackState, type Resolution, type ResolutionKind } from "./collect";
import { faultById, RESOLUTIONS } from "./faults";
import { CLUSTERS, DEMO_TODAY, SITES, clusterById, rackByKey, racks, racksOf, siteByCode, type RackDef } from "./fleet";
import { Ledger, type LedgerSnapshot } from "./ledger";
import { METHODS, rawOutput, type Method } from "./raw";
import { linksForRack } from "./topology";

export { Ledger };
interface Env { AI?: Ai; ASSETS: Fetcher; LEDGER?: DurableObjectNamespace<Ledger> }

/** Before any collection is run in the demo, every rack shows the overnight one. */
const OVERNIGHT = Date.parse(`${DEMO_TODAY}T05:00:00Z`);

const ledgerOf = (env: Env) => (env.LEDGER ? env.LEDGER.get(env.LEDGER.idFromName("collector")) : null);
const EMPTY: LedgerSnapshot = { collections: {}, resolutions: [], scanned: [] };
const snapshotOf = async (env: Env) => (await ledgerOf(env)?.snapshot()) ?? EMPTY;

// A collection of the fleet takes ~100 ms, so states are kept per isolate until the ledger changes for that rack.
const cache = new Map<string, { sig: string; state: RackState }>();
function stateOf(rackKey: string, snap: LedgerSnapshot): RackState {
  const at = snap.collections[rackKey] ?? OVERNIGHT;
  const res = snap.resolutions.filter((r) => r.fault_id.startsWith(rackKey + ":"));
  const scanned = snap.scanned.filter((id) => id.startsWith(rackKey + "/"));
  const sig = `${at}|${JSON.stringify(res)}|${scanned.join(",")}`;
  const hit = cache.get(rackKey);
  if (hit && hit.sig === sig) return hit.state;
  const state = rackState(rackKey, res as Resolution[], new Set(scanned), at);
  cache.set(rackKey, { sig, state });
  return state;
}

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
const fail = (status: number, error: string) => json({ ok: false, error }, status);
async function body(request: Request): Promise<Record<string, unknown> | null> {
  if (Number(request.headers.get("Content-Length") ?? "0") > 20000) return null;
  try { const b = await request.json(); return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null; } catch { return null; }
}
const str = (v: unknown, max = 100) => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : null);

function csv(rows: (string | number | null | undefined)[][], name: string): Response {
  const cell = (v: string | number | null | undefined) => {
    let s = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // keep spreadsheets from running a cell as a formula
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return new Response(rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n", {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" },
  });
}

// ---------- views ----------

export type AssetStatus = "verified" | "mismatch" | "missing" | "unreachable" | "label_pending";
function assetStatus(state: RackState, a: Asset): AssetStatus {
  const o = state.observed.get(a.id)!;
  if (o.via === "label scan" && !o.reachable) return "label_pending";
  if (!o.reachable) return "unreachable";
  if (!o.present) return "missing";
  return o.serial === state.dcim.get(a.id) ? "verified" : "mismatch";
}

function assetView(state: RackState, a: Asset) {
  const o = state.observed.get(a.id)!;
  return {
    id: a.id, kind: a.kind, device_kind: a.device_kind, device_key: a.device_key, category: a.category, name: a.name, parent: a.parent,
    u: a.u, h: a.h, slot: a.slot, port: a.port, model: a.model, asset_tag: a.asset_tag, po_number: a.po_number, po_line: a.po_line,
    shipment_id: a.shipment_id, mac: a.mac, dcim_serial: state.dcim.get(a.id), observed_serial: o.serial, firmware_dcim: a.firmware,
    firmware_observed: o.firmware, via: o.via, status: assetStatus(state, a), label_only: isLabelOnly(a),
  };
}

function linkView(state: RackState, rack: RackDef) {
  return linksForRack(rack).map((l) => {
    const o = state.observedLinks.get(l.id)!, w = state.dcimLinks.get(l.id)!;
    const match = o.up && o.far_node === w.b_node && o.far_port === w.b_port && (!l.gbps || !o.gbps || o.gbps >= l.gbps);
    return {
      id: l.id, net: l.net, device: l.a_device, device_name: l.a_name, port: l.a_port, medium: l.medium, optic: l.optic, gbps: l.gbps, kw: l.kw,
      dcim_far: `${w.b_node} ${w.b_port}`, observed_far: o.up && o.far_node ? `${o.far_node} ${o.far_port}` : null, observed_gbps: o.gbps,
      observed_kw: o.kw, via: o.via, status: !o.up ? "down" : match ? "verified" : "mismatch",
    };
  });
}

function rackSummary(r: RackDef, snap: LedgerSnapshot) {
  const s = stateOf(r.key, snap);
  const open = s.findings.filter((f) => f.status !== "acknowledged");
  return {
    key: r.key, id: r.id, site: r.site, cluster: r.cluster, gen: r.gen, builder: r.builder, row: r.row, label: r.spec.label,
    collected_at: s.collected_at, coverage: s.coverage,
    findings: { open: open.filter((f) => f.status === "open").length, pending: open.filter((f) => f.status === "pending_verification").length,
      critical: open.filter((f) => f.severity === "critical").length, major: open.filter((f) => f.severity === "major").length },
  };
}

function sumCoverage(list: ReturnType<typeof rackSummary>[]) {
  const t: Record<string, number> = {};
  for (const r of list) for (const [k, v] of Object.entries(r.coverage)) t[k] = (t[k] ?? 0) + v;
  for (const r of list) for (const [k, v] of Object.entries(r.findings)) t[`findings_${k}`] = (t[`findings_${k}`] ?? 0) + v;
  return t;
}

function overview(snap: LedgerSnapshot) {
  const rackList = racks().map((r) => rackSummary(r, snap));
  return {
    as_of: DEMO_TODAY,
    total: sumCoverage(rackList),
    sites: SITES.map((s) => {
      const sr = rackList.filter((r) => r.site === s.code);
      return {
        code: s.code, name: s.name, place: s.place, country: s.country, facts: s.facts, totals: sumCoverage(sr),
        clusters: CLUSTERS.filter((c) => c.site === s.code).map((c) => {
          const cr = sr.filter((r) => r.cluster === c.id);
          return { ...c, label: GENS[c.gen].label, totals: sumCoverage(cr), racks: cr };
        }),
      };
    }),
  };
}

function findingsOf(snap: LedgerSnapshot, q: { site?: string | null; cluster?: string | null; rack?: string | null; category?: string | null; severity?: string | null; type?: string | null; status?: string | null }) {
  const list = (q.rack ? [rackByKey(q.rack)].filter(Boolean) as RackDef[] : racksOf({ site: q.site ?? undefined, cluster: q.cluster ?? undefined }))
    .flatMap((r) => stateOf(r.key, snap).findings);
  const order = { critical: 0, major: 1, minor: 2, info: 3 } as const;
  return list
    .filter((f) => (!q.category || f.category === q.category) && (!q.severity || f.severity === q.severity) && (!q.type || f.type === q.type))
    .filter((f) => (q.status === "all" ? true : q.status ? f.status === q.status : f.status !== "acknowledged"))
    .sort((a, b) => order[a.severity] - order[b.severity] || a.rack_key.localeCompare(b.rack_key) || (a.u ?? 0) - (b.u ?? 0));
}

/** A label value from a scan: the rack's own assets first, then the site's, else unknown. Matches DCIM serials and asset tags. */
function matchLabel(snap: LedgerSnapshot, rackKey: string, raw: string) {
  const v = raw.trim().toUpperCase().replace(/\s+/g, "");
  const rack = rackByKey(rackKey)!;
  const find = (r: RackDef) => {
    const st = stateOf(r.key, snap);
    return assetsForRack(r).find((a) => st.dcim.get(a.id)?.toUpperCase() === v || a.asset_tag?.toUpperCase() === v);
  };
  const here = find(rack);
  if (here) return { where: "rack" as const, asset: here };
  for (const r of racksOf({ site: rack.site })) if (r.key !== rack.key) { const a = find(r); if (a) return { where: "site" as const, asset: a }; }
  // The physical serial of a replaced part, not yet in the DCIM: say which part it most likely is.
  const st = stateOf(rack.key, snap);
  const phys = assetsForRack(rack).find((a) => st.observed.get(a.id)?.serial?.toUpperCase() === v);
  if (phys) return { where: "observed" as const, asset: phys };
  return { where: "unknown" as const, asset: null };
}

// ---------- chat queries ----------

function runQuery(call: ToolCall, snap: LedgerSnapshot): { facts: string; answer: string; data: unknown } {
  const a = call.args;
  const site = a.site ? siteByCode(a.site)?.code : undefined;
  const cluster = a.cluster ? clusterById(a.cluster)?.id : undefined;
  if (call.tool === "rack_status" || (call.tool === "list_links" && a.rack)) {
    const r = a.rack ? rackByKey(a.rack) : undefined;
    if (!r) return { facts: `No rack named ${a.rack ?? "(none given)"}.`, answer: `I could not find a rack called ${a.rack ?? "that"}. Rack keys look like NAR01-C3-R01.`, data: null };
    const s = stateOf(r.key, snap), c = s.coverage;
    if (call.tool === "list_links") {
      const links = linkView(s, r).filter((l) => (!a.net || l.net === a.net || (a.net === "oob" && l.net === "nvmgmt")) && (a.status === "all" ? true : a.status === "down" ? l.status === "down" : l.status !== "verified"));
      const lines = links.slice(0, 15).map((l) => `${l.device_name} ${l.port} (${l.net}): DCIM ${l.dcim_far}, seen ${l.observed_far ?? "nothing"} via ${l.via}, ${l.status}`);
      const facts = `Rack ${r.key} links${a.net ? ` on the ${a.net} network` : ""} that are ${a.status === "down" ? "down" : "not verified"}: ${links.length}.\n${lines.join("\n")}`;
      return { facts, answer: links.length ? `${links.length} ${a.net ? a.net + " " : ""}link${links.length === 1 ? "" : "s"} in ${r.key} ${links.length === 1 ? "is" : "are"} ${a.status === "down" ? "down" : "not verified"}: ${lines.slice(0, 5).join("; ")}${links.length > 5 ? "; and more in the Cabling tab" : ""}.` : `Every ${a.net ? a.net + " " : ""}link in ${r.key} matches the DCIM.`, data: links.slice(0, 50) };
    }
    const open = s.findings.filter((f) => f.status !== "acknowledged");
    const facts = `Rack ${r.key} (${r.spec.label}, ${r.builder}, ${r.row}). Assets ${c.assets}, verified ${c.verified}. Links ${c.links}, verified ${c.links_verified}. Power inputs ${c.power_inputs}, verified ${c.power_verified}. Open findings ${open.length}: ${open.map((f) => `${f.severity} ${f.title}`).join("; ") || "none"}.`;
    return { facts, answer: `${r.key} (${r.spec.label}): ${c.verified} of ${c.assets} assets and ${c.links_verified} of ${c.links} links match the DCIM, and ${open.length} finding${open.length === 1 ? " is" : "s are"} open${open.length ? `: ${open.slice(0, 4).map((f) => f.title).join("; ")}` : ""}.`, data: rackSummary(r, snap) };
  }
  if (call.tool === "find_asset") {
    const q = (a.query ?? "").trim().toUpperCase();
    let asset = assetBySerial(q) ?? assetByTag(q) ?? assetById(a.query ?? "");
    if (!asset) {
      for (const r of racks()) { const st = stateOf(r.key, snap); asset = assetsForRack(r).find((x) => st.observed.get(x.id)?.serial === q || st.dcim.get(x.id) === q); if (asset) break; }
    }
    if (!asset) return { facts: `No asset with serial or tag ${q}.`, answer: `Nothing in the inventory has the serial or asset tag ${q}.`, data: null };
    const r = rackByKey(asset.rack_key)!, s = stateOf(r.key, snap), v = assetView(s, asset);
    const facts = `${asset.name} (${asset.category}, model ${asset.model}) in rack ${r.key}${asset.u ? ` U${asset.u}` : ""}, ${r.row}, ${r.site}. DCIM serial ${v.dcim_serial}; collected serial ${v.observed_serial ?? "none"}; status ${v.status}. Asset tag ${asset.asset_tag ?? "none"}. PO ${asset.po_number}.`;
    return { facts, answer: `${asset.name} is in rack ${r.key}${asset.u ? ` at U${asset.u}` : ""} (${r.row}). The DCIM has serial ${v.dcim_serial}; the last collection saw ${v.observed_serial ?? "nothing"} (${v.status.replace("_", " ")}).`, data: v };
  }
  if (call.tool === "list_findings") {
    const list = findingsOf(snap, { site, cluster, rack: a.rack, category: a.category, severity: a.severity, type: a.type });
    const scope = a.rack ?? cluster ?? site ?? "the fleet";
    const lines = list.slice(0, 12).map((f) => `${f.severity} ${f.rack_key}: ${f.title}`);
    const facts = `Open findings in ${scope}${a.category ? `, category ${a.category}` : ""}${a.severity ? `, severity ${a.severity}` : ""}: ${list.length}.\n${lines.join("\n")}`;
    return { facts, answer: list.length ? `${list.length} open finding${list.length === 1 ? "" : "s"} in ${scope}${a.category ? ` (${a.category})` : ""}: ${lines.slice(0, 6).join("; ")}${list.length > 6 ? "; the rest are in the Findings list" : ""}.` : `No open findings in ${scope}${a.category ? ` for ${a.category}` : ""}.`, data: list.slice(0, 50) };
  }
  // fleet_summary
  const list = racksOf({ site, cluster }).map((r) => rackSummary(r, snap));
  const t = sumCoverage(list);
  const scope = cluster ?? (site ? `${site} (${siteByCode(site)!.name})` : "The fleet");
  const facts = `${scope}: ${list.length} racks. Assets ${t.assets}, verified ${t.verified}, serial differs ${t.mismatched}, missing ${t.missing}, unreachable ${t.unverified}, label pending ${t.label_pending}. Links ${t.links}, verified ${t.links_verified}, down ${t.links_down}. Power inputs ${t.power_inputs}, verified ${t.power_verified}. Open findings ${t.findings_open}, critical ${t.findings_critical}.`;
  return { facts, answer: `${scope}: ${list.length} racks, ${t.verified} of ${t.assets} assets and ${t.links_verified} of ${t.links} network links match the DCIM, with ${t.findings_open} open finding${t.findings_open === 1 ? "" : "s"} (${t.findings_critical} critical).`, data: t };
}

// ---------- routes ----------

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!path.startsWith("/api/")) return env.ASSETS.fetch(request);
    const q = (k: string) => url.searchParams.get(k);
    const ledger = ledgerOf(env);
    const now = Date.now();
    const limited = async (bucket: string) => (ledger ? !(await ledger.allow(bucket, now)) : false);

    if (path === "/api/meta" && request.method === "GET") {
      return json({
        ok: true, as_of: DEMO_TODAY, methods: METHODS, illustrative: ILLUSTRATIVE,
        gens: Object.fromEntries(Object.values(GENS).map((g) => [g.gen, { label: g.label, rackU: g.rackU, nvl: g.nvl, gpus: g.gpus, kw: g.kw, cooling: g.cooling, devices: g.devices.map((d) => ({ key: d.key, u: d.u, h: d.h, name: d.name, kind: d.kind, model: d.model, capture: d.capture })) }])),
        sites: SITES, clusters: CLUSTERS.map((c) => ({ ...c, label: GENS[c.gen].label })),
        resolutions: RESOLUTIONS,
      });
    }

    const snap = await snapshotOf(env);

    if (path === "/api/overview" && request.method === "GET") return json({ ok: true, ...overview(snap) });

    if (path === "/api/rack" && request.method === "GET") {
      const r = rackByKey(q("key") ?? "");
      if (!r) return fail(404, "No such rack.");
      const s = stateOf(r.key, snap);
      return json({
        ok: true, rack: { ...rackSummary(r, snap), rackU: r.spec.rackU, kw: r.spec.kw, gpus: r.spec.gpus, nvl: r.spec.nvl, cooling: r.spec.cooling, deployed: clusterById(r.cluster)!.deployed, illustrative: ILLUSTRATIVE[r.gen], software: r.spec.software },
        assets: assetsForRack(r).map((a) => assetView(s, a)), links: linkView(s, r), nvlink: s.nvlink, findings: s.findings,
        extra_neighbors: s.extraNeighbors, work_orders: ledger ? await ledger.workOrders(r.key) : [],
      });
    }

    if (path === "/api/raw" && request.method === "GET") {
      const r = rackByKey(q("rack") ?? "");
      const m = q("method") as Method;
      if (!r) return fail(404, "No such rack.");
      if (!(METHODS as readonly string[]).includes(m)) return fail(400, `method must be one of ${METHODS.join(", ")}.`);
      const dev = q("device") || undefined;
      if (dev && !r.spec.devices.some((d) => d.key === dev)) return fail(400, "No such device in this rack.");
      return new Response(rawOutput(stateOf(r.key, snap), m, dev), { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
    }

    if (path === "/api/collect" && request.method === "POST") {
      const b = await body(request);
      if (!b) return fail(400, "Send JSON: {rack} or {cluster} or {site}.");
      const list = b.rack ? [rackByKey(String(b.rack))].filter(Boolean) as RackDef[] : b.cluster ? racksOf({ cluster: String(b.cluster) }) : b.site ? racksOf({ site: String(b.site) }) : [];
      if (!list.length) return fail(400, "Name a rack, cluster or site to collect.");
      if (await limited("collect")) return fail(429, "Too many collections in the last minute. Try again shortly.");
      await ledger?.collect(list.map((r) => r.key), now);
      const after = await snapshotOf(env);
      return json({ ok: true, collected: list.length, at: now, racks: list.map((r) => rackSummary(r, after)) });
    }

    if (path === "/api/findings" && request.method === "GET") {
      const list = findingsOf(snap, { site: q("site"), cluster: q("cluster"), rack: q("rack"), category: q("category"), severity: q("severity"), type: q("type"), status: q("status") });
      return json({ ok: true, count: list.length, findings: list });
    }

    if (path === "/api/resolve" && request.method === "POST") {
      const b = await body(request);
      const fid = str(b?.fault_id, 200), kind = str(b?.kind, 20) as ResolutionKind | null;
      const fault = fid ? faultById(fid) : undefined;
      if (!fault) return fail(400, "Unknown fault_id.");
      if (b?.reopen === true) { await ledger?.reopen(fault.id); return json({ ok: true }); }
      if (!kind || !RESOLUTIONS[fault.type].includes(kind)) return fail(400, `For this finding, kind must be one of ${RESOLUTIONS[fault.type].join(", ")}.`);
      if (kind === "scan") return fail(400, "Scan the label to resolve this finding.");
      if (await limited("write")) return fail(429, "Too many changes in the last minute. Try again shortly.");
      await ledger?.resolve(fault.id, kind, now);
      return json({ ok: true, fault_id: fault.id, kind, pending: kind === "field_fix" });
    }

    if (path === "/api/scan" && request.method === "POST") {
      const b = await body(request);
      const r = rackByKey(str(b?.rack, 40) ?? "");
      const value = str(b?.value, 64);
      if (!r || !value) return fail(400, "Send JSON: {rack, value}.");
      if (await limited("scan")) return fail(429, "Too many scans in the last minute. Try again shortly.");
      const m = matchLabel(snap, r.key, value);
      if (m.where === "rack" && m.asset) {
        const st = stateOf(r.key, snap);
        const was = assetStatus(st, m.asset);
        if (isLabelOnly(m.asset) || was === "label_pending") await ledger?.scanLabel(m.asset.id, now);
        return json({ ok: true, where: "rack", asset: assetView(stateOf(r.key, await snapshotOf(env)), m.asset), was });
      }
      return json({ ok: true, where: m.where, asset: m.asset ? assetView(stateOf(m.asset.rack_key, snap), m.asset) : null, rack_of_asset: m.asset?.rack_key ?? null });
    }

    if (path === "/api/explain" && request.method === "POST") {
      const b = await body(request);
      const r = rackByKey(str(b?.rack, 40) ?? "");
      if (!r) return fail(400, "Send JSON: {rack}.");
      const s = stateOf(r.key, snap);
      const ai = (await limited("ai")) ? undefined : env.AI;
      return json({ ok: true, ...(await explainRack(ai, r.key, s.findings, s.coverage)) });
    }

    if (path === "/api/workorder" && request.method === "POST") {
      const b = await body(request);
      const id = str(b?.finding_id, 250);
      const f = id ? findingsOf(snap, { rack: id.split(":")[0], status: "all" }).find((x: Finding) => x.id === id) : undefined;
      if (!f) return fail(404, "No such finding in the last collection.");
      const ai = (await limited("ai")) ? undefined : env.AI;
      const w = await workOrder(ai, f);
      const saved = ledger ? await ledger.addWorkOrder({ finding_id: f.id, rack_key: f.rack_key, title: w.title, text: w.text, source: w.source, at: now }) : { ...w, id: 0, finding_id: f.id, rack_key: f.rack_key, at: now, status: "open" };
      return json({ ok: true, work_order: saved });
    }

    if (path === "/api/workorders" && request.method === "GET") return json({ ok: true, work_orders: ledger ? await ledger.workOrders(q("rack") ?? undefined) : [] });

    if (path === "/api/chat" && request.method === "POST") {
      const b = await body(request);
      const question = str(b?.question, 400);
      if (!question) return fail(400, "Ask a question of up to 400 characters.");
      const ai = (await limited("ai")) ? undefined : env.AI;
      const { call, source } = await route(ai, question);
      const res = runQuery(call, snap);
      const said = await phrase(ai, question, res.facts, res.answer);
      return json({ ok: true, query: call, routed_by: source, answer: said.text, source: said.source, data: res.data });
    }

    if (path === "/api/assets.csv" && request.method === "GET") {
      const list = q("rack") ? [rackByKey(q("rack")!)].filter(Boolean) as RackDef[] : racksOf({ site: q("site") ?? undefined, cluster: q("cluster") ?? undefined });
      if (!list.length) return fail(404, "No racks match.");
      const rows: (string | number | null | undefined)[][] = [["rack", "u", "device", "name", "category", "slot", "port", "model", "dcim_serial", "collected_serial", "status", "via", "asset_tag", "po_number", "po_line", "shipment", "firmware_dcim", "firmware_collected", "mac"]];
      for (const r of list) { const s = stateOf(r.key, snap); for (const a of assetsForRack(r)) { const v = assetView(s, a); rows.push([r.key, a.u, a.device_key, a.name, a.category, a.slot, a.port, a.model, v.dcim_serial, v.observed_serial, v.status, v.via, a.asset_tag, a.po_number, a.po_line, a.shipment_id, a.firmware, v.firmware_observed, a.mac]); } }
      return csv(rows, `assets-${q("rack") ?? q("cluster") ?? q("site") ?? "fleet"}.csv`);
    }

    if (path === "/api/links.csv" && request.method === "GET") {
      const list = q("rack") ? [rackByKey(q("rack")!)].filter(Boolean) as RackDef[] : racksOf({ site: q("site") ?? undefined, cluster: q("cluster") ?? undefined });
      if (!list.length) return fail(404, "No racks match.");
      const rows: (string | number | null | undefined)[][] = [["rack", "network", "device", "port", "medium", "optic", "gbps_planned", "dcim_far_end", "collected_far_end", "gbps_seen", "kw_planned", "kw_seen", "seen_by", "status"]];
      for (const r of list) for (const l of linkView(stateOf(r.key, snap), r)) rows.push([r.key, l.net, l.device_name, l.port, l.medium, l.optic, l.gbps, l.dcim_far, l.observed_far, l.observed_gbps, l.kw, l.observed_kw, l.via, l.status]);
      return csv(rows, `cabling-${q("rack") ?? q("cluster") ?? q("site") ?? "fleet"}.csv`);
    }

    if (path === "/api/findings.csv" && request.method === "GET") {
      const list = findingsOf(snap, { site: q("site"), cluster: q("cluster"), rack: q("rack"), status: "all" });
      const rows: (string | number | null | undefined)[][] = [["rack", "u", "severity", "category", "title", "expected", "observed", "seen_by", "fix", "status"]];
      for (const f of list) rows.push([f.rack_key, f.u, f.severity, f.category, f.title, f.expected, f.observed, f.method, f.fix, f.status]);
      return csv(rows, `findings-${q("rack") ?? q("cluster") ?? q("site") ?? "fleet"}.csv`);
    }

    if (path === "/api/demo/reset" && request.method === "POST") {
      if (await limited("write")) return fail(429, "Too many changes in the last minute. Try again shortly.");
      await ledger?.reset();
      cache.clear();
      return json({ ok: true });
    }

    return fail(404, "Not found.");
  },
} satisfies ExportedHandler<Env>;
