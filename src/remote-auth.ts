import { createPublicKey, verify as cryptoVerify } from 'node:crypto';

export interface RemoteAuthOptions { issuer: string; resource: string; mode: string }
interface JwkSet { keys: Array<Record<string, unknown>> }
interface JwtPayload { iss?: string; aud?: string | string[]; exp?: number; nbf?: number; scope?: string; client_id?: string; sub?: string }
function decodePart(value: string): Buffer {
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}
function parseToken(token: string) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed JWT');
  return {
    header: JSON.parse(decodePart(parts[0]).toString('utf8')) as { alg?: string; kid?: string },
    payload: JSON.parse(decodePart(parts[1]).toString('utf8')) as JwtPayload,
    input: Buffer.from(parts[0] + '.' + parts[1]),
    signature: decodePart(parts[2]),
  };
}
export async function createRemoteAuth(options: RemoteAuthOptions) {
  const issuer = options.issuer.replace(/\/$/, '');
  const resource = options.resource.replace(/\/$/, '');
  const metadataUrl = new URL('/.well-known/oauth-authorization-server', issuer);
  const metadataResponse = await fetch(metadataUrl, { signal: AbortSignal.timeout(10000) });
  if (!metadataResponse.ok) throw new Error(`AuthPlane metadata HTTP ${metadataResponse.status}`);
  const metadata = await metadataResponse.json() as { issuer?: string; jwks_uri?: string };
  if (metadata.issuer !== issuer || !metadata.jwks_uri) throw new Error('AuthPlane issuer or JWKS metadata mismatch');
  let cached: JwkSet | undefined;
  let cachedAt = 0;
  async function getKeys() {
    if (cached && Date.now() - cachedAt < 300000) return cached;
    const response = await fetch(metadata.jwks_uri!, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`JWKS HTTP ${response.status}`);
    cached = await response.json() as JwkSet;
    cachedAt = Date.now();
    return cached;
  }
  const neededScope = options.mode === 'full' ? 'tools/manage' : 'tools/readonly';
  return {
    protectedResourceMetadata: {
      resource,
      authorization_servers: [issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: options.mode === 'full' ? ['tools/readonly', 'tools/manage'] : ['tools/readonly'],
    },
    async authenticate(authorization: string | undefined) {
      const wwwAuthenticate = `Bearer resource_metadata="${new URL('/.well-known/oauth-protected-resource/mcp', resource)}"`;
      const fail = { ok: false as const, wwwAuthenticate };
      if (!authorization?.startsWith('Bearer ')) return fail;
      const token = authorization.slice(7).trim();
      if (!token || token.length > 16384) return fail;
      try {
        const jwt = parseToken(token);
        if (jwt.header.alg !== 'ES256' || !jwt.header.kid) return fail;
        const jwk = (await getKeys()).keys.find(key => key.kid === jwt.header.kid);
        if (!jwk) return fail;
        const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
        const signatureOK = cryptoVerify('sha256', jwt.input, { key: publicKey, dsaEncoding: 'ieee-p1363' }, jwt.signature);
        const now = Math.floor(Date.now() / 1000);
        if (!signatureOK || jwt.payload.iss !== issuer || !jwt.payload.exp || jwt.payload.exp <= now || (jwt.payload.nbf && jwt.payload.nbf > now)) return fail;
        const aud = jwt.payload.aud;
        if (!(Array.isArray(aud) ? aud.includes(resource) : aud === resource)) return fail;
        if (!(jwt.payload.scope || '').split(/\s+/).includes(neededScope)) return fail;
        return { ok: true as const, subject: jwt.payload.sub || jwt.payload.client_id || 'oauth-client' };
      } catch { return fail; }
    },
  };
}
