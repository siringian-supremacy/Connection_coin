// Connection Coin cryptography — zero dependencies, browser + Node.
// SHA-256 is a pure-JS implementation (sync, so mining/validation stay simple);
// ECDSA keypairs/sign/verify use the platform WebCrypto API.
import { ml_kem768 } from './vendor/noble-post-quantum/ml-kem.js';
import { ml_dsa65 } from './vendor/noble-post-quantum/ml-dsa.js';

const K = [
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
];
const rotr = (x, n) => (x >>> n) | (x << (32 - n));

/** SHA-256 of a UTF-8 string, as lowercase hex. */
export function sha256(message) {
  const bytes = new TextEncoder().encode(String(message));
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array((((bytes.length + 9 + 63) >> 6) << 6));
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, bitLen >>> 0);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 2 ** 32));

  let [h0,h1,h2,h3,h4,h5,h6,h7] =
    [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const w = new Uint32Array(64);
  for (let chunk = 0; chunk < padded.length; chunk += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(chunk + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i-15],7) ^ rotr(w[i-15],18) ^ (w[i-15] >>> 3);
      const s1 = rotr(w[i-2],17) ^ rotr(w[i-2],19) ^ (w[i-2] >>> 10);
      w[i] = (w[i-16] + s0 + w[i-7] + s1) | 0;
    }
    let [a,b,c,d,e,f,g,h] = [h0,h1,h2,h3,h4,h5,h6,h7];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e,6) ^ rotr(e,11) ^ rotr(e,25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
      const S0 = rotr(a,2) ^ rotr(a,13) ^ rotr(a,22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      [h,g,f,e,d,c,b,a] = [g,f,e,(d+t1)|0,c,b,a,(t1+t2)|0];
    }
    h0=(h0+a)|0; h1=(h1+b)|0; h2=(h2+c)|0; h3=(h3+d)|0;
    h4=(h4+e)|0; h5=(h5+f)|0; h6=(h6+g)|0; h7=(h7+h)|0;
  }
  return [h0,h1,h2,h3,h4,h5,h6,h7]
    .map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

const subtle = () => {
  if (!globalThis.crypto?.subtle) throw new Error('WebCrypto is not available in this environment');
  return globalThis.crypto.subtle;
};
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const addressFromPublicKey = (publicKeyB64) => 'CC' + sha256(publicKeyB64).slice(0, 40);

/** Create a hybrid wallet: ECDSA P-256 (address derived from it, unchanged
 *  since v2) + ML-DSA-65 signing keys + ML-KEM-768 encryption keys (v3.1).
 *  Private/secret keys are exported for local storage/export — encrypt the
 *  export with encryptWallet() before sharing or backing up. */
export async function createWallet() {
  const pair = await subtle().generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicKey = b64(await subtle().exportKey('spki', pair.publicKey));
  const privateKeyJwk = await subtle().exportKey('jwk', pair.privateKey);
  return addPostQuantumKeys(
    { address: addressFromPublicKey(publicKey), publicKey, privateKeyJwk });
}

export async function importPrivateKey(jwk) {
  return subtle().importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
}

