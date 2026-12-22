"use strict";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const UH = 13;
const SEV_ORDER = ["critical", "major", "minor", "info"];
const STATUS_LABEL = { verified: "verified", mismatch: "differs from DCIM", missing: "not found", unreachable: "not reachable", label_pending: "label not scanned", down: "down" };
const STATUS_ICON = { verified: "✓", mismatch: "≠", missing: "✗", unreachable: "?", label_pending: "…", down: "✗" };
// Network names as the DGX user guides give them.
const NET_LABEL = { compute: "computenet", storage: "storagenet", inband: "dgxnet (in-band)", oob: "ipminet (BMC)", nvmgmt: "ipminet (switch mgmt)", uplink: "ToR uplink", power: "Power" };
const RES_LABEL = { update_dcim: "Update DCIM to match", field_fix: "Mark fixed in the field", acknowledge: "Acknowledge", scan: "Scan the label" };
const METHOD_LABEL = { redfish: "Redfish (BMC)", nvos: "NVOS (switch trays)", lldp: "LLDP and FDB (switches)", fabric: "Fabric discovery", host: "Host optics (ethtool -m)", power: "Power meters", labels: "Label scans" };
const METHODS_TABLE = [
  ["Redfish", "BMC of each server, compute tray and power shelf", "Chassis and slot, Assembly (GPU, CPU, DIMM or SOCAMM, NIC, DPU, drive, PSU serials), FirmwareInventory, PSU input power, BMC port LLDP where the BMC supports it", "Serials and firmware for every server, tray and shelf; a BMC that does not answer is reported as not reachable"],
  ["NVOS", "NVLink switch trays", "nv show platform inventory, firmware, cable-cartridge and chassis-location; NVLink port state", "Switch ASIC and cable cartridge serials, which slot each compute tray reports, NVLink links up per tray"],
  ["LLDP and FDB", "ToR, storage and in-band switches", "Which switch port each cable lands on (lldpctl, nv show interface lldp); where a device sends no LLDP, the MAC in the switch FDB and ARP table", "Far end of every management, storage and in-band cable"],
  ["Fabric discovery", "Compute fabric (InfiniBand or Spectrum-X)", "ibnetdiscover and ibdiagnet topology, compared with the planned rail-optimized topology; link speed", "Leaf and port of every GPU NIC port, and links trained below speed"],
  ["Host optics", "Each server or tray OS (ethtool -m, mlxlink)", "Transceiver vendor, part number and serial per NIC port; module power and errors", "Serial of every optic, and empty ports"],
  ["Power meters", "Power shelves, PSUs, PDUs and branch circuit meters", "Input load per shelf or PSU, per PDU outlet and per breaker; matched by load and timing", "Which circuit and breaker each whip is on, and inputs with no load"],
  ["Label scans", "Parts with no electronics", "Barcode or QR scan of the rack, manifold, bus bar and cable cartridge labels", "Verification of passive parts that no protocol can report"],
];

const S = { meta: null, ov: null, view: "fleet", site: null, cluster: null, rack: null, data: null, sel: null, rtab: "elev", rawMethod: "redfish", rawDevice: "", net: "all", lstatus: "issues", explain: {}, scanResult: null, ff: { site: "", category: "", severity: "", status: "" }, chat: [] };

async function api(path, opts) {
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
const post = (path, body) => api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
const fmtTime = (ms) => new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const statusPill = (s) => `<span class="st ${s}"><span aria-hidden="true">${STATUS_ICON[s] ?? ""}</span> ${esc(STATUS_LABEL[s] ?? s)}</span>`;
const sevPill = (s) => `<span class="sev ${s}">${esc(s)}</span>`;
const meter = (n, d) => `<span class="meter" aria-hidden="true"><i style="width:${d ? (n / d) * 100 : 0}%"></i></span>${n.toLocaleString()} of ${d.toLocaleString()}`;
const deviceOfId = (id) => { const p = id.includes("|") ? id.split("|") : id.split("/"); return `${p[0]}/${p[1]}`; };
const worstSev = (list) => SEV_ORDER.find((s) => list.some((f) => f.severity === s)) ?? null;
const siteName = (code) => S.meta.sites.find((s) => s.code === code)?.name ?? code;

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 4500);
}
const tip = $("tip");
function showTip(html, x, y) {
  tip.innerHTML = html;
  tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.max(6, Math.min(innerWidth - w - 6, x + 12)) + "px";
  tip.style.top = Math.max(6, Math.min(innerHeight - h - 6, y + 12)) + "px";
}
const hideTip = () => (tip.hidden = true);

// ---------- fleet ----------
async function loadOverview() { S.ov = await api("/api/overview"); }

function renderFleet() {
  const t = S.ov.total;
  $("fleet-tiles").innerHTML = [
    ["Assets verified", t.verified, t.assets, `${t.mismatched} differ · ${t.missing} not found · ${t.unverified} not reachable · ${t.label_pending} labels to scan`],
    ["Network links verified", t.links_verified, t.links, `${t.links_mismatched} wrong far end or speed · ${t.links_down} down · ${t.links_via_fdb} matched by MAC`],
    ["Power inputs verified", t.power_verified, t.power_inputs, `${t.power_mismatched} on another circuit or with no load`],
  ].map(([h, n, d, sub]) => `<div class="card"><h2>${h}</h2><div class="big">${pct(n, d)}%</div><div class="bar"><i style="width:${pct(n, d)}%"></i></div><div class="hint">${n.toLocaleString()} of ${d.toLocaleString()} · ${sub}</div></div>`).join("")
    + `<div class="card"><h2>Open findings</h2><div class="big">${t.findings_open}</div><div class="hint">${t.findings_critical} critical · ${t.findings_major} major · ${t.findings_pending} fixed in the field, waiting for a collection</div><div style="margin-top:8px"><button type="button" class="secondary small" id="go-findings">See findings</button></div></div>`;
  $("go-findings").addEventListener("click", () => switchView("findings"));

  $("site-cards").innerHTML = S.ov.sites.map((s) => `
    <div class="card site-card" data-site="${s.code}">
      <div class="card-head"><h3>${esc(s.name)} · ${esc(s.code)}</h3><span class="hint">${esc(s.place)}, ${esc(s.country)}</span>
        <div class="acts"><button type="button" class="secondary small" data-collect-site="${s.code}">Collect site</button>
        <a class="button-link small" href="/api/assets.csv?site=${s.code}">Assets (CSV)</a><a class="button-link small" href="/api/links.csv?site=${s.code}">Cabling (CSV)</a></div></div>
      <p class="hint" style="margin-bottom:8px">As supplied, not verified here: ${s.facts.map(esc).join("; ")}.</p>
      <div class="scroll"><table class="clusters"><thead><tr><th>Cluster</th><th>Racks</th><th>Built by</th><th>Deployed</th><th>Assets verified</th><th>Links verified</th><th>Power</th><th class="num">Open findings</th><th>Collected</th></tr></thead><tbody>
      ${s.clusters.map((c) => {
        const last = Math.max(...c.racks.map((r) => r.collected_at));
        const crit = c.totals.findings_critical, maj = c.totals.findings_major;
        return `<tr class="link" tabindex="0" data-cluster="${c.id}" data-site="${s.code}"><td><b>${esc(c.id)}</b><div class="port">${esc(c.label)}</div></td><td>${c.racks.length}</td><td>${esc(c.builder)}</td><td>${esc(c.deployed)}</td>
          <td>${meter(c.totals.verified, c.totals.assets)}</td><td>${meter(c.totals.links_verified, c.totals.links)}</td><td>${meter(c.totals.power_verified, c.totals.power_inputs)}</td>
          <td class="num">${c.totals.findings_open ? `${c.totals.findings_open}${crit ? ` · ${crit} ${sevPill("critical")}` : ""}${maj ? ` · ${maj} ${sevPill("major")}` : ""}` : "none"}</td><td class="collected">${esc(fmtTime(last))}</td></tr>`;
      }).join("")}</tbody></table></div>
    </div>`).join("");
  document.querySelectorAll("tr[data-cluster]").forEach((tr) => {
    const go = () => openCluster(tr.dataset.site, tr.dataset.cluster);
    tr.addEventListener("click", go);
    tr.addEventListener("keydown", (e) => e.key === "Enter" && go());
  });
  document.querySelectorAll("[data-collect-site]").forEach((b) => b.addEventListener("click", () => collect({ site: b.dataset.collectSite }, b)));
  $("methods").innerHTML = METHODS_TABLE.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("");
}

