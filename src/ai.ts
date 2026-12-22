// Workers AI, in three places, each held to the same rule as Rack Flow Compare: code works out every fact, the
// model only writes sentences or picks a query, and any number or identifier in its answer that is not in the
// facts makes the code-written version be used instead.
//
// 1. explainRack: what is wrong in a rack and what to do first.
// 2. workOrder: the "what happened and why it matters" paragraph of a work order; the rest is filled in by code.
// 3. chat: the model chooses one of a fixed set of queries and its arguments; code runs it and writes the answer,
//    which the model may reword under the same check.
import type { Coverage, Finding } from "./collect";
import { clusterById, rackByKey } from "./fleet";

export const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

export const count = (n: number, word: string, plural = word + "s") => `${n} ${n === 1 ? word : plural}`;

export function numbersIn(text: string): number[] {
  return (text.match(/\d+(?:,\d{3})*(?:\.\d+)?/g) ?? []).map((n) => Number(n.replace(/,/g, "")));
}
/** Codes such as CT07, swp44, R02, NAR01-C3-R01 or a serial: anything with both letters and digits. */
export function codesIn(text: string): string[] {
  return (text.match(/\b(?=[A-Za-z0-9_.:-]*\d)(?=[A-Za-z0-9_.:-]*[A-Za-z])[A-Za-z0-9][A-Za-z0-9_.:-]*[A-Za-z0-9]\b/g) ?? []).map((c) => c.toUpperCase());
}
/** Numbers and codes in a text that are not in the facts. Empty means it only restates them. */
export function ungrounded(text: string, facts: string): string[] {
  const nums = new Set(numbersIn(facts));
  const codes = new Set(codesIn(facts));
  const badNums = numbersIn(text).filter((n) => !nums.has(n)).map(String);
  // A code is fine if the facts have it, or if every number in it is in the facts and its letters are a word the facts use.
  const badCodes = codesIn(text).filter((c) => !codes.has(c) && !(numbersIn(c).every((n) => nums.has(n)) && /^(U|R|C|CT|ST|PS|CB|SWP|P|PSU|TOR|CX\d|BF\d)\d+$/.test(c)));
  return [...new Set([...badNums, ...badCodes])];
}

async function write(ai: Ai | undefined, system: string, facts: string, maxTokens = 350): Promise<string | null> {
  if (!ai) return null;
  try {
    const r = (await ai.run(MODEL, {
      messages: [{ role: "system", content: system }, { role: "user", content: `Facts:\n${facts}` }],
      temperature: 0.2, max_tokens: maxTokens,
    })) as { response?: unknown };
    const text = typeof r.response === "string" ? r.response.trim() : "";
    if (!text) return null;
    const bad = ungrounded(text, facts);
    if (bad.length) { console.warn("AI text rejected, not in the facts:", bad.join(", ")); return null; }
    return text.slice(0, 2500);
  } catch (err) {
    console.warn("Workers AI failed, using the code-written text:", String(err));
    return null;
  }
}

const RULES =
  "Use ONLY the facts provided. Copy every number, name, port, serial and code exactly as written; do not round, convert, " +
  "add or estimate, and do not mention anything that is not in the facts. Plain sentences, no lists, no headings, no markdown.";

// ---------- 1. a rack's discrepancies ----------

export function rackFacts(rackKey: string, findings: Finding[], c: Coverage): string {
  const r = rackByKey(rackKey)!;
  const cl = clusterById(r.cluster)!;
  const open = findings.filter((f) => f.status !== "acknowledged");
  const lines = [
    `Rack ${r.key}: ${r.spec.label}, built by ${r.builder}, ${r.row}, in cluster ${r.cluster} deployed ${cl.deployed}.`,
    `Assets: ${c.assets}; verified ${c.verified}; serial differs ${c.mismatched}; not found ${c.missing}; not reachable ${c.unverified}; label scan pending ${c.label_pending}.`,
    `Network links: ${c.links}; verified ${c.links_verified}; wrong far end or speed ${c.links_mismatched}; down ${c.links_down}; matched by MAC because no LLDP ${c.links_via_fdb}.`,
    `Power inputs: ${c.power_inputs}; verified ${c.power_verified}; mismatched ${c.power_mismatched}.`,
  ];
  if (c.nvlink_expected) lines.push(`NVLink links: ${c.nvlink_up} of ${c.nvlink_expected} up.`);
  lines.push(`Open findings: ${open.length}.`);
  for (const f of open) lines.push(`- ${f.severity}, ${f.category}: ${f.title}. Expected ${f.expected}. Observed ${f.observed}. Fix: ${f.fix}`);
  return lines.join("\n");
}

