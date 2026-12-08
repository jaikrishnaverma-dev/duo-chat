const BIOMETRIC_CRED_KEY = (slug: string) => `duo_bio_cred_${slug}`;
const APP_LOCK_KEY = (slug: string) => `duo_app_lock_${slug}`;

function toBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let str = '';
  for (let i = 0; i < bytes.length; i += 1) {
    str += String.fromCharCode(bytes[i]);
  }
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(base64url: string): Uint8Array {
  const padding = '='.repeat((4 - (base64url.length % 4)) % 4);
  const base64 = (base64url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

export async function isBiometricAvailable(): Promise<boolean> {
  if (
    typeof window === 'undefined' ||
    !window.PublicKeyCredential ||
    !navigator.credentials
  ) {
    return false;
  }
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

export function isAppLockEnabled(slug: string): boolean {
  const val = localStorage.getItem(APP_LOCK_KEY(slug));
  // Enabled by default so returning to the app requires unlock unless turned off in Settings
  return val === null ? true : val === '1';
}

export function setAppLockEnabled(slug: string, enabled: boolean): void {
  localStorage.setItem(APP_LOCK_KEY(slug), enabled ? '1' : '0');
}

export function getBiometricCredentialId(slug: string): string | null {
  return localStorage.getItem(BIOMETRIC_CRED_KEY(slug));
}

export function removeBiometricCredential(slug: string): void {
  localStorage.removeItem(BIOMETRIC_CRED_KEY(slug));
}

export async function registerBiometric(
  slug: string,
  memberName: string
): Promise<{ ok: boolean; error?: string }> {
  const available = await isBiometricAvailable();
  if (!available) {
    return {
      ok: false,
      error: 'Fingerprint / Face ID is not available on this device or browser.',
    };
  }

  try {
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const userId = crypto.getRandomValues(new Uint8Array(16));

    const cred = (await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: {
          name: 'Duo',
          id: window.location.hostname,
        },
        user: {
          id: userId,
          name: `${memberName} (${slug})`,
          displayName: memberName,
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'required',
          residentKey: 'preferred',
        },
        timeout: 60000,
      },
    })) as PublicKeyCredential | null;

    if (!cred) {
      return { ok: false, error: 'Biometric setup was cancelled.' };
    }

    localStorage.setItem(BIOMETRIC_CRED_KEY(slug), toBase64Url(cred.rawId));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not enable fingerprint / Face ID.',
    };
  }
}

export async function verifyBiometric(slug: string): Promise<boolean> {
  const credId = getBiometricCredentialId(slug);
  if (!credId || !navigator.credentials) return false;

  try {
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge,
        rpId: window.location.hostname,
        allowCredentials: [
          {
            id: fromBase64Url(credId) as unknown as BufferSource,
            type: 'public-key',
          },
        ],
        userVerification: 'required',
        timeout: 60000,
      },
    });
    return Boolean(assertion);
  } catch {
    return false;
  }
}