async function collect(scope, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await post("/api/collect", scope);
    toast(`Collected ${r.collected} rack${r.collected === 1 ? "" : "s"} at ${new Date(r.at).toLocaleTimeString([], { timeStyle: "short" })}. Fixes reported in the field are now checked.`);
    S.explain = {};
    await refresh();
  } catch (err) { toast(err.message); }
  if (btn) btn.disabled = false;
}

async function refresh() {
  await loadOverview();
  if (S.view === "fleet") renderFleet();
  if (S.view === "racks") { await loadRack(S.rack, true); renderRacks(); }
  if (S.view === "findings") await renderFindingsView();
}

// ---------- racks ----------
function openCluster(site, cluster) { S.site = site; S.cluster = cluster; S.rack = null; S.sel = null; switchView("racks"); }

async function loadRack(key, force) {
  if (!key) return;
  if (!force && S.data?.rack.key === key) return;
  S.data = await api(`/api/rack?key=${encodeURIComponent(key)}`);
}

async function renderRacks() {
  if (!S.site) S.site = S.meta.sites[0].code;
  const site = S.ov.sites.find((s) => s.code === S.site);
  if (!S.cluster || !site.clusters.some((c) => c.id === S.cluster)) S.cluster = site.clusters[site.clusters.length - 1].id;
  const cl = site.clusters.find((c) => c.id === S.cluster);
  $("site-pick").innerHTML = S.ov.sites.map((s) => `<button type="button" data-site="${s.code}" aria-pressed="${s.code === S.site}">${esc(s.name)} · ${s.code}</button>`).join("");
  $("site-pick").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { S.site = b.dataset.site; S.cluster = null; S.rack = null; S.sel = null; renderRacks(); }));
  $("cluster-pick").innerHTML = site.clusters.map((c) => `<button type="button" data-cluster="${c.id}" aria-pressed="${c.id === S.cluster}">${esc(c.id)} · ${esc(c.label)} · ${esc(c.builder)}</button>`).join("");
  $("cluster-pick").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { S.cluster = b.dataset.cluster; S.rack = null; S.sel = null; renderRacks(); }));
  $("site-facts").innerHTML = `${esc(cl.hall)} · ${cl.racks.length} racks · last rack in service ${esc(cl.deployed)}`;
  if (!S.rack || !cl.racks.some((r) => r.key === S.rack)) {
    const worst = [...cl.racks].sort((a, b) => (b.findings.critical * 100 + b.findings.major * 10 + b.findings.open) - (a.findings.critical * 100 + a.findings.major * 10 + a.findings.open))[0];
    S.rack = worst.key;
  }
  $("wall").innerHTML = cl.racks.map((r) => {
    const sev = r.findings.critical ? "critical" : r.findings.major ? "major" : r.findings.open ? "minor" : r.findings.pending ? "info" : "";
    const v = r.coverage;
    return `<button type="button" class="tile ${sev}" data-key="${r.key}" aria-pressed="${r.key === S.rack}" aria-label="${esc(`${r.id}, ${r.findings.open} open findings, ${v.verified} of ${v.assets} assets verified`)}"><b>${esc(r.id)}</b>
      <span class="n">${r.findings.open ? `${r.findings.open} open${r.findings.critical ? `, ${r.findings.critical} critical` : ""}` : r.findings.pending ? `${r.findings.pending} awaiting collection` : "✓ all verified"}</span>
      <span class="n">${pct(v.verified, v.assets)}% assets · ${pct(v.links_verified, v.links)}% links</span></button>`;
  }).join("");
  $("wall").querySelectorAll(".tile").forEach((t) => t.addEventListener("click", () => { S.rack = t.dataset.key; S.sel = null; S.scanResult = null; renderRacks(); }));
  $("wall-legend").innerHTML = `<span><i style="background:var(--bad-edge)"></i>critical</span><span><i style="background:var(--unr-edge)"></i>major</span><span><i style="background:var(--mis-edge)"></i>minor</span><span><i style="background:var(--ok-edge)"></i>all verified</span>`;
  $("collect-cluster").onclick = (e) => collect({ cluster: S.cluster }, e.currentTarget);
  const key = S.rack;
  if (S.data?.rack.key !== key) $("detail").innerHTML = `<div class="empty">Loading ${esc(key)}…</div>`;
  try { await loadRack(key); } catch (err) { $("detail").innerHTML = `<div class="empty">${esc(err.message)}</div>`; return; }
  if (S.rack !== key) return;
  drawDetail();
}

function deviceFindings(findings) {
  const m = new Map();
  for (const f of findings) {
    if (f.status === "acknowledged") continue;
    const d = deviceOfId(f.subject);
    m.set(d, [...(m.get(d) ?? []), f]);
  }
  return m;
}