export function rackTemplate(rackKey: string, findings: Finding[], c: Coverage): string {
  const r = rackByKey(rackKey)!;
  const open = findings.filter((f) => f.status !== "acknowledged");
  const head = `Rack ${r.key} (${r.spec.label}): ${c.verified} of ${c.assets} assets and ${c.links_verified} of ${c.links} network links match the DCIM.`;
  if (!open.length) return `${head} Nothing needs attention.`;
  const first = open[0];
  const by = (s: string) => open.filter((f) => f.severity === s).length;
  const sev = [["critical", by("critical")], ["major", by("major")], ["minor", by("minor")], ["info", by("info")]].filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(", ");
  return `${head} ${count(open.length, "finding")} are open (${sev}). Start with ${first.title.charAt(0).toLowerCase() + first.title.slice(1)}: ${first.fix}`;
}

export async function explainRack(ai: Ai | undefined, rackKey: string, findings: Finding[], c: Coverage) {
  const facts = rackFacts(rackKey, findings, c);
  const text = await write(ai,
    "You write the note at the top of a rack inventory and cabling check for a data center operations lead. " + RULES +
    " Write 3 to 5 sentences: how much of the rack matches the DCIM, what is wrong, which finding to fix first and why, and anything that only needs a DCIM update.",
    facts);
  return text ? { text, source: "llm" as const } : { text: rackTemplate(rackKey, findings, c), source: "template" as const };
}

// ---------- 2. work orders ----------

const STEPS: Record<string, string[]> = {
  part_replaced: ["Confirm the serial on the part's label matches the collected serial.", "Find the RMA or swap record for this part.", "Update the DCIM to the new serial and close the RMA record.", "Run a collection on the rack to confirm."],
  tray_swap: ["Confirm both trays' serials on their labels.", "Decide with the cluster owner: move the trays back, or update the DCIM.", "If moving: drain both trays, power them off, swap them, and reconnect the NVLink and network cabling.", "Run a collection to confirm slot, serial and links."],
  part_missing: ["Check the part is seated (optic: look in the port; drive: check the bay).", "Reseat it; replace it from spares if it still is not detected.", "Run a collection to confirm."],
  firmware_drift: ["Schedule a maintenance window for the device.", "Apply the cluster's firmware bundle so every component matches the baseline.", "Run a collection to confirm the version."],
  bmc_unreachable: ["Check the BMC cable at both ends and the ToR port's link light.", "Ping the BMC; if it answers but Redfish does not, reset the BMC.", "If it still does not answer, do an AUX power cycle of the device.", "Run a collection to confirm."],
  cable_swap: ["Find both cables at the switch end by their labels.", "Swap them so each goes to the port in the plan.", "Check both links come up at full speed.", "Run a collection to confirm."],
  oob_swap: ["Find both management cables at the ToR by their labels.", "Swap them to the ports in the DCIM, or update the DCIM if the new layout is intended.", "Run a collection to confirm."],
  wrong_switch: ["Find the cable at the switch end.", "Move it to the switch and port in the plan.", "Check the link comes up.", "Run a collection to confirm."],
  link_degraded: ["Read the link's error rate and the optic's power (mlxlink, module DDM).", "Clean the fiber ends; replace the optic or fiber if errors stay.", "Check the link trains at full speed.", "Run a collection to confirm."],
  link_down: ["Check the optic and cable at both ends.", "Reseat both ends; replace the optic, then the cable, if it stays down.", "Run a collection to confirm."],
  no_lldp: ["Enable LLDP in the BMC settings (OEM option), or record that this model is matched by MAC.", "Run a collection to confirm."],
  whip_wrong_circuit: ["Trace the whip from the shelf input to its panel and breaker.", "Check the rack still has power from both feeds.", "Move the whip to the circuit in the DCIM, or update the DCIM if the change was approved.", "Run a collection to confirm."],
  psu_unplugged: ["Check the cord from the PSU to the PDU outlet.", "Plug it in or replace it; confirm the PSU shows input.", "Run a collection to confirm."],
  label_unscanned: ["Scan the part's label with the scanner or the app.", "If there is no label, print one from the DCIM record and fit it."],
  unexpected_neighbor: ["Find what is plugged into the port.", "Remove it, or record it in the DCIM if it is approved.", "Shut down spare ToR ports.", "Run a collection to confirm."],
  nvlink_down: ["Drain the NVLink domain's workloads.", "Check the cable cartridge and the tray's rear connectors are fully seated; reseat them.", "Retrain the links and check all are up in NVOS.", "Run a collection to confirm."],
};

