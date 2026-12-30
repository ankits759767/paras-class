import fs from 'node:fs';
import { FIREBASE_API_KEY, FIREBASE_SERVICE_ACCOUNT_PATH } from '../config.js';
import { CircuitBreaker } from '../utils/circuitBreaker.js';

const firebaseBreaker = new CircuitBreaker({ name: 'firebase-auth', failureThreshold: 3, callTimeoutMs: 6000 });

export const firebaseEnabled = Boolean(FIREBASE_API_KEY || FIREBASE_SERVICE_ACCOUNT_PATH);

let adminAuth = null;
if (firebaseEnabled) {
  // Aadha setup ho to chup-chaap local login par na girein
  if (!FIREBASE_API_KEY || !FIREBASE_SERVICE_ACCOUNT_PATH) {
    throw new Error('Firebase ke liye FIREBASE_API_KEY aur FIREBASE_SERVICE_ACCOUNT_PATH dono chahiye.');
  }
  const { initializeApp, cert } = await import('firebase-admin/app');
  const { getAuth } = await import('firebase-admin/auth');
  const serviceAccount = JSON.parse(fs.readFileSync(FIREBASE_SERVICE_ACCOUNT_PATH, 'utf8'));
  adminAuth = getAuth(initializeApp({ credential: cert(serviceAccount) }));
}

export const firebaseAdmin = () => adminAuth;

/** Sahi password par Firebase uid, galat par null. Firebase down ho to throw. */
export async function firebaseSignIn(email, password) {
  const { res, data } = await firebaseBreaker.execute(async () => {
    const response = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
      signal: AbortSignal.timeout(5000),
    }
    );
    if (response.status >= 500) throw new Error(`Firebase HTTP ${response.status}`);
    return { res: response, data: await response.json() };
  });
  if (res.ok) return data.localId;
  const code = String(data?.error?.message || '');
  if (/^(INVALID_LOGIN_CREDENTIALS|INVALID_PASSWORD|EMAIL_NOT_FOUND|USER_DISABLED|TOO_MANY_ATTEMPTS_TRY_LATER)/.test(code)) {
    return null;
  }
  throw new Error(`Firebase sign-in failed: ${code || res.status}`);
}

/** Naya account. Local mode mein null return hota hai. */
export async function createAuthAccount(email, password, displayName) {
  if (!adminAuth) return null;
  const user = await adminAuth.createUser({ email, password, displayName });
  return user.uid;
}

export async function disableAuthAccount(uid) {
  if (!adminAuth || !uid) return;
  await adminAuth.updateUser(uid, { disabled: true });
  await adminAuth.revokeRefreshTokens(uid);
}