function drawDetail() {
  const d = S.data, r = d.rack;
  const assets = d.assets, byId = new Map(assets.map((a) => [a.id, a]));
  if (!S.sel || !byId.has(S.sel)) {
    const f = d.findings.find((x) => x.status !== "acknowledged");
    S.sel = f ? (byId.has(f.subject) ? f.subject : deviceOfId(f.subject)) : assets.find((a) => a.kind === "device").id;
    if (!byId.has(S.sel)) S.sel = assets.find((a) => a.kind === "device").id;
  }
  const open = d.findings.filter((f) => f.status !== "acknowledged");
  const c = r.coverage;
  const tabs = [["elev", "Elevation", 0], ["cabling", "Cabling", open.filter((f) => f.category === "cabling").length], ["power", "Power", open.filter((f) => f.category === "power").length], ["findings", "Findings", open.length], ["raw", "Raw output", 0]];
  const ex = S.explain[`${r.key}|${r.collected_at}|${open.length}`];
  $("detail").innerHTML = `
    <div class="card-head"><h2>${esc(r.key)} · ${esc(r.label)}</h2><span class="chip">${esc(r.builder)}</span><span class="chip">${esc(r.row)}</span>
      <span class="collected">Collected ${esc(fmtTime(r.collected_at))}</span>
      <button type="button" class="small" id="collect-rack" style="margin-left:auto">Collect now</button></div>
    <div class="cov">
      <span class="chip">Assets ${c.verified} of ${c.assets} verified</span>
      <span class="chip">Links ${c.links_verified} of ${c.links}</span>
      <span class="chip">Power inputs ${c.power_verified} of ${c.power_inputs}</span>
      ${c.nvlink_expected ? `<span class="chip">NVLink ${c.nvlink_up} of ${c.nvlink_expected} up</span>` : ""}
      ${c.label_pending ? `<span class="chip">${c.label_pending} label${c.label_pending === 1 ? "" : "s"} to scan</span>` : ""}
      <a class="button-link small" style="margin-left:0" href="/api/assets.csv?rack=${r.key}">Assets (CSV)</a><a class="button-link small" style="margin-left:0" href="/api/links.csv?rack=${r.key}">Cabling (CSV)</a>
    </div>
    <details class="swbase"><summary>Target software and firmware: DGX OS ${esc(r.software.dgx_os)}, firmware release ${esc(r.software.firmware_release)}</summary>
      <div class="kv">${[["DGX OS / BaseOS", `${r.software.dgx_os} / ${r.software.base_os}`], ["Ubuntu", r.software.ubuntu], ["Kernel", r.software.kernel], ["GPU driver", r.software.gpu_driver], ["CUDA", r.software.cuda], ["DOCA-OFED", r.software.doca_ofed], ["NCCL", r.software.nccl], ["DCGM", r.software.dcgm], ["NVSM", r.software.nvsm], ["Firmware release", r.software.firmware_release]].map(([k, v]) => `<span>${esc(k)}</span><span class="mono">${esc(v)}</span>`).join("")}</div>
      <p class="hint">From NVIDIA's DGX OS 8.1.1 release notes (Dec 3, 2026), applied as one recipe through Mission Control or Base Command Manager. A collection compares device firmware with the cluster baseline; host software versions are not collected in this prototype.</p></details>
    <div class="explain" id="explain"><div class="row"><b>What the collection found</b><span class="chip" id="explain-src">${ex ? (ex.source === "llm" ? "Workers AI, every number and name checked" : "Written in code") : "…"}</span></div><p id="explain-text">${ex ? esc(ex.text) : "Writing the note…"}</p></div>
    <div class="rtabs" role="tablist" aria-label="Rack views">${tabs.map(([k, l, n]) => `<button type="button" role="tab" data-rtab="${k}" aria-selected="${S.rtab === k}">${l}${n ? `<span class="count">${n}</span>` : ""}</button>`).join("")}</div>
    <div id="rbody"></div>`;
  $("collect-rack").addEventListener("click", (e) => collect({ rack: r.key }, e.currentTarget));
  document.querySelectorAll("[data-rtab]").forEach((b) => b.addEventListener("click", () => { S.rtab = b.dataset.rtab; drawDetail(); }));
  if (!ex) loadExplain(r.key, `${r.key}|${r.collected_at}|${open.length}`);
  const body = $("rbody");
  if (S.rtab === "elev") body.innerHTML = elevationHtml(d, byId);
  if (S.rtab === "cabling") body.innerHTML = cablingHtml(d);
  if (S.rtab === "power") body.innerHTML = powerHtml(d);
  if (S.rtab === "findings") body.innerHTML = d.findings.length ? d.findings.map((f) => findingHtml(f, { inRack: true })).join("") : `<div class="empty">No findings: everything the collection saw matches the DCIM.</div>`;
  if (S.rtab === "raw") body.innerHTML = rawBarHtml(d);
  wireDetail(byId);
  if (S.rtab === "raw") loadRaw();
}

async function loadExplain(key, sig) {
  try {
    const e = await post("/api/explain", { rack: key });
    S.explain[sig] = e;
    if (S.data?.rack.key === key && $("explain-text")) {
      $("explain-text").textContent = e.text;
      $("explain-src").textContent = e.source === "llm" ? "Workers AI, every number and name checked" : "Written in code";
    }
  } catch (err) { if ($("explain-text")) $("explain-text").textContent = err.message; }
}

