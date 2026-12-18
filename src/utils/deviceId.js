export const DEVICE_ID_HEADER = 'x-device-id';

const DEVICE_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;
const MAX_DEVICE_ID_LENGTH = 128;

/**
 * Canonicalizes the raw `X-Device-Id` header value.
 *
 * Returns `missing` when the header is absent, `invalid` when present but
 * empty/too long/containing disallowed characters, or `valid` with the
 * trimmed, case-preserved value used for all ownership checks.
 *
 * @param {unknown} rawValue
 * @returns {{ status: 'missing' | 'invalid' | 'valid', deviceId: string | null }}
 */
export function canonicalizeDeviceId(rawValue) {
  if (rawValue === undefined) {
    return { status: 'missing', deviceId: null };
  }

  if (typeof rawValue !== 'string') {
    return { status: 'invalid', deviceId: null };
  }

  const deviceId = rawValue.trim();
  if (
    deviceId.length < 1 ||
    deviceId.length > MAX_DEVICE_ID_LENGTH ||
    !DEVICE_ID_PATTERN.test(deviceId)
  ) {
    return { status: 'invalid', deviceId: null };
  }

  return { status: 'valid', deviceId };
}
