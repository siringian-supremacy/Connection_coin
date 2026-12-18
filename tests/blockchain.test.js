import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256, createWallet, importPrivateKey, sign, verify } from '../src/crypto.js';
import { Blockchain, Transaction } from '../src/blockchain.js';
import { PeerNetwork, MAX_PEERS } from '../src/network.js';

async function signedTx(wallet, to, amount) {
  const tx = new Transaction({ from: wallet.address, to, amount, publicKey: wallet.publicKey });
  tx.signature = await sign(await importPrivateKey(wallet.privateKeyJwk), tx.hash());
  return tx;
}
async function fundedChain() {
  const alice = await createWallet();
  const bob = await createWallet();
  const bc = new Blockchain({ difficulty: 1 });
  bc.minePendingTransactions(alice.address); // Alice earns the 50 CC reward
  return { alice, bob, bc };
}

test('sha256 matches known vectors', () => {
  assert.equal(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256('Connection Coin'), sha256('Connection Coin'));
  assert.notEqual(sha256('Connection Coin'), sha256('Connection coin'));
});

test('wallet addresses are derived from the public key', async () => {
  const w = await createWallet();
  assert.match(w.address, /^CC[0-9a-f]{40}$/);
  const other = await createWallet();
  assert.notEqual(w.address, other.address);
});

test('signatures verify and reject tampering', async () => {
  const w = await createWallet();
  const sig = await sign(await importPrivateKey(w.privateKeyJwk), 'hello');
  assert.equal(await verify(w.publicKey, sig, 'hello'), true);
  assert.equal(await verify(w.publicKey, sig, 'hell0'), false);
});

test('genesis block exists and chain starts valid', async () => {
  const bc = new Blockchain({ difficulty: 1 });
  assert.equal(bc.height, 0);
  assert.equal(bc.totalSupply, 0);
  assert.deepEqual(await bc.validate(), { valid: true, errors: [] });
});

test('mining pays the reward and does proof of work', async () => {
  const { alice, bc } = await fundedChain();
  assert.equal(bc.balanceOf(alice.address), 50);
  assert.equal(bc.totalSupply, 50);
  assert.ok(bc.latestBlock.hash.startsWith('0'));
  assert.equal((await bc.validate()).valid, true);
});

test('signed transfer moves balance after mining', async () => {
  const { alice, bob, bc } = await fundedChain();
  await bc.addTransaction(await signedTx(alice, bob.address, 20));
  bc.minePendingTransactions(alice.address);
  assert.equal(bc.balanceOf(alice.address), 80); // 50 - 20 + 50 reward
  assert.equal(bc.balanceOf(bob.address), 20);
  assert.equal((await bc.validate()).valid, true);
});

test('rejects zero, negative, self-send and unsigned transactions', async () => {
  const { alice, bob, bc } = await fundedChain();
  await assert.rejects(bc.addTransaction(await signedTx(alice, bob.address, 0)), /greater than zero/);
  await assert.rejects(bc.addTransaction(await signedTx(alice, bob.address, -5)), /greater than zero/);
  await assert.rejects(bc.addTransaction(await signedTx(alice, alice.address, 5)), /yourself/);
  const unsigned = new Transaction({ from: alice.address, to: bob.address, amount: 5, publicKey: alice.publicKey });
  await assert.rejects(bc.addTransaction(unsigned), /not signed/);
  await assert.rejects(bc.addTransaction(await signedTx(alice, '', 5)), /Recipient/);
});

test('rejects insufficient balance and pending double-spend', async () => {
  const { alice, bob, bc } = await fundedChain(); // Alice has 50
  await assert.rejects(bc.addTransaction(await signedTx(alice, bob.address, 51)), /Insufficient/);
  await bc.addTransaction(await signedTx(alice, bob.address, 40));
  // 40 already committed in the pool, so another 20 would double-spend
  await assert.rejects(bc.addTransaction(await signedTx(alice, bob.address, 20)), /Insufficient/);
  assert.equal(bc.availableBalance(alice.address), 10);
});

test('forged signature (signing for someone else) is rejected', async () => {
  const { alice, bob, bc } = await fundedChain();
  const tx = new Transaction({ from: alice.address, to: bob.address, amount: 10, publicKey: alice.publicKey });
  tx.signature = await sign(await importPrivateKey(bob.privateKeyJwk), tx.hash()); // Bob signs as Alice
  await assert.rejects(bc.addTransaction(tx), /Invalid signature/);
});

test('tampering with a mined block breaks validation', async () => {
  const { alice, bob, bc } = await fundedChain();
  await bc.addTransaction(await signedTx(alice, bob.address, 20));
  bc.minePendingTransactions(alice.address);
  bc.chain[2].transactions[0].amount = 2000; // rewrite history
  const result = await bc.validate();
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes('tampered')));
});

test('export/import round-trips and still validates', async () => {
  const { alice, bob, bc } = await fundedChain();
  await bc.addTransaction(await signedTx(alice, bob.address, 15));
  bc.minePendingTransactions(bob.address);
  const restored = Blockchain.fromJSON(JSON.parse(JSON.stringify(bc.toJSON())));
  assert.equal(restored.balanceOf(bob.address), 65);
  assert.equal((await restored.validate()).valid, true);
});

test('peer network: each peer connects to at most 4 others', () => {
  const net = PeerNetwork.demo(12);
  for (const id of net.peers.keys()) assert.ok(net.neighbours(id).length <= MAX_PEERS);
  assert.ok(net.neighbours('peer-1').length >= 3);
});

test('gossip propagation reaches every peer in a few hops', () => {
  const net = PeerNetwork.demo(12);
  const hops = net.propagate('peer-1');
  assert.equal(hops.flat().length, 12);
  assert.ok(hops.length <= 5, `expected <=5 hops, got ${hops.length}`);
});
