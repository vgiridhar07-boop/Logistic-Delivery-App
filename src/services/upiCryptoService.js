/**
 * Client-Side Zero-Knowledge Cryptographic Utility Module
 * 
 * Implements:
 * 1. RSA-OAEP-256 Asymmetric Key Import (Gateway Public Key)
 * 2. Ephemeral AES-256-GCM Session Key Generation
 * 3. Client-Side Payload Encryption before leaving the browser
 * 4. Key Wrapping via RSA-OAEP (SHA-256)
 * 5. Deterministic Client-Side Blind Indexing for VPA lookups
 */

let cachedPublicKey = null;

function bufferToHex(buffer) {
  const bytes = new Uint8Array(buffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function pemToBinary(pem) {
  const b64 = pem
    .replace(/-----BEGIN[ A-Z0-9_-]+-----/g, '')
    .replace(/-----END[ A-Z0-9_-]+-----/g, '')
    .replace(/[\r\n\s]/g, '');
  const raw = atob(b64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Fetches and caches the Payment Gateway's Public Key
 */
export async function fetchGatewayPublicKey() {
  if (cachedPublicKey) return cachedPublicKey;

  const res = await fetch('/api/v1/payments/upi/public-key');
  if (!res.ok) {
    throw new Error(`Failed to fetch gateway public key: HTTP ${res.status}`);
  }
  const json = await res.json();
  if (!json.success || !json.data) {
    throw new Error('Invalid gateway public key response');
  }

  cachedPublicKey = json.data;
  return cachedPublicKey;
}

/**
 * Imports RSA-OAEP Public Key into WebCrypto API
 */
export async function importGatewayPublicKey(keyData) {
  const cryptoObj = window.crypto?.subtle || globalThis.crypto?.subtle;
  if (!cryptoObj) {
    throw new Error('WebCrypto subtle API is not supported in this environment');
  }

  if (keyData.publicKeyJwk) {
    return cryptoObj.importKey(
      'jwk',
      keyData.publicKeyJwk,
      { name: 'RSA-OAEP', hash: 'SHA-256' },
      false,
      ['encrypt', 'wrapKey']
    );
  }

  const binaryDer = pemToBinary(keyData.publicKeyPem);
  return cryptoObj.importKey(
    'spki',
    binaryDer,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt', 'wrapKey']
  );
}

/**
 * Encrypts sensitive financial payload client-side using Zero-Knowledge envelope
 * (RSA-OAEP-256 wrapping an ephemeral AES-256-GCM key)
 */
export async function encryptZeroKnowledgePayload(sensitivePayload) {
  const cryptoObj = window.crypto?.subtle || globalThis.crypto?.subtle;
  if (!cryptoObj) {
    throw new Error('WebCrypto subtle API is not available');
  }

  // 1. Obtain and import gateway public key
  const keyInfo = await fetchGatewayPublicKey();
  const rsaPublicKey = await importGatewayPublicKey(keyInfo);

  // 2. Generate ephemeral AES-256-GCM key
  const aesKey = await cryptoObj.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt']
  );

  // 3. Encrypt payload with AES-GCM (random 12-byte IV)
  const iv = (window.crypto || globalThis.crypto).getRandomValues(new Uint8Array(12));
  const payloadString = JSON.stringify({
    ...sensitivePayload,
    clientTimestamp: Date.now(),
    nonce: (window.crypto || globalThis.crypto).randomUUID?.() || Math.random().toString(36),
  });
  const encodedPayload = new TextEncoder().encode(payloadString);

  // In WebCrypto AES-GCM, the returned ArrayBuffer contains [ciphertext | 16-byte authTag]
  const encryptedBuffer = await cryptoObj.encrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    aesKey,
    encodedPayload
  );

  const fullBytes = new Uint8Array(encryptedBuffer);
  const ciphertextBytes = fullBytes.slice(0, fullBytes.length - 16);
  const authTagBytes = fullBytes.slice(fullBytes.length - 16);

  // 4. Wrap ephemeral AES key using Gateway's RSA-OAEP Public Key
  const rawAesKey = await cryptoObj.exportKey('raw', aesKey);
  const wrappedKeyBuffer = await cryptoObj.encrypt(
    { name: 'RSA-OAEP' },
    rsaPublicKey,
    rawAesKey
  );

  // 5. Compute deterministic blind index of VPA for server duplicate checking
  const normalizedVpa = (sensitivePayload.vpa || '').trim().toLowerCase();
  const blindHashBuffer = await cryptoObj.digest(
    'SHA-256',
    new TextEncoder().encode(`upi_vpa:${normalizedVpa}`)
  );
  const blindIndex = `vpa_blind_${bufferToHex(blindHashBuffer).slice(0, 32)}`;

  return {
    wrappedKey: bufferToHex(wrappedKeyBuffer),
    iv: bufferToHex(iv),
    ciphertext: bufferToHex(ciphertextBytes),
    authTag: bufferToHex(authTagBytes),
    blindIndex,
  };
}