export function workOrderFacts(f: Finding): string {
  const r = rackByKey(f.rack_key)!;
  return [
    `Finding: ${f.title}.`, `Severity: ${f.severity}. Category: ${f.category}.`,
    `Where: ${r.site}, ${r.row}, rack ${r.key}${f.u ? `, U${f.u}` : ""}, ${f.subject_name}.`,
    `Expected (DCIM): ${f.expected}.`, `Observed: ${f.observed}.`, `Seen by: ${f.method}.`, `Fix: ${f.fix}`,
  ].join("\n");
}

export async function workOrder(ai: Ai | undefined, f: Finding) {
  const r = rackByKey(f.rack_key)!;
  const facts = workOrderFacts(f);
  const why = await write(ai,
    "You write the first paragraph of a data center technician's work order. " + RULES +
    " Write 2 or 3 sentences: what is wrong, where, and why it matters to the cluster.",
    facts, 200);
  const steps = STEPS[f.type] ?? ["Check the finding on site.", "Correct the field or the DCIM.", "Run a collection to confirm."];
  const title = `[${f.severity.toUpperCase()}] ${r.key}${f.u ? ` U${f.u}` : ""}: ${f.title}`;
  const text = [
    why ?? `${f.title} in rack ${r.key} (${r.row}). The DCIM has ${f.expected}; the collection saw ${f.observed}.`,
    "",
    `Location: ${r.site}, ${r.row}, rack ${r.key}${f.u ? `, U${f.u}` : ""} (${f.subject_name})`,
    `Expected: ${f.expected}`,
    `Observed: ${f.observed} (via ${f.method})`,
    "",
    "Steps:",
    ...steps.map((s, i) => `${i + 1}. ${s}`),
    "",
    `Done when: the next collection of ${r.key} shows no finding for ${f.subject_name}.`,
  ].join("\n");
  return { title, text, source: why ? ("llm" as const) : ("template" as const) };
}

// ---------- 3. chat over the inventory ----------

export const TOOLS = ["fleet_summary", "list_findings", "find_asset", "rack_status", "list_links"] as const;
export type Tool = (typeof TOOLS)[number];
export interface ToolCall { tool: Tool; args: Record<string, string> }

const ROUTER =
  "You route a data center operator's question to ONE query over a GPU rack inventory. Reply with JSON only, no prose: " +
  '{"tool": <name>, "args": {...}}. Tools: ' +
  'fleet_summary {site?, cluster?} for counts and how much matches the DCIM; ' +
  'list_findings {site?, cluster?, rack?, category? (inventory|cabling|power|label), severity? (critical|major|minor|info), type?} for what is wrong; ' +
  'find_asset {query} for a serial, asset tag, rack or device name; ' +
  'rack_status {rack} for one rack (keys look like NAR01-C3-R01); ' +
  'list_links {rack, net? (compute|storage|inband|oob|power), status? (down|mismatched|all)}. ' +
  "Sites: NAR01 Narvik, WARD01 Ward County, MAD01 Madison. Clusters look like NAR01-C3. Generations: H100, H200, GB200, GB300, VR (Vera Rubin).";