function elevationHtml(d, byId) {
  const r = d.rack, assets = d.assets;
  const sel = byId.get(S.sel);
  const device = sel.kind === "component" ? byId.get(sel.parent) : sel;
  const issues = deviceFindings(d.findings);
  const devs = assets.filter((a) => a.kind === "device");
  const placed = devs.filter((x) => x.u), rear = devs.filter((x) => !x.u);
  const devHtml = (x, pos) => {
    const fs = issues.get(x.id) ?? [];
    const w = worstSev(fs);
    const style = pos ? `top:${(r.rackU - (x.u + x.h - 1)) * UH + 1}px;height:${x.h * UH - 2}px;` : "";
    const tipText = `${x.u ? `U${x.u}${x.h > 1 ? `-U${x.u + x.h - 1}` : ""} ` : ""}${x.name}\nDCIM serial ${x.dcim_serial}\nCollected ${x.observed_serial ?? "nothing"} via ${x.via}${fs.length ? `\n${fs.length} finding${fs.length === 1 ? "" : "s"}: ${fs.map((f) => f.title).join("; ")}` : ""}`;
    return `<div class="dev s-${x.status} ${x.id === device.id ? "sel" : ""}" role="button" tabindex="0" data-sel="${esc(x.id)}" style="${style}" title="${esc(tipText)}"><span class="nm">${w ? `<b class="flag sev ${w}">${fs.length}</b>` : ""}${esc(x.name)}</span><span class="sn">${x.status === "verified" ? "" : `${esc(STATUS_ICON[x.status])} `}${esc(x.dcim_serial)}</span></div>`;
  };
  const ulabels = [];
  for (let u = 1; u <= r.rackU; u++) if (u === 1 || u % 4 === 0) ulabels.push(`<div class="u" style="top:${(r.rackU - u) * UH + 2}px">${u}</div>`);
  const rackAsset = assets.find((a) => a.kind === "rack");
  const parts = assets.filter((a) => a.parent === device.id);
  const devLinks = d.links.filter((l) => l.device === device.id);
  const devFindings = d.findings.filter((f) => deviceOfId(f.subject) === device.id || f.subject === device.id);
  const fwDiff = sel.kind === "device" && sel.firmware_observed && sel.firmware_dcim && sel.firmware_observed !== sel.firmware_dcim;
  const serialDiff = sel.observed_serial && sel.observed_serial !== sel.dcim_serial;
  const res = S.scanResult;
  return `
    <div class="detail-grid">
      <div class="elevwrap">
        <div class="rackrow ${sel.id === rackAsset.id ? "sel" : ""}" role="button" tabindex="0" data-sel="${esc(rackAsset.id)}"><b>Rack ${esc(r.id)} · ${r.rackU}U · ${r.kw} kW</b>${statusPill(rackAsset.status)}</div>
        <div class="elev" aria-label="Front elevation, ${r.rackU} rack units, colored by what the collection saw"><div class="frame" style="height:${r.rackU * UH}px">${ulabels.join("")}${placed.map((x) => devHtml(x, true)).join("")}</div></div>
        <h2 class="sub">Rear and 0U</h2>
        <div class="rearlist">${rear.map((x) => devHtml(x, false)).join("")}</div>
        <div class="legend" style="margin:10px 0 0">${["verified", "mismatch", "missing", "unreachable", "label_pending"].map((s) => statusPill(s)).join("")}</div>
        <p class="hint" style="margin-top:6px">${esc(r.illustrative)}</p>
      </div>
      <div class="side">
        <div class="selcard">
          <div class="selhead"><b>${esc(sel.name)}</b> <span class="hint">${esc(sel.kind === "rack" ? "rack" : sel.kind === "component" ? `in ${device.name}` : sel.u ? `U${sel.u}${sel.h > 1 ? `-U${sel.u + sel.h - 1}` : ""}` : "rear or 0U")} · ${esc(sel.model)}</span> ${statusPill(sel.status)}</div>
          <div class="kv">
            <span>DCIM serial</span><span class="mono">${esc(sel.dcim_serial)}</span>
            <span>Collected</span><span class="mono ${serialDiff ? "bad" : ""}" style="${serialDiff ? "color:var(--warn);font-weight:700" : ""}">${esc(sel.observed_serial ?? (sel.status === "label_pending" ? "no scan yet" : sel.status === "unreachable" ? "no answer" : "not present"))}</span>
            <span>Seen by</span><span>${esc(sel.via)}</span>
            ${sel.port ? `<span>Installed in</span><span>${esc(sel.port)}</span>` : ""}
            ${sel.kind === "device" && sel.firmware_dcim ? `<span>Firmware</span><span class="mono" style="${fwDiff ? "color:var(--warn);font-weight:700" : ""}">${esc(sel.firmware_observed ?? "not read")}${fwDiff ? ` (baseline ${esc(sel.firmware_dcim)})` : ""}</span>` : ""}
            ${sel.mac ? `<span>BMC MAC</span><span class="mono">${esc(sel.mac)}</span>` : ""}
            <span>Asset tag</span><span class="mono">${esc(sel.asset_tag || "none (parts have no tag)")}</span>
            <span>PO</span><span class="mono">${esc(sel.po_number)} line ${sel.po_line}</span>
            <span>Shipment</span><span class="mono">${esc(sel.shipment_id)}</span>
          </div>
        </div>
        ${scanFormHtml(sel)}
        ${res ? scanResultHtml(res) : ""}
        ${devFindings.length ? `<h2 class="sub">Findings on ${esc(device.name)}</h2>${devFindings.map((f) => findingHtml(f, { inRack: true })).join("")}` : ""}
        ${parts.length ? `<h2 class="sub">Parts in ${esc(device.name)} (${parts.length})</h2>
        <div class="scroll"><table class="parts"><thead><tr><th>Part</th><th>DCIM serial</th><th>Collected</th><th>Status</th></tr></thead><tbody>${parts.map((p) => `<tr class="link ${p.id === sel.id ? "selrow" : ""}" tabindex="0" data-sel="${esc(p.id)}"><td>${esc(p.name)}<div class="port">${esc(p.model)}${p.port ? ` · ${esc(p.port)}` : ""}</div></td><td class="mono">${esc(p.dcim_serial)}</td><td class="mono">${esc(p.observed_serial ?? "–")}</td><td>${statusPill(p.status)}</td></tr>`).join("")}</tbody></table></div>` : ""}
        ${devLinks.length ? `<h2 class="sub">Cables from ${esc(device.name)} (${devLinks.length})</h2>
        <div class="scroll"><table class="links"><thead><tr><th>Port</th><th>DCIM far end</th><th>Seen</th><th>Status</th></tr></thead><tbody>${devLinks.map((l) => `<tr class="${l.status === "verified" ? "" : "bad-row"}"><td>${esc(l.port)}<div class="port">${esc(NET_LABEL[l.net])}${l.gbps ? ` · ${l.gbps}G` : ""}</div></td><td class="mono">${esc(l.dcim_far)}</td><td class="mono">${esc(l.observed_far ?? "nothing")}${l.observed_gbps && l.gbps && l.observed_gbps < l.gbps ? ` at ${l.observed_gbps}G` : ""}<div class="port">${esc(l.via)}</div></td><td>${statusPill(l.status)}</td></tr>`).join("")}</tbody></table></div>` : ""}
      </div>
    </div>`;
}

