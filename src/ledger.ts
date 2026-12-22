// The demo's memory, in one Durable Object with SQLite: when each rack was last collected, what has been done
// about each finding, which labels have been scanned, and the work orders written. It stands in for the DCIM's
// change log and a ticketing system; a real deployment would write these to them instead.
import { DurableObject } from "cloudflare:workers";
import type { Resolution, ResolutionKind } from "./collect";

export interface WorkOrder { id: number; finding_id: string; rack_key: string; title: string; text: string; source: "llm" | "template"; at: number; status: "open" | "done" }
export interface LedgerSnapshot { collections: Record<string, number>; resolutions: Resolution[]; scanned: string[] }

const LIMITS: Record<string, number> = { ai: 20, scan: 120, collect: 30, write: 60 };

export class Ledger extends DurableObject {
  private sql: SqlStorage;
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS collections (rack_key TEXT PRIMARY KEY, at INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS resolutions (fault_id TEXT PRIMARY KEY, kind TEXT NOT NULL, at INTEGER NOT NULL, applied INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS labels (asset_id TEXT PRIMARY KEY, at INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS work_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, finding_id TEXT NOT NULL, rack_key TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open')`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS hits (bucket TEXT NOT NULL, at INTEGER NOT NULL)`);
  }

  /** False when a kind of request has come too often in the last minute (all visitors share the demo). */
  allow(bucket: string, now: number): boolean {
    this.sql.exec(`DELETE FROM hits WHERE at < ?`, now - 60_000);
    const n = this.sql.exec(`SELECT COUNT(*) AS n FROM hits WHERE bucket = ?`, bucket).one().n as number;
    if (n >= (LIMITS[bucket] ?? 60)) return false;
    this.sql.exec(`INSERT INTO hits (bucket, at) VALUES (?, ?)`, bucket, now);
    return true;
  }

  snapshot(): LedgerSnapshot {
    const collections: Record<string, number> = {};
    for (const r of this.sql.exec(`SELECT rack_key, at FROM collections`).toArray()) collections[r.rack_key as string] = r.at as number;
    const resolutions = this.sql.exec(`SELECT fault_id, kind, at, applied FROM resolutions`).toArray()
      .map((r) => ({ fault_id: r.fault_id as string, kind: r.kind as ResolutionKind, at: r.at as number, applied: !!r.applied }));
    const scanned = this.sql.exec(`SELECT asset_id FROM labels`).toArray().map((r) => r.asset_id as string);
    return { collections, resolutions, scanned };
  }

  /** A collection of these racks: field fixes reported before now are seen, so they take effect. */
  collect(rackKeys: string[], now: number): void {
    for (const k of rackKeys) {
      this.sql.exec(`INSERT INTO collections (rack_key, at) VALUES (?, ?) ON CONFLICT(rack_key) DO UPDATE SET at = excluded.at`, k, now);
      this.sql.exec(`UPDATE resolutions SET applied = 1 WHERE kind = 'field_fix' AND applied = 0 AND at <= ? AND fault_id LIKE ?`, now, `${k}:%`);
    }
  }

  resolve(faultId: string, kind: ResolutionKind, now: number): void {
    this.sql.exec(
      `INSERT INTO resolutions (fault_id, kind, at, applied) VALUES (?, ?, ?, ?) ON CONFLICT(fault_id) DO UPDATE SET kind = excluded.kind, at = excluded.at, applied = excluded.applied`,
      faultId, kind, now, kind === "field_fix" ? 0 : 1,
    );
  }

  reopen(faultId: string): void {
    this.sql.exec(`DELETE FROM resolutions WHERE fault_id = ?`, faultId);
  }

  scanLabel(assetId: string, now: number): void {
    this.sql.exec(`INSERT INTO labels (asset_id, at) VALUES (?, ?) ON CONFLICT(asset_id) DO NOTHING`, assetId, now);
  }

  addWorkOrder(w: Omit<WorkOrder, "id" | "status">): WorkOrder {
    this.sql.exec(`INSERT INTO work_orders (finding_id, rack_key, title, text, source, at) VALUES (?, ?, ?, ?, ?, ?)`, w.finding_id, w.rack_key, w.title, w.text, w.source, w.at);
    const id = this.sql.exec(`SELECT last_insert_rowid() AS id`).one().id as number;
    this.sql.exec(`DELETE FROM work_orders WHERE id <= ?`, id - 500);
    return { ...w, id, status: "open" };
  }

  workOrders(rackKey?: string): WorkOrder[] {
    const rows = rackKey
      ? this.sql.exec(`SELECT * FROM work_orders WHERE rack_key = ? ORDER BY id DESC LIMIT 100`, rackKey).toArray()
      : this.sql.exec(`SELECT * FROM work_orders ORDER BY id DESC LIMIT 200`).toArray();
    return rows as unknown as WorkOrder[];
  }

  reset(): void {
    for (const t of ["collections", "resolutions", "labels", "work_orders", "hits"]) this.sql.exec(`DELETE FROM ${t}`);
  }
}
