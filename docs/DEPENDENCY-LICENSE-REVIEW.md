# Dependency license review

## Latest inventory

The CI inventory generated on 2026-12-24 reported 294 package records across 16 license expressions. The report is generated from the lockfile dependency graph with `pnpm licenses list --json` and is attached to each CI run as the `engineering-director-dependency-licenses` artifact.

The inventory is a dependency-graph report, not proof that every listed optional or platform-specific package is present in every runtime image. Before redistribution, compare the report with the actual production/self-hosted image and the Android artifact contents.

## Packages flagged for human review

The latest inventory flagged these non-default or alternative license expressions:

| Package | Version | Reported license | Review focus |
|---|---:|---|---|
| `@img/sharp-libvips-linux-x64` | 1.3.5 | LGPL-3.0-or-later | Confirm whether included in the redistributed runtime image; review applicable LGPL notices and relinking/source obligations. |
| `@img/sharp-libvips-linuxmusl-x64` | 1.3.5 | LGPL-3.0-or-later | Platform-specific optional dependency; confirm whether shipped. |
| `node-liblzma` | 2.2.0 | LGPL-3.0 | Confirm whether installed/shipped; review applicable LGPL obligations. |
| `lightningcss` | 1.33.0 | MPL-2.0 | Preserve notices; review source obligations if MPL-covered files are modified and distributed. |
| `lightningcss-linux-x64-gnu` | 1.33.0 | MPL-2.0 | Platform-specific optional dependency; confirm whether shipped. |
| `lightningcss-linux-x64-musl` | 1.33.0 | MPL-2.0 | Platform-specific optional dependency; confirm whether shipped. |
| `caniuse-lite` | 1.0.30001835 | CC-BY-4.0 | Preserve required attribution and notices. |
| `argparse` | 2.0.1 | Python-2.0 | Confirm required notices/attribution. |
| `expand-template` | 2.0.3 | MIT OR WTFPL | Document the license option relied upon. |
| `json-schema` | 0.4.0 | AFL-2.1 OR BSD-3-Clause | Document the license option relied upon. |

The report also includes common permissive licenses such as MIT, Apache-2.0, BSD, and ISC. This table is a triage list, not a legal conclusion that a package is incompatible.

## Release requirements

- Keep the generated inventory attached to CI and retain the exact lockfile revision that produced it.
- Review the actual dependency set in each redistributed artifact, including optional dependencies and platform-specific native libraries.
- Include third-party notices and required attributions in the private distribution package.
- For LGPL/MPL components actually shipped, verify applicable source, notice, modification, and relinking obligations before distributing the binary/container.
- Record the selected option for dual-license expressions.
- Have a qualified reviewer resolve obligations before external redistribution. This document is engineering triage, not legal advice.

## Automated policy

`pnpm audit:licenses` continues to fail on missing or unrecognized license declarations. It now also emits a separate `policyReview` list for copyleft, attribution, and unusual/alternative expressions. These flags are deliberately non-blocking until a human determines actual artifact inclusion and obligations. The classifier is covered by `pnpm test:license-policy`.