function scanFormHtml(sel) {
  return `<form id="scan-form" class="scan" autocomplete="off">
    <label for="scan-input">Scan or type a label (serial or asset tag). It is looked up in this rack, then at this site.</label>
    <div class="scanrow"><input id="scan-input" type="text" autocapitalize="characters" spellcheck="false" placeholder="Point a scanner here, or type" /><button type="submit">Enter Scanned Label</button></div>
    <details class="demo" ${S.demoOpen ? "open" : ""}><summary>Demo: simulate a scan (no label needed)</summary>
      <div class="demo-actions">
        <button type="button" class="secondary small" data-demo="this">${sel.status === "label_pending" ? "Scan this label" : `This ${sel.kind === "component" ? "part" : sel.kind}'s label`}</button>
        <button type="button" class="secondary small" data-demo="other">A label from another rack</button>
        ${sel.observed_serial && sel.observed_serial !== sel.dcim_serial ? `<button type="button" class="secondary small" data-demo="phys">The label actually on it</button>` : ""}
        <button type="button" class="secondary small" data-demo="unknown">An unknown label</button>
      </div><p class="hint">Scans verify the parts no protocol can report: the rack, manifold, bus bar and cable cartridges. A scan of anything else is matched and reported, but its serial is verified by its collector.</p></details>
  </form>`;
}

function scanResultHtml(res) {
  const a = res.asset;
  const msg = {
    rack: a ? (res.recorded ? `Label scan recorded for ${a.name}. ${a.status === "verified" ? "It is verified." : ""}` : `Matches ${a.name}${a.u ? ` at U${a.u}` : ""}. ${a.label_only ? "Already scanned." : `Its serial is verified by ${a.via}, so the scan only confirms the label.`}`) : "",
    site: a ? `This label belongs to ${a.name} in rack ${res.rack_of_asset}. If it is physically here, it is in the wrong rack.` : "",
    observed: a ? `Not in the DCIM, but the last collection saw this serial on ${a.name}: the part was replaced and the DCIM still has ${a.dcim_serial}. Update the DCIM from its finding.` : "",
    unknown: `${res.value} is not in the DCIM at this site and no collection has seen it. Check the label and the part, then add it to the DCIM or replace the label.`,
  }[res.where];
  const cls = res.where === "rack" ? "ok" : res.where === "unknown" ? "bad" : "warn";
  return `<div class="scan-result ${cls}" role="status"><span class="ic" aria-hidden="true">${{ ok: "✓", warn: "!", bad: "✗" }[cls]}</span><div><div><span class="mono">${esc(res.value)}</span>: ${esc(msg)}</div>
    ${res.where === "site" ? `<div class="actions"><button type="button" class="secondary small" data-goto="${esc(res.rack_of_asset)}|${esc(a.id)}">Show it in ${esc(res.rack_of_asset)}</button></div>` : ""}</div></div>`;
}

function cablingHtml(d) {
  const nets = ["all", "compute", "storage", "inband", "oob", "uplink"];
  const list = d.links.filter((l) => l.net !== "power").filter((l) => S.net === "all" || l.net === S.net || (S.net === "oob" && l.net === "nvmgmt")).filter((l) => S.lstatus === "all" || l.status !== "verified" || (l.via === "FDB" && S.lstatus === "issues"));
  const all = d.links.filter((l) => l.net !== "power");
  const extra = d.extra_neighbors;
  return `<div class="rawbar">
      <label>Network <select id="net-pick">${nets.map((n) => `<option value="${n}" ${S.net === n ? "selected" : ""}>${n === "all" ? "All networks" : esc(NET_LABEL[n])}</option>`).join("")}</select></label>
      <label>Show <select id="lstatus-pick"><option value="issues" ${S.lstatus === "issues" ? "selected" : ""}>Not verified, or matched by MAC</option><option value="all" ${S.lstatus === "all" ? "selected" : ""}>Every cable</option></select></label>
      <span class="hint">${all.filter((l) => l.status === "verified").length} of ${all.length} cables verified · ${all.filter((l) => l.via === "FDB").length} matched by MAC (no LLDP)</span>
    </div>
    ${extra.length ? `<div class="scan-result bad"><span class="ic">!</span><div>Not in the DCIM: ${extra.map((n) => `<span class="mono">${esc(n.name)}</span> (MAC <span class="mono">${esc(n.mac)}</span>) on ${esc(n.port)}`).join("; ")}.</div></div>` : ""}
    ${list.length ? `<div class="scroll"><table class="links"><thead><tr><th>Device</th><th>Port</th><th>Network</th><th>Medium</th><th>DCIM far end</th><th>Seen</th><th>Seen by</th><th>Status</th></tr></thead><tbody>${list.slice(0, 400).map((l) => `<tr class="link ${l.status === "verified" ? "" : "bad-row"}" tabindex="0" data-sel="${esc(l.device)}"><td>${esc(l.device_name)}</td><td>${esc(l.port)}</td><td>${esc(NET_LABEL[l.net])}${l.gbps ? ` · ${l.gbps}G` : ""}</td><td>${esc(l.medium)}</td><td class="mono">${esc(l.dcim_far)}</td><td class="mono">${esc(l.observed_far ?? "nothing")}${l.observed_gbps && l.gbps && l.observed_gbps < l.gbps ? ` at ${l.observed_gbps}G` : ""}</td><td>${esc(l.via)}</td><td>${statusPill(l.status)}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">Every cable in this view matches the DCIM.</div>`}
    <p class="hint" style="margin-top:8px">Compute links come from fabric discovery against the planned rail-optimized topology; management, storage and in-band links from switch LLDP, with the FDB and ARP tables used for any device that sends no LLDP.</p>`;
}

function powerHtml(d) {
  const p = d.links.filter((l) => l.net === "power");
  const circuits = new Map();
  for (const l of p) {
    const node = l.dcim_far.replace(/ (CB-\d+|Outlet \d+)$/, "");
    const c = circuits.get(node) ?? { planned: 0, seen: 0, n: 0 };
    c.planned += l.kw ?? 0; c.n++;
    circuits.set(node, c);
    if (l.observed_far) {
      const seenNode = l.observed_far.replace(/ (CB-\d+|Outlet \d+)$/, "");
      const s = circuits.get(seenNode) ?? { planned: 0, seen: 0, n: 0 };
      s.seen += l.observed_kw ?? 0;
      circuits.set(seenNode, s);
    }
  }
  const r1 = (n) => Math.round(n * 10) / 10;
  return `<div class="circuits">${[...circuits].map(([k, c]) => `<div class="c"><b>${esc(k)}</b>${c.n ? `${c.n} input${c.n === 1 ? "" : "s"} in the DCIM · ` : "Not in the DCIM for this rack · "}planned ${r1(c.planned)} kW, metered ${r1(c.seen)} kW${Math.abs(c.planned - c.seen) > 0.05 ? ` <span class="st mismatch">differs</span>` : ""}</div>`).join("")}</div>
    <div class="scroll"><table class="links"><thead><tr><th>Device</th><th>Input</th><th>DCIM circuit or outlet</th><th>Seen on</th><th class="num">kW planned</th><th class="num">kW seen</th><th>Seen by</th><th>Status</th></tr></thead><tbody>${p.map((l) => `<tr class="link ${l.status === "verified" ? "" : "bad-row"}" tabindex="0" data-sel="${esc(l.device)}"><td>${esc(l.device_name)}</td><td>${esc(l.port)}</td><td class="mono">${esc(l.dcim_far)}</td><td class="mono">${esc(l.observed_far ?? "nothing")}</td><td class="num">${l.kw ?? ""}</td><td class="num">${l.observed_kw ?? "–"}</td><td>${esc(l.via)}</td><td>${statusPill(l.status)}</td></tr>`).join("")}</tbody></table></div>
    <p class="hint" style="margin-top:8px">Each input's load, read from the shelf or PSU, is matched with the PDU outlet or branch circuit meter that shows the same load. A whip on another breaker shows up as load where the DCIM has none. Loads are mock values.</p>`;
}

function rawBarHtml(d) {
  const devs = d.assets.filter((a) => a.kind === "device");
  return `<div class="rawbar">
    <label>Method <select id="raw-method">${S.meta.methods.map((m) => `<option value="${m}" ${S.rawMethod === m ? "selected" : ""}>${esc(METHOD_LABEL[m])}</option>`).join("")}</select></label>
    <label>Device <select id="raw-device"><option value="">Whole rack</option>${devs.map((x) => `<option value="${esc(x.device_key)}" ${S.rawDevice === x.device_key ? "selected" : ""}>${esc(x.device_key)} · ${esc(x.name)}</option>`).join("")}</select></label>
    <button type="button" class="secondary small" id="raw-copy">Copy</button>
  </div><pre class="raw" id="raw-out" tabindex="0">Loading…</pre>
  <p class="hint" style="margin-top:6px">Shaped like the real tools' output and generated from mock data; the reconciliation reads the same data, structured.</p>`;
}

async function loadRaw() {
  const key = S.data.rack.key;
  try {
    const res = await fetch(`/api/raw?rack=${encodeURIComponent(key)}&method=${S.rawMethod}${S.rawDevice ? `&device=${encodeURIComponent(S.rawDevice)}` : ""}`);
    const t = await res.text();
    if ($("raw-out") && S.data.rack.key === key) $("raw-out").textContent = res.ok ? t : JSON.parse(t).error;
  } catch (err) { if ($("raw-out")) $("raw-out").textContent = String(err.message || err); }
}

/** Where a finding's evidence is in the raw output. */
function evidenceOf(f) {
  const devKey = deviceOfId(f.subject).split("/")[1];
  if (f.type === "nvlink_down") return ["nvos", ""];
  if (f.category === "power") return ["power", ""];
  if (f.category === "label") return ["labels", ""];
  if (f.category === "cabling") {
    const l = S.data?.links.find((x) => x.id === f.subject);
    return [l && l.net === "compute" ? "fabric" : "lldp", f.type === "unexpected_neighbor" || f.type === "no_lldp" ? "" : devKey];
  }
  if (/OPT-/.test(f.subject)) return ["host", devKey];
  if (/\/(ST\d+|CC\d+)/.test(f.subject)) return ["nvos", devKey.startsWith("CC") ? "" : devKey];
  return ["redfish", devKey];
}

function findingHtml(f, opts = {}) {
  const pending = f.status === "pending_verification", ack = f.status === "acknowledged";
  const acts = f.fault_id && !pending && !ack ? f.resolutions.map((k) => k === "scan" ? `<button type="button" class="secondary small" data-scanfor="${esc(f.subject)}" data-rack="${esc(f.rack_key)}">Scan the label</button>` : `<button type="button" class="${k === "field_fix" ? "" : "secondary"} small" data-resolve="${esc(f.fault_id)}" data-kind="${k}">${esc(RES_LABEL[k])}</button>`).join("") : "";
  return `<div class="finding ${f.status}">
    <div class="fh">${sevPill(f.severity)}<b>${esc(f.title)}</b><span class="chip">${esc(f.category)}</span>${!opts.inRack ? `<span class="chip">${esc(f.rack_key)}${f.u ? ` U${f.u}` : ""}</span>` : f.u ? `<span class="chip">U${f.u}</span>` : ""}
      ${pending ? `<span class="st mismatch">fixed in the field, waiting for a collection</span>` : ""}${ack ? `<span class="st label_pending">acknowledged</span>` : ""}</div>
    <div class="ev"><span>DCIM</span><span>${esc(f.expected)}</span><span>Collected</span><span>${esc(f.observed)}</span><span>Seen by</span><span>${esc(f.method)}</span><span>Fix</span><span>${esc(f.fix)}</span></div>
    <div class="acts">${acts}
      <button type="button" class="secondary small" data-wo="${esc(f.id)}">Draft work order</button>
      ${opts.inRack ? `<button type="button" class="linklike" data-evidence="${esc(f.id)}">Raw evidence</button>` : `<button type="button" class="linklike" data-goto="${esc(f.rack_key)}|${esc(f.subject.includes("|") ? deviceOfId(f.subject) : f.subject)}">Show in rack</button>`}
      ${(pending || ack) && f.fault_id ? `<button type="button" class="linklike" data-reopen="${esc(f.fault_id)}">Reopen</button>` : ""}
    </div></div>`;
}

function wireFindingActions(root) {
  root.querySelectorAll("[data-resolve]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      const r = await post("/api/resolve", { fault_id: b.dataset.resolve, kind: b.dataset.kind });
      toast(r.pending ? "Marked fixed in the field. The next collection checks it; press Collect now to run one." : b.dataset.kind === "update_dcim" ? "The DCIM now matches what was collected." : "Acknowledged.");
      await refresh();
    } catch (err) { toast(err.message); b.disabled = false; }
  }));
  root.querySelectorAll("[data-reopen]").forEach((b) => b.addEventListener("click", async () => {
    try { await post("/api/resolve", { fault_id: b.dataset.reopen, reopen: true }); await refresh(); } catch (err) { toast(err.message); }
  }));
  root.querySelectorAll("[data-wo]").forEach((b) => b.addEventListener("click", () => openWorkOrder(b.dataset.wo, b)));
  root.querySelectorAll("[data-goto]").forEach((b) => b.addEventListener("click", () => { const [rack, sel] = b.dataset.goto.split("|"); openRack(rack, sel); }));
  root.querySelectorAll("[data-scanfor]").forEach((b) => b.addEventListener("click", () => openRack(b.dataset.rack, b.dataset.scanfor, { demo: true, focus: true })));
  root.querySelectorAll("[data-evidence]").forEach((b) => b.addEventListener("click", () => {
    const f = S.data.findings.find((x) => x.id === b.dataset.evidence);
    [S.rawMethod, S.rawDevice] = evidenceOf(f);
    S.rtab = "raw";
    drawDetail();
  }));
}

