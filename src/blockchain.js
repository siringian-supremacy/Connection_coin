// Connection Coin core: signed transactions, proof-of-work mining,
// balance/supply accounting and full chain validation. Zero dependencies.
import { sha256, verify, addressFromPublicKey } from './crypto.js';

export const MINING_REWARD = 50;
export const DEFAULT_DIFFICULTY = 2; // leading hex zeros required in a block hash

export class Transaction {
  constructor({ from = null, to, amount, timestamp = Date.now(), publicKey = null, signature = null, memo = '' }) {
    this.from = from;           // sender address, or null for a mining reward
    this.to = to;
    this.amount = amount;
    this.timestamp = timestamp;
    this.publicKey = publicKey; // sender's SPKI public key (base64)
    this.signature = signature;
    this.memo = memo;
  }
  get isReward() { return this.from === null; }
  hash() {
    return sha256([this.from, this.to, this.amount, this.timestamp, this.memo].join('|'));
  }
  /** Basic shape checks. Returns an error string, or null when well-formed. */
  shapeError() {
    if (!this.to || typeof this.to !== 'string') return 'Recipient address is required';
    if (typeof this.amount !== 'number' || !Number.isFinite(this.amount)) return 'Amount must be a number';
    if (this.amount <= 0) return 'Amount must be greater than zero';
    if (!this.isReward && this.from === this.to) return 'You cannot send coins to yourself';
    if (!this.isReward && !this.signature) return 'Transaction is not signed';
    return null;
  }
  async isValid() {
    if (this.shapeError()) return false;
    if (this.isReward) return true;
    if (!this.publicKey || addressFromPublicKey(this.publicKey) !== this.from) return false;
    return verify(this.publicKey, this.signature, this.hash());
  }
  toJSON() { return { ...this }; }
  static fromJSON(o) { return new Transaction(o); }
}

export class Block {
  constructor({ index, timestamp = Date.now(), transactions = [], previousHash = '0', nonce = 0 }) {
    this.index = index;
    this.timestamp = timestamp;
    this.transactions = transactions.map((t) => (t instanceof Transaction ? t : Transaction.fromJSON(t)));
    this.previousHash = previousHash;
    this.nonce = nonce;
    this.hash = this.calculateHash();
  }
  calculateHash() {
    const txPart = this.transactions.map((t) => t.hash() + (t.signature ?? '')).join(',');
    return sha256([this.index, this.timestamp, this.previousHash, this.nonce, txPart].join('|'));
  }
  /** Proof of work: keep incrementing the nonce until the hash has `difficulty` leading zeros. */
  mine(difficulty = DEFAULT_DIFFICULTY) {
    const target = '0'.repeat(difficulty);
    while (!this.hash.startsWith(target)) {
      this.nonce++;
      this.hash = this.calculateHash();
    }
    return this;
  }
  toJSON() { return { ...this, transactions: this.transactions.map((t) => t.toJSON()) }; }
  static fromJSON(o) {
    const b = new Block(o);
    b.hash = o.hash; // keep the stored hash so validation can detect tampering
    return b;
  }
}

export class Blockchain {
  constructor({ difficulty = DEFAULT_DIFFICULTY, miningReward = MINING_REWARD } = {}) {
    this.difficulty = difficulty;
    this.miningReward = miningReward;
    this.pendingTransactions = [];
    this.chain = [this.#genesis()];
  }
  #genesis() {
    return new Block({ index: 0, timestamp: 1743800000000, transactions: [], previousHash: '0' })
      .mine(this.difficulty);
  }
  get latestBlock() { return this.chain[this.chain.length - 1]; }
  get height() { return this.chain.length - 1; }
  get totalSupply() {
    return this.chain.reduce((sum, b) =>
      sum + b.transactions.filter((t) => t.isReward).reduce((s, t) => s + t.amount, 0), 0);
  }

