// The three sites and the clusters deployed at each over the last 2.5 years. All of it is mock data: the site
// descriptions are the public ones Kiel supplied, kept as given and not verified; clusters, racks, dates and
// builders are invented for the prototype.
import { GENS, type Builder, type Gen, type GenSpec } from "./catalog";

export interface SiteDef { code: string; name: string; place: string; country: string; facts: string[] }

export const SITES: SiteDef[] = [
  {
    code: "NAR01", name: "Narvik", place: "Narvik", country: "Norway",
    facts: ["AI gigafactory powered entirely by renewable hydropower", "230MW of capacity, with plans to expand by an additional 290MW"],
  },
  {
    code: "WARD01", name: "Ward County", place: "Ward County, Texas", country: "USA",
    facts: [
      "Roughly 240MW AI data center in West Texas, developed with Ionic Digital, located in Barstow, Texas",
      "Plans to expand its footprint to 1.2GW",
      "Closed-loop direct-liquid cooling and rear-door heat exchangers",
    ],
  },
  {
    code: "MAD01", name: "Madison", place: "Madison, North Carolina", country: "USA",
    facts: ["96-acre site in Madison, North Carolina", "40MW of capacity expected online by 2026", "Supported by 99MW of secured power from Duke Energy"],
  },
];

export interface ClusterDef {
  id: string; // e.g. "NAR01-C3"
  site: string;
  n: number; // cluster number at the site
  gen: Gen;
  builder: Builder;
  racks: number;
  deployed: string; // the date the last rack went into service
  hall: string;
}

const C = (site: string, n: number, gen: Gen, builder: Builder, racks: number, deployed: string, hall: string): ClusterDef => ({
  id: `${site}-C${n}`, site, n, gen, builder, racks, deployed, hall,
});

export const CLUSTERS: ClusterDef[] = [
  C("NAR01", 1, "H100", "DGX", 8, "2024-09-20", "Hall A"),
  C("NAR01", 2, "GB200", "DGX", 4, "2025-05-30", "Hall B"),
  C("NAR01", 3, "VR", "DGX", 3, "2026-10-28", "Hall C"),
  C("WARD01", 1, "H200", "OEM-A", 6, "2025-02-14", "Hall 1"),
  C("WARD01", 2, "GB300", "OEM-A", 4, "2026-02-27", "Hall 2"),
  C("WARD01", 3, "VR", "OEM-B", 3, "2026-11-20", "Hall 3"),
  C("MAD01", 1, "GB200", "OEM-B", 2, "2025-09-12", "Data hall 1"),
  C("MAD01", 2, "GB300", "DGX", 3, "2026-05-22", "Data hall 1"),
  C("MAD01", 3, "VR", "DGX", 2, "2026-12-11", "Data hall 2"),
];

/** The demo's "today": collections and dates are reckoned from here so every visitor sees the same fleet. */
export const DEMO_TODAY = "2026-12-22";

export interface RackDef {
  key: string; // e.g. "NAR01-C3-R02"
  site: string;
  cluster: string;
  id: string; // "R02"
  index: number; // 0-based within the cluster
  gen: Gen;
  builder: Builder;
  spec: GenSpec;
  row: string;
}

let fleetCache: RackDef[] | null = null;
export function racks(): RackDef[] {
  if (fleetCache) return fleetCache;
  fleetCache = CLUSTERS.flatMap((c) =>
    Array.from({ length: c.racks }, (_, i) => ({
      key: `${c.id}-R${String(i + 1).padStart(2, "0")}`,
      site: c.site, cluster: c.id, id: `R${String(i + 1).padStart(2, "0")}`, index: i,
      gen: c.gen, builder: c.builder, spec: GENS[c.gen], row: `${c.hall}, row ${Math.floor(i / 4) + 1}`,
    })),
  );
  return fleetCache;
}

export const siteByCode = (code: string) => SITES.find((s) => s.code === code.toUpperCase());
export const clusterById = (id: string) => CLUSTERS.find((c) => c.id === id.toUpperCase());
export const rackByKey = (key: string) => racks().find((r) => r.key === key.toUpperCase());
export const racksOf = (scope: { site?: string; cluster?: string }) =>
  racks().filter((r) => (!scope.site || r.site === scope.site) && (!scope.cluster || r.cluster === scope.cluster));
