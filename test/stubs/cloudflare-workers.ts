// Stands in for the "cloudflare:workers" module when the unit tests run in plain Node.
export class DurableObject<E = unknown> {
  constructor(public ctx: unknown, public env: E) {}
}
