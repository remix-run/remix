import type { OAuthProvider } from '../provider.ts'

import { createOIDCProvider, type OIDCAuthProviderOptions, type OIDCAuthProfile } from './oidc.ts'

/**
 * Profile claims returned by the built-in Microsoft auth provider.
 */
export interface MicrosoftAuthProfile extends OIDCAuthProfile {
  /** Microsoft tenant identifier, when available. */
  tid?: string
  /** Stable Microsoft object identifier, when available. */
  oid?: string
  /** Preferred username returned by Microsoft, when available. */
  preferred_username?: string
}

/**
 * Options for creating the built-in Microsoft auth provider.
 */
export interface MicrosoftAuthProviderOptions extends Omit<
  OIDCAuthProviderOptions<MicrosoftAuthProfile, 'microsoft'>,
  'name' | 'issuer'
> {
  /**
   * Microsoft tenant alias, domain, or GUID (default `common`). For a tenant domain,
   * use a trusted source for the tenant when supplying discovery or metadata overrides.
   */
  tenant?: 'common' | 'organizations' | 'consumers' | string
}

/**
 * Creates a Microsoft identity platform provider backed by the shared OIDC runtime.
 *
 * @param options Microsoft client settings and optional tenant selection.
 * @returns An OAuth provider that can be passed to `startExternalAuth()` and `finishExternalAuth()`.
 */
export function createMicrosoftAuthProvider(
  options: MicrosoftAuthProviderOptions,
): OAuthProvider<MicrosoftAuthProfile, 'microsoft'> {
  let tenant = (options.tenant ?? 'common').toLowerCase()
  if (!/^[a-z0-9.-]+$/.test(tenant) || tenant === '.' || tenant === '..') {
    throw new Error('Invalid Microsoft tenant.')
  }

  let issuer = `https://login.microsoftonline.com/${tenant}/v2.0`
  let providerOptions: OIDCAuthProviderOptions<MicrosoftAuthProfile, 'microsoft'> = {
    ...options,
    name: 'microsoft',
    issuer,
  }
  let hasMetadataOverride = providerOptions.discoveryUrl != null || providerOptions.metadata != null

  return createOIDCProvider(providerOptions, {
    matchesMetadataIssuer(value) {
      if (tenant === 'common' || tenant === 'organizations') {
        return value === 'https://login.microsoftonline.com/{tenantid}/v2.0'
      }
      if (tenant === 'consumers') {
        // Microsoft publishes the personal-account tenant GUID as the issuer for `consumers`.
        // https://learn.microsoft.com/en-us/entra/identity-platform/access-tokens#validate-the-issuer
        return (
          value === 'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0'
        )
      }
      if (tenant.includes('.')) {
        // Only Microsoft's default discovery resolves the domain to its tenant GUID.
        // An explicit override relies on the application's choice of trusted metadata.
        if (hasMetadataOverride) return true

        return /^https:\/\/login\.microsoftonline\.com\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/v2\.0$/.test(
          value,
        )
      }
      return value === issuer
    },
  })
}
