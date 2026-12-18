// The original Connection Coin idea: every user connects to 4 others.
// This module models that peer graph and how a new block/transaction
// floods through it, hop by hop — the "connection" in Connection Coin.

export const MAX_PEERS = 4;

export class PeerNetwork {
  constructor() { this.peers = new Map(); } // id -> Set of neighbour ids

  addPeer(id) {
    if (!this.peers.has(id)) this.peers.set(id, new Set());
    return this;
  }
  /** Connect two peers if both still have a free slot (max 4 each). */
  connect(a, b) {
    this.addPeer(a); this.addPeer(b);
    if (a === b) return false;
    if (this.peers.get(a).size >= MAX_PEERS || this.peers.get(b).size >= MAX_PEERS) return false;
    this.peers.get(a).add(b);
    this.peers.get(b).add(a);
    return true;
  }
  neighbours(id) { return [...(this.peers.get(id) ?? [])]; }
  get size() { return this.peers.size; }

  /**
   * Build a connected demo network: a ring (everyone linked to their two
   * neighbours) plus shortcut links to the peer two steps away, so most
   * peers end up with exactly 4 connections.
   */
  static demo(count = 12) {
    const net = new PeerNetwork();
    const ids = Array.from({ length: count }, (_, i) => `peer-${i + 1}`);
    ids.forEach((id) => net.addPeer(id));
    for (let i = 0; i < count; i++) {
      net.connect(ids[i], ids[(i + 1) % count]);
      net.connect(ids[i], ids[(i + 2) % count]);
    }
    return net;
  }

  /**
   * Simulate gossip propagation from `originId`.
   * Returns an array of hops; each hop is the list of peers that first
   * hear the news at that distance. Peers never reached are omitted.
   */
  propagate(originId) {
    if (!this.peers.has(originId)) return [];
    const seen = new Set([originId]);
    const hops = [[originId]];
    let frontier = [originId];
    while (frontier.length) {
      const next = [];
      for (const id of frontier)
        for (const n of this.neighbours(id))
          if (!seen.has(n)) { seen.add(n); next.push(n); }
      if (next.length) hops.push(next);
      frontier = next;
    }
    return hops;
  }
}
