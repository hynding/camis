# Changelog

strapi-plugin-camis's major is the Strapi major it runs on; its minor and patch are its own
([docs/RELEASING.md](../../docs/RELEASING.md)).

## [Unreleased]

### Added

- The fleet health report at `/api/_fleet/health`, as a CAMIS app answers it, once `FLEET_INSTANCE`
  and `FLEET_GROUP` are set, so a Strapi instance can be part of a `camis fleet`
  ([docs/FLEET.md](../../docs/FLEET.md)).

## [5.0.0] - 2026-12-12

First tagged release, numbered for Strapi 5 (it was 0.1.0 untagged). Push a Strapi project's
content, media and settings to CAMIS, pull them back, and check what of its content model CAMIS has
nowhere to put.