  balanceOf(address) {
    let balance = 0;
    for (const block of this.chain)
      for (const tx of block.transactions) {
        if (tx.from === address) balance -= tx.amount;
        if (tx.to === address) balance += tx.amount;
      }
    return balance;
  }
  /** Confirmed balance minus what pending outgoing transactions already commit (double-spend guard). */
  availableBalance(address) {
    const committed = this.pendingTransactions
      .filter((t) => t.from === address).reduce((s, t) => s + t.amount, 0);
    return this.balanceOf(address) - committed;
  }

  /** Add a signed transaction to the pending pool. Throws with a readable reason when rejected. */
  async addTransaction(tx) {
    const shape = tx.shapeError();
    if (shape) throw new Error(shape);
    if (tx.isReward) throw new Error('Mining rewards are created by mining, not sent');
    if (!(await tx.isValid())) throw new Error('Invalid signature — transaction rejected');
    if (this.availableBalance(tx.from) < tx.amount)
      throw new Error(`Insufficient balance: you have ${this.availableBalance(tx.from)} CC available`);
    this.pendingTransactions.push(tx);
    return tx;
  }

  /** Mine all pending transactions plus the reward into a new block. */
  minePendingTransactions(minerAddress) {
    if (!minerAddress) throw new Error('A miner address is required to receive the reward');
    const reward = new Transaction({ from: null, to: minerAddress, amount: this.miningReward, memo: 'Mining reward' });
    const block = new Block({
      index: this.chain.length,
      transactions: [...this.pendingTransactions, reward],
      previousHash: this.latestBlock.hash,
    }).mine(this.difficulty);
    this.chain.push(block);
    this.pendingTransactions = [];
    return block;
  }

  /**
   * Full validation: genesis, links, hashes, proof of work, signatures,
   * one correctly-sized reward per block, and no balance ever going negative.
   * Returns { valid, errors[] } so a UI can explain *why* a chain failed.
   */
  async validate() {
    const errors = [];
    const balances = new Map();
    const target = '0'.repeat(this.difficulty);
    for (let i = 0; i < this.chain.length; i++) {
      const block = this.chain[i];
      if (block.index !== i) errors.push(`Block ${i}: index mismatch`);
      if (block.hash !== block.calculateHash()) errors.push(`Block ${i}: hash does not match contents (tampered?)`);
      if (!block.hash.startsWith(target)) errors.push(`Block ${i}: proof of work missing`);
      if (i === 0) {
        if (block.previousHash !== '0') errors.push('Genesis block: previousHash must be "0"');
        if (block.transactions.length) errors.push('Genesis block: must contain no transactions');
      } else if (block.previousHash !== this.chain[i - 1].hash) {
        errors.push(`Block ${i}: previousHash does not link to block ${i - 1}`);
      }
      const rewards = block.transactions.filter((t) => t.isReward);
      if (i > 0 && rewards.length !== 1) errors.push(`Block ${i}: expected exactly one mining reward, found ${rewards.length}`);
      if (rewards.some((r) => r.amount !== this.miningReward)) errors.push(`Block ${i}: mining reward must be ${this.miningReward} CC`);
      for (const tx of block.transactions) {
        if (!(await tx.isValid())) errors.push(`Block ${i}: invalid transaction (${tx.shapeError() ?? 'bad signature'})`);
        if (!tx.isReward) {
          const bal = balances.get(tx.from) ?? 0;
          if (bal < tx.amount) errors.push(`Block ${i}: ${tx.from} spends ${tx.amount} CC with only ${bal} CC`);
          balances.set(tx.from, bal - tx.amount);
        }
        balances.set(tx.to, (balances.get(tx.to) ?? 0) + tx.amount);
      }
    }
    return { valid: errors.length === 0, errors };
  }

  toJSON() {
    return {
      version: 2, difficulty: this.difficulty, miningReward: this.miningReward,
      chain: this.chain.map((b) => b.toJSON()),
      pendingTransactions: this.pendingTransactions.map((t) => t.toJSON()),
    };
  }
  static fromJSON(data) {
    const bc = new Blockchain({ difficulty: data.difficulty, miningReward: data.miningReward });
    bc.chain = data.chain.map((b) => Block.fromJSON(b));
    bc.pendingTransactions = (data.pendingTransactions ?? []).map((t) => Transaction.fromJSON(t));
    return bc;
  }
}