/** Sign a hex digest string; returns base64 signature. */
export async function sign(privateKey, data) {
  const sig = await subtle().sign(
    { name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(data));
  return b64(sig);
}

/** Verify a base64 signature against a base64 SPKI public key. Never throws. */
export async function verify(publicKeyB64, signatureB64, data) {
  try {
    const key = await subtle().importKey(
      'spki', unb64(publicKeyB64), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await subtle().verify(
      { name: 'ECDSA', hash: 'SHA-256' }, key, unb64(signatureB64),
      new TextEncoder().encode(data));
  } catch { return false; }
}

// ---------------------------------------------------------------------------
// v3.1 — Post-quantum hybrid crypto.
// Primitives are vendored @noble/post-quantum (MIT) — see src/vendor/README.md.
// We do NOT hand-roll lattice crypto. Hybrid = classical ECDSA P-256 AND
// ML-DSA-65 (FIPS 204) signatures; BOTH must verify, so security holds if
// either scheme holds. ML-KEM-768 (FIPS 203) encapsulates a shared secret
// that keys AES-256-GCM for encrypted connection requests / private payloads.
// SHA-256 chain hashing is retained: 256-bit hash gives ~128-bit security
// against Grover's algorithm, which is sufficient; addresses unchanged.
// ---------------------------------------------------------------------------

export const PQ_SIGNATURE_ALG = 'ML-DSA-65';
export const PQ_KEM_ALG = 'ML-KEM-768';

/** Chunked base64 (PQ keys/signatures are kilobytes — spread would overflow). */
export function bytesToB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const b64ToBytes = (s) => unb64(s);

/** Add post-quantum keys to a wallet object (mutates and returns it).
 *  pq* = ML-DSA-65 signing keys; kem* = ML-KEM-768 encryption keys.
 *  Secret keys are base64 raw bytes — protect them like the ECDSA JWK. */
export function addPostQuantumKeys(wallet) {
  const dsa = ml_dsa65.keygen();
  const kem = ml_kem768.keygen();
  wallet.pqPublicKey = bytesToB64(dsa.publicKey);
  wallet.pqSecretKey = bytesToB64(dsa.secretKey);
  wallet.kemPublicKey = bytesToB64(kem.publicKey);
  wallet.kemSecretKey = bytesToB64(kem.secretKey);
  return wallet;
}
export const hasPostQuantumKeys = (wallet) =>
  !!(wallet?.pqPublicKey && wallet?.pqSecretKey && wallet?.kemPublicKey && wallet?.kemSecretKey);

/** Hybrid-sign a payload string with a wallet that has PQ keys.
 *  Returns { signature (ECDSA b64), pqSignature (ML-DSA b64) }. */
export async function hybridSign(wallet, data) {
  if (!hasPostQuantumKeys(wallet)) throw new Error('Wallet has no post-quantum keys');
  const signature = await sign(await importPrivateKey(wallet.privateKeyJwk), data);
  const pqSignature = bytesToB64(
    ml_dsa65.sign(new TextEncoder().encode(data), b64ToBytes(wallet.pqSecretKey)));
  return { signature, pqSignature };
}

/** Verify BOTH halves of a hybrid signature. Never throws; tampering with
 *  either signature, either key, or the payload fails. */
export async function hybridVerify({ publicKey, pqPublicKey, signature, pqSignature }, data) {
  try {
    if (!publicKey || !pqPublicKey || !signature || !pqSignature) return false;
    if (!(await verify(publicKey, signature, data))) return false;
    return ml_dsa65.verify(
      b64ToBytes(pqSignature), new TextEncoder().encode(data), b64ToBytes(pqPublicKey));
  } catch { return false; }
}

async function aesKeyFromSecret(secretBytes, info) {
  const material = new Uint8Array(secretBytes.length + info.length);
  material.set(secretBytes); material.set(new TextEncoder().encode(info), secretBytes.length);
  const digest = await subtle().digest('SHA-256', material);
  return subtle().importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Encrypt a UTF-8 payload to a recipient's ML-KEM public key.
 *  Returns JSON-safe { alg, cipherText (KEM), iv, data } (all base64).
 *  Only the holder of the ML-KEM secret key can decapsulate the secret. */
export async function encryptForRecipient(kemPublicKeyB64, plaintext) {
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(b64ToBytes(kemPublicKeyB64));
  const key = await aesKeyFromSecret(sharedSecret, 'connection-coin-mlkem-aesgcm-v1');
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const data = await subtle().encrypt(
    { name: 'AES-GCM', iv }, key, new TextEncoder().encode(String(plaintext)));
  return { alg: `${PQ_KEM_ALG}+AES-256-GCM`, cipherText: bytesToB64(cipherText),
           iv: bytesToB64(iv), data: bytesToB64(new Uint8Array(data)) };
}

/** Decrypt an encryptForRecipient payload with the ML-KEM secret key.
 *  Throws on wrong key / tampered ciphertext (AES-GCM authentication). */
export async function decryptWithKem(kemSecretKeyB64, payload) {
  const sharedSecret = ml_kem768.decapsulate(
    b64ToBytes(payload.cipherText), b64ToBytes(kemSecretKeyB64));
  const key = await aesKeyFromSecret(sharedSecret, 'connection-coin-mlkem-aesgcm-v1');
  const plain = await subtle().decrypt(
    { name: 'AES-GCM', iv: b64ToBytes(payload.iv) }, key, b64ToBytes(payload.data));
  return new TextDecoder().decode(plain);
}

// ---------------------------------------------------------------------------
// Encrypted keystore: AES-256-GCM, key derived with PBKDF2-HMAC-SHA256
// (600,000 iterations, OWASP-recommended order of magnitude; Argon2id would
// be preferable but needs a heavy pure-JS implementation — documented in
// WHITEPAPER.md). Wrong password fails GCM authentication — no oracle.
// ---------------------------------------------------------------------------
export const KEYSTORE_PBKDF2_ITERATIONS = 600_000;

async function keystoreKey(password, salt, iterations) {
  const base = await subtle().importKey(
    'raw', new TextEncoder().encode(String(password)), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Encrypt a wallet object under a password. Returns JSON-safe keystore. */
export async function encryptWallet(wallet, password, { iterations = KEYSTORE_PBKDF2_ITERATIONS } = {}) {
  if (!password || String(password).length < 8)
    throw new Error('Keystore password must be at least 8 characters');
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await keystoreKey(password, salt, iterations);
  const data = await subtle().encrypt(
    { name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(wallet)));
  return {
    format: 'connection-coin-keystore-v1', address: wallet.address,
    kdf: 'PBKDF2-HMAC-SHA256', iterations, cipher: 'AES-256-GCM',
    salt: bytesToB64(salt), iv: bytesToB64(iv), data: bytesToB64(new Uint8Array(data)),
  };
}

/** Decrypt a keystore. Throws 'Wrong password…' on authentication failure. */
export async function decryptWallet(keystore, password) {
  if (keystore?.format !== 'connection-coin-keystore-v1')
    throw new Error('Not a Connection Coin keystore file');
  try {
    const key = await keystoreKey(password, b64ToBytes(keystore.salt), keystore.iterations);
    const plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: b64ToBytes(keystore.iv) }, key, b64ToBytes(keystore.data));
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new Error('Wrong password or corrupted keystore');
  }
}