export async function route(ai: Ai | undefined, question: string): Promise<{ call: ToolCall; source: "llm" | "rules" }> {
  if (ai) {
    try {
      const r = (await ai.run(MODEL, { messages: [{ role: "system", content: ROUTER }, { role: "user", content: question }], temperature: 0, max_tokens: 120 })) as { response?: unknown };
      const raw = typeof r.response === "string" ? r.response : JSON.stringify(r.response ?? "");
      const m = raw.match(/\{[\s\S]*\}/);
      if (m) {
        const j = JSON.parse(m[0]) as { tool?: unknown; args?: unknown };
        if (typeof j.tool === "string" && (TOOLS as readonly string[]).includes(j.tool)) {
          const args: Record<string, string> = {};
          if (j.args && typeof j.args === "object") for (const [k, v] of Object.entries(j.args)) if (typeof v === "string" && v.length < 80) args[k] = v;
          return { call: { tool: j.tool as Tool, args }, source: "llm" };
        }
      }
    } catch (err) {
      console.warn("Chat routing by Workers AI failed, using rules:", String(err));
    }
  }
  return { call: ruleRoute(question), source: "rules" };
}

/** Routing by keywords, for when Workers AI is not there or answers with something unusable. */
export function ruleRoute(q: string): ToolCall {
  const s = q.toLowerCase();
  const rack = q.match(/\b(NAR01|WARD01|MAD01)-C\d-R\d{2}\b/i)?.[0].toUpperCase();
  const cluster = q.match(/\b(NAR01|WARD01|MAD01)-C\d\b(?!-R)/i)?.[0].toUpperCase();
  const site = /narvik|nar01/.test(s) ? "NAR01" : /ward|wa?rd01|texas/.test(s) ? "WARD01" : /madison|mad01|carolina/.test(s) ? "MAD01" : undefined;
  const serial = q.match(/\b[A-Z]{2}[A-Z0-9]{10}\b/)?.[0] ?? q.match(/\bA\d{2}-[A-Z]{3}-\d{6}\b/)?.[0];
  const args: Record<string, string> = {};
  if (site) args.site = site;
  if (cluster) args.cluster = cluster;
  if (serial) return { tool: "find_asset", args: { query: serial } };
  if (rack && /link|cable|port|power|circuit|whip/.test(s)) {
    const net = /power|circuit|whip|psu/.test(s) ? "power" : /storage/.test(s) ? "storage" : /compute|fabric|ib\b|infiniband/.test(s) ? "compute" : /bmc|oob|management/.test(s) ? "oob" : "";
    return { tool: "list_links", args: { rack, ...(net ? { net } : {}), status: /down/.test(s) ? "down" : "mismatched" } };
  }
  if (rack) return { tool: "rack_status", args: { rack } };
  const category = /cabl|cable|link|lldp|fabric|port/.test(s) ? "cabling" : /power|circuit|whip|psu|pdu/.test(s) ? "power" : /label|scan/.test(s) ? "label" : /serial|rma|firmware|part|inventory|tray|gpu|drive|optic/.test(s) ? "inventory" : undefined;
  const severity = /critical/.test(s) ? "critical" : /major/.test(s) ? "major" : undefined;
  if (category || severity || /wrong|finding|issue|problem|mismatch|fix/.test(s)) {
    if (rack) args.rack = rack;
    if (category) args.category = category;
    if (severity) args.severity = severity;
    return { tool: "list_findings", args };
  }
  return { tool: "fleet_summary", args };
}

export async function phrase(ai: Ai | undefined, question: string, facts: string, fallback: string) {
  const text = await write(ai,
    "You answer a data center operator's question from the result of a query over the rack inventory. " + RULES +
    " Answer the question directly in 1 to 4 sentences. If the result is empty, say so.",
    `Question: ${question}\n${facts}`, 260);
  return text ? { text, source: "llm" as const } : { text: fallback, source: "template" as const };
}