async function openWorkOrder(id, btn) {
  if (btn) btn.disabled = true;
  try {
    const { work_order: w } = await post("/api/workorder", { finding_id: id });
    $("wo-title").textContent = w.title;
    $("wo-source").textContent = w.source === "llm" ? "First paragraph by Workers AI, checked; the rest from code" : "Written in code";
    $("wo-text").textContent = w.text;
    $("wo-dialog").showModal();
  } catch (err) { toast(err.message); }
  if (btn) btn.disabled = false;
}
$("wo-close").addEventListener("click", () => $("wo-dialog").close());
$("wo-copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(`${$("wo-title").textContent}\n\n${$("wo-text").textContent}`); toast("Copied."); } catch { toast("Copy is blocked here; select the text instead."); }
});

function wireDetail(byId) {
  const root = $("detail");
  root.querySelectorAll("[data-sel]").forEach((el) => {
    const go = () => { S.sel = el.dataset.sel; S.scanResult = null; if (S.rtab !== "elev") S.rtab = "elev"; drawDetail(); };
    el.addEventListener("click", go);
    el.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), go()));
  });
  wireFindingActions(root);
  $("net-pick")?.addEventListener("change", (e) => { S.net = e.target.value; drawDetail(); });
  $("lstatus-pick")?.addEventListener("change", (e) => { S.lstatus = e.target.value; drawDetail(); });
  $("raw-method")?.addEventListener("change", (e) => { S.rawMethod = e.target.value; loadRaw(); });
  $("raw-device")?.addEventListener("change", (e) => { S.rawDevice = e.target.value; loadRaw(); });
  $("raw-copy")?.addEventListener("click", async () => { try { await navigator.clipboard.writeText($("raw-out").textContent); toast("Copied."); } catch { toast("Copy is blocked here; select the text instead."); } });
  const form = $("scan-form");
  if (form) {
    form.addEventListener("submit", (e) => { e.preventDefault(); const v = $("scan-input").value.trim(); if (v) doScan(v); });
    form.querySelector("details")?.addEventListener("toggle", (e) => (S.demoOpen = e.target.open));
    form.querySelectorAll("[data-demo]").forEach((b) => b.addEventListener("click", () => demoScan(b.dataset.demo, byId.get(S.sel))));
  }
  if (S.focusScan) { S.focusScan = false; $("scan-input")?.focus(); }
}

async function doScan(value) {
  const key = S.data.rack.key;
  try {
    const r = await post("/api/scan", { rack: key, value });
    S.scanResult = { ...r, value: value.trim().toUpperCase(), recorded: r.was === "label_pending" };
    if (r.where === "rack" && r.asset) S.sel = r.asset.id;
    await loadOverview();
    await loadRack(key, true);
    renderRacks();
  } catch (err) { toast(err.message); }
}

async function demoScan(kind, sel) {
  if (kind === "this") return doScan(sel.dcim_serial);
  if (kind === "phys") return doScan(sel.observed_serial);
  if (kind === "unknown") return doScan(`ZZ${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`);
  const site = S.ov.sites.find((s) => s.code === S.data.rack.site);
  const other = site.clusters.flatMap((c) => c.racks).find((r) => r.key !== S.data.rack.key);
  const od = await api(`/api/rack?key=${other.key}`);
  return doScan(od.assets.find((a) => a.kind === "device").dcim_serial);
}

