# Private Android distribution

## Release target

Engineering Director is intended for private, controlled distribution, not public marketplace publication. Google Play submission, a public store listing, store review, and marketplace-specific packaging are not release gates.

Supported distribution paths may include a directly shared APK or a private organizational distribution channel. The chosen channel must preserve artifact integrity, access control, and a clear update/revocation process.

## Required before privately distributing a release build

- Build a release variant from a reviewed, immutable commit.
- Sign the APK with a protected release key. Keep the keystore and passwords out of the repository, CI logs, app bundle, and ordinary developer machines where practical. Document key backup and recovery.
- Verify the APK signature, package identity, version code, artifact checksum, and provenance.
- Replace the Preview-only custom URI callback with a verified Android App Link, including the domain association and the actual release signing certificate fingerprint. The current `engineeringdirector://oauth/callback` scheme is for controlled Preview testing only and must not be used as the production authentication destination.
- Configure the intended private-distribution OAuth client and backend endpoints. Never embed a client secret or server credential in the Android app.
- Install and test the signed release build on physical supported Android devices, including sign-in, callback handling, token refresh, tenant/workspace selection, Eve session recovery, approvals, streaming, interruption, and sign-out.
- Define how recipients are authorized, how updates are delivered, how compromised or obsolete builds are revoked, and how users report failures.

## Explicitly out of scope

- Google Play submission or review.
- Public store listing, screenshots, marketing assets, and public marketplace release operations.
- Play-specific release tracks or store-managed rollout.

## Still required regardless of distribution channel

Private distribution does not reduce the security bar. Authentication, tenant isolation, server-side authorization, secure token storage, signed artifacts, dependency review, backup/restore, and operational recovery remain release requirements.

## Cost and deployment policy

The normal operating path remains free and self-hostable. No paid signing service, hosting tier, provider, model usage, quota increase, or distribution service may be enabled without separate explicit approval for that specific cost. Private distribution does not authorize a production deployment or production database migration.