// ---------- findings view ----------
async function renderFindingsView() {
  const f = S.ff;
  const sel = (id, label, opts, val) => `<label>${label} <select id="${id}">${opts.map(([v, l]) => `<option value="${v}" ${val === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`;
  $("f-filters").innerHTML = [
    sel("ff-site", "Site", [["", "All sites"], ...S.meta.sites.map((s) => [s.code, `${s.name} · ${s.code}`])], f.site),
    sel("ff-category", "Category", [["", "All"], ["inventory", "Inventory"], ["cabling", "Cabling"], ["power", "Power"], ["label", "Label"]], f.category),
    sel("ff-severity", "Severity", [["", "All"], ...SEV_ORDER.map((s) => [s, s])], f.severity),
    sel("ff-status", "Status", [["", "Open and waiting"], ["open", "Open"], ["pending_verification", "Waiting for a collection"], ["acknowledged", "Acknowledged"], ["all", "All"]], f.status),
  ].join("");
  for (const k of ["site", "category", "severity", "status"]) $(`ff-${k}`).addEventListener("change", (e) => { S.ff[k] = e.target.value; renderFindingsView(); });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  $("f-csv").href = `/api/findings.csv${f.site ? `?site=${f.site}` : ""}`;
  $("f-list").innerHTML = `<div class="empty">Loading…</div>`;
  const d = await api(`/api/findings${qs ? `?${qs}` : ""}`);
  $("f-count").textContent = `${d.count} finding${d.count === 1 ? "" : "s"}`;
  $("f-list").innerHTML = d.findings.length ? d.findings.map((x) => findingHtml(x)).join("") : `<div class="empty">No findings match.</div>`;
  wireFindingActions($("f-list"));
}

// ---------- ask ----------
const EXAMPLES = ["How is the fleet doing?", "What is wrong with power in Madison?", "Which links are down in MAD01-C2-R02?", "Critical findings at Ward County", "Show NAR01-C3-R01", "What label scans are missing?"];
$("ask-examples").innerHTML = EXAMPLES.map((q) => `<button type="button" class="secondary small" data-q="${esc(q)}">${esc(q)}</button>`).join("");
$("ask-examples").querySelectorAll("[data-q]").forEach((b) => b.addEventListener("click", () => ask(b.dataset.q)));
$("ask-form").addEventListener("submit", (e) => { e.preventDefault(); const q = $("ask-input").value.trim(); if (q) ask(q); });
async function ask(q) {
  $("ask-input").value = "";
  S.chat.unshift({ q, a: null });
  drawChat();
  try {
    const r = await post("/api/chat", { question: q });
    S.chat[S.chat.findIndex((x) => x.q === q && !x.a)] = { q, a: r };
  } catch (err) {
    S.chat[S.chat.findIndex((x) => x.q === q && !x.a)] = { q, a: { answer: err.message, error: true } };
  }
  drawChat();
}
function drawChat() {
  $("ask-log").innerHTML = S.chat.map(({ q, a }) => `<div class="qa"><div class="q">${esc(q)}</div>${a ? `<div class="a">${esc(a.answer)}</div>${a.query ? `<div class="hint">Query: <span class="mono">${esc(a.query.tool)}(${esc(Object.entries(a.query.args).map(([k, v]) => `${k}=${v}`).join(", "))})</span>, chosen by ${a.routed_by === "llm" ? "Workers AI" : "keyword rules"} · answer ${a.source === "llm" ? "by Workers AI, checked against the result" : "written in code"}</div>` : ""}` : `<div class="hint">Working…</div>`}</div>`).join("");
}

// ---------- views ----------
function switchView(v) {
  S.view = v;
  for (const k of ["fleet", "racks", "findings", "ask"]) {
    $(`view-${k}`).hidden = k !== v;
    $(`tab-${k}`).setAttribute("aria-selected", String(k === v));
  }
  if (v === "fleet") renderFleet();
  if (v === "racks") renderRacks();
  if (v === "findings") renderFindingsView();
  scrollTo({ top: 0 });
}
for (const k of ["fleet", "racks", "findings", "ask"]) $(`tab-${k}`).addEventListener("click", () => switchView(k));

const waitFor = async (sel, ms = 6000) => {
  const end = Date.now() + ms;
  for (;;) {
    const el = document.querySelector(sel);
    if (el) return el;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, 50));
  }
};

/** Opens a rack with an asset picked, on a given tab. */
async function openRack(rackKey, sel, opts = {}) {
  const r = S.ov.sites.flatMap((s) => s.clusters.flatMap((c) => c.racks)).find((x) => x.key === rackKey);
  if (!r) return;
  S.site = r.site; S.cluster = r.cluster; S.rack = r.key; S.sel = sel; S.scanResult = null;
  S.rtab = opts.tab ?? "elev"; S.demoOpen = !!opts.demo; S.focusScan = !!opts.focus;
  if (opts.method) { S.rawMethod = opts.method; S.rawDevice = opts.device ?? ""; }
  if (opts.net) { S.net = opts.net; S.lstatus = "issues"; }
  if (S.view !== "racks") switchView("racks"); else await renderRacks();
  await waitFor(`#rbody`);
}

// ---------- reset ----------
$("reset-btn").addEventListener("click", () => $("reset-dialog").showModal());
$("reset-cancel").addEventListener("click", () => $("reset-dialog").close());
$("reset-confirm").addEventListener("click", async () => {
  const b = $("reset-confirm");
  b.disabled = true;
  try {
    await api("/api/demo/reset", { method: "POST" });
    Object.assign(S, { explain: {}, scanResult: null, sel: null, rack: null, cluster: null, chat: [], demoOpen: false });
    drawChat();
    await refresh();
    $("reset-dialog").close();
    toast("The demo is back to its starting data.");
  } catch (err) { $("reset-dialog").close(); toast(`Reset failed: ${err.message || err}`); }
  b.disabled = false;
});

// ---------- Start here ----------
const TOUR = [
  { title: "Welcome", body: `<p>This prototype <b>collects</b> what is really in GPU racks, over Redfish, NVOS, switch LLDP, fabric discovery, host tools, power meters and label scans, and checks every serial, cable and power input against the <b>DCIM</b>.</p><p>Nine clusters at three sites, from H100 and H200 to GB200, GB300 and Vera Rubin, deployed over the last 2.5 years. Everything is <b>mock data</b>, with real-world faults seeded in.</p><p class="hint">Each step moves the page and highlights what to look at. <b>Reset demo</b> undoes anything you change.</p>`, go: () => switchView("fleet"), hl: [".brand"] },
  { title: "Coverage across the fleet", body: `<p>How much of the fleet matches the DCIM: assets, network cables and power inputs, and the open findings.</p><p>Each site lists its clusters with when they were deployed and last collected. <b>Try:</b> click a cluster row to open its racks.</p>`, go: () => switchView("fleet"), hl: ["#fleet-tiles", "#site-cards"] },
  { title: "How a rack is collected", body: `<p>Seven methods, each covering what the others cannot: the BMC for servers and trays, NVOS for the NVLink switch trays and cable cartridges, LLDP or the FDB for management cables, fabric discovery for the GPU fabric, the host for optics, meters for power, and a label scan for parts with no electronics.</p>`, go: () => switchView("fleet"), hl: ["#methods-card"] },
  { title: "A Vera Rubin rack", body: `<p><b>NAR01-C3-R01</b>, a DGX Vera Rubin NVL72 rack. The elevation is colored by what the overnight collection saw: green verified, amber different from the DCIM.</p><p>The note at the top is written by <b>Workers AI</b> from the findings; any number or name not in them makes the code-written note be used instead.</p>`, go: () => openRack("NAR01-C3-R01", "NAR01-C3-R01/CT04"), hl: [".elevwrap", "#explain"] },
  { title: "Two trays in each other's slots", body: `<p>Compute trays 4 and 5 report each other's serials: they went back into the wrong slots after service. It is reported once, as a swap, rather than as dozens of serial mismatches.</p><p>The panel shows the DCIM serial against the collected one, the firmware against the cluster baseline, and every part and cable of the tray.</p>`, go: () => openRack("NAR01-C3-R01", "NAR01-C3-R01/CT04"), hl: [".selcard", "#rbody .finding"] },
  { title: "The raw evidence", body: `<p>What each collector returned, shaped like the real output: the Redfish Chassis and Assembly document for a tray, <span class="mono">nv show platform</span> tables, LLDP tables, ibnetdiscover lines, <span class="mono">ethtool -m</span>, meter readings.</p><p><b>Try:</b> change the method or the device.</p>`, go: () => openRack("NAR01-C3-R01", "NAR01-C3-R01/CT04", { tab: "raw", method: "redfish", device: "CT04" }), hl: [".rawbar", "#raw-out"] },
  { title: "Every cable, traced", body: `<p>Each cable's far end as the DCIM has it, against where the collection found it. Here two compute fabric cables are crossed at the leaf, so each GPU NIC lands on the other's port.</p><p><b>Try:</b> show every cable, or pick another network.</p>`, go: () => openRack("NAR01-C3-R01", "NAR01-C3-R01/CT02", { tab: "cabling", net: "all" }), hl: ["#rbody"] },
  { title: "The power chain", body: `<p>Each power shelf input is matched to the branch circuit meter that shows its load. One whip is on another panel and breaker than the DCIM says, which matters for A/B redundancy and breaker load.</p>`, go: () => openRack("NAR01-C3-R01", "NAR01-C3-R01/PS2", { tab: "power" }), hl: [".circuits", "#rbody table"] },
  { title: "Resolving a finding", body: `<p>Each finding offers the fixes that fit it. <b>Update DCIM to match</b> clears it at once. <b>Mark fixed in the field</b> leaves it <i>waiting for a collection</i>: only the next collection can confirm the field.</p><p><b>Try:</b> mark the whip fixed in the field, then press <b>Collect now</b> at the top of the rack.</p>`, go: () => openRack("NAR01-C3-R01", "NAR01-C3-R01/PS2", { tab: "findings" }), hl: ["#rbody", "#collect-rack"] },
  { title: "Work orders", body: `<p><b>Draft work order</b> writes a ticket for the technician: location, expected and collected values, steps and a done-when line. Code fills in every field; Workers AI only writes the opening paragraph, under the same check.</p>`, go: () => openRack("NAR01-C3-R01", "NAR01-C3-R01/PS2", { tab: "findings" }), hl: ["[data-wo]"] },
  { title: "Parts no protocol can see", body: `<p>The four NVLink cable cartridges in <b>MAD01-C3-R01</b> were never scanned in, so nothing verifies them. A scan closes the gap.</p><p><b>Try:</b> under <i>Demo: simulate a scan</i>, press <b>Scan this label</b>. Then try <b>A label from another rack</b> and <b>An unknown label</b>.</p>`, go: () => openRack("MAD01-C3-R01", "MAD01-C3-R01/CC1", { demo: true }), hl: ["#scan-form"] },
  { title: "Older generations too", body: `<p>The same collection covers HGX racks. In <b>NAR01-C1-R03</b>, an H100 GPU was replaced under RMA and the DCIM never updated; and a PSU cord was left unplugged, so that server runs on five of six PSUs.</p>`, go: () => openRack("NAR01-C1-R03", "NAR01-C1-R03/SRV2/GPU-5"), hl: [".elevwrap", ".selcard"] },
  { title: "All findings, and questions", body: `<p><b>Findings</b> lists everything open across the fleet, with filters and a CSV. <b>Ask</b> takes a question in plain words: Workers AI picks one of five queries, code runs it, and the answer is checked against the result.</p>`, go: () => switchView("ask"), hl: ["#tab-findings", "#tab-ask", "#ask-examples"] },
  { title: "Put it back", body: `<p><b>Reset demo</b> clears every collection, resolution, scan and work order and brings every fault back.</p><p>That is the tour. The README and the prompts behind each feature are in the repo.</p>`, go: () => {}, hl: ["#reset-btn"] },
];
const tourState = { i: 0, hl: [] };
function applyHighlights() {
  document.querySelectorAll(".tour-hl").forEach((e) => e.classList.remove("tour-hl"));
  if ($("tour").hidden) return;
  for (const sel of tourState.hl) document.querySelectorAll(sel).forEach((e) => e.classList.add("tour-hl"));
}
new MutationObserver(() => {
  if (!$("tour").hidden && tourState.hl.some((sel) => document.querySelector(sel) && !document.querySelector(sel).classList.contains("tour-hl"))) applyHighlights();
}).observe(document.body, { childList: true, subtree: true });
async function showStep(i) {
  tourState.i = i;
  const step = TOUR[i];
  $("tour-step").textContent = `Start here · ${i + 1} of ${TOUR.length}`;
  $("tour-title").textContent = step.title;
  $("tour-body").innerHTML = step.body;
  $("tour-back").disabled = i === 0;
  $("tour-next").textContent = i === TOUR.length - 1 ? "Finish" : "Next";
  tourState.hl = step.hl;
  await step.go();
  applyHighlights();
  const first = document.querySelector(step.hl[0]);
  if (first) first.scrollIntoView({ block: "center", behavior: "smooth" });
}
function openTour() {
  $("tour").hidden = false;
  document.body.classList.add("touring");
  $("tour-banner").hidden = true;
  try { localStorage.setItem("ric-tour-seen", "1"); } catch { /* storage can be off */ }
  showStep(0);
  $("tour-next").focus();
}
function closeTour() {
  $("tour").hidden = true;
  document.body.classList.remove("touring");
  applyHighlights();
  $("tour-btn").focus();
}
$("tour-btn").addEventListener("click", openTour);
$("tour-banner-go").addEventListener("click", openTour);
$("tour-banner-close").addEventListener("click", () => { $("tour-banner").hidden = true; try { localStorage.setItem("ric-tour-seen", "1"); } catch { /* storage can be off */ } });
$("tour-close").addEventListener("click", closeTour);
$("tour-back").addEventListener("click", () => tourState.i > 0 && showStep(tourState.i - 1));
$("tour-next").addEventListener("click", () => (tourState.i < TOUR.length - 1 ? showStep(tourState.i + 1) : closeTour()));
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("tour").hidden && !$("reset-dialog").open && !$("wo-dialog").open) closeTour(); });
try { if (!localStorage.getItem("ric-tour-seen")) $("tour-banner").hidden = false; } catch { $("tour-banner").hidden = false; }

(async function init() {
  try {
    S.meta = await api("/api/meta");
    await loadOverview();
    renderFleet();
  } catch (err) {
    $("fleet-tiles").innerHTML = `<div class="card">${esc(err.message || err)}</div>`;
  }
})();
