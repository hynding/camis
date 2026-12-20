import { basename } from "node:path";
import { PROTECTED_RECORD_PATH, type GenerationResult } from "@camis/adapter-kernel";
import type { CapabilityGap } from "@camis/ir-schema";
import { validate } from "@camis/ir-core";
import { parseRolesFile, validateBundle, type Role } from "@camis/permissions";
import type { Io } from "../io";
import { loadConfig, type TargetConfig } from "../config";
import { adapterFor } from "../registry";
import {
  warnUnlistedAuthProvider,
  warnUnpatchedEarly,
  warnUnpatchedEndpointCors,
  warnUnpatchedHttpSecurity,
} from "./scaffold";
import { locStr } from "./validate";

/** Each notice a target gives, which is no gap: a step before a project takes the output. */
export const printNotices = (io: Io, target: string, notices: readonly string[]): void => {
  for (const notice of notices) io.out(`⚠ ${target}: ${notice}`);
};

export const printGaps = (io: Io, gaps: CapabilityGap[]): boolean => {
  let hasError = false;
  for (const g of gaps) {
    if (g.severity === "error") hasError = true;
    io.out(`  ⚠ ${g.feature} @ ${locStr(g.location)} — ${g.message}`);
  }
  return hasError;
};

export const generateCommand = async (
  configPath: string,
  io: Io,
  opts: {
    write: boolean;
    /** Called with each target's generation, before it is written (camis upgrade's preview). */
    onResult?: (target: TargetConfig, result: GenerationResult) => Promise<void>;
  },
): Promise<number> => {
  const cfg = await loadConfig(io, configPath);
  if (!cfg.ok) {
    io.out(`✗ config: ${cfg.error}`);
    return 1;
  }

  let irRaw: unknown;
  try {
    irRaw = JSON.parse(await io.readFile(cfg.value.ir));
  } catch (e) {
    io.out(`✗ cannot read IR ${cfg.value.ir}: ${(e as Error).message}`);
    return 1;
  }
  const validated = validate(irRaw);
  if (!validated.ok) {
    for (const e of validated.errors) io.out(`✗ [${e.code}] ${locStr(e.location)} — ${e.message}`);
    return 1;
  }
  const document = validated.value;

  let roles: Role[] = [];
  let defaultRole: string | undefined;
  if (cfg.value.roles !== undefined) {
    let rolesRaw: unknown;
    try {
      rolesRaw = JSON.parse(await io.readFile(cfg.value.roles));
    } catch (e) {
      io.out(`✗ cannot read roles ${cfg.value.roles}: ${(e as Error).message}`);
      return 1;
    }
    const parsed = parseRolesFile(rolesRaw);
    if (!parsed.ok) {
      io.out(`✗ roles: ${parsed.issues.join("; ")}`);
      return 1;
    }
    const bundle = validateBundle({
      document,
      roles: parsed.value.roles,
      ...(parsed.value.defaultRole !== undefined ? { defaultRole: parsed.value.defaultRole } : {}),
    });
    if (!bundle.ok) {
      for (const e of bundle.errors) io.out(`✗ [${e.code}] ${locStr(e.location)} — ${e.message}`);
      return 1;
    }
    roles = bundle.value.roles;
    defaultRole = bundle.value.defaultRole;
  }

  let exit = 0;
  for (const t of cfg.value.targets) {
    const projectName = t.projectName ?? basename(t.out);
    const result = adapterFor(t).generate(
      { document, roles, ...(defaultRole !== undefined ? { defaultRole } : {}) },
      {
        projectName,
        ...(t.apiStyle !== undefined ? { apiStyle: t.apiStyle } : {}),
        ...(t.storageLayout !== undefined ? { storageLayout: t.storageLayout } : {}),
        ...(t.alwaysPopulateComponents !== undefined
          ? { alwaysPopulateComponents: t.alwaysPopulateComponents }
          : {}),
        ...(t.graphql !== undefined ? { graphql: t.graphql } : {}),
        ...(t.documentation !== undefined ? { documentation: t.documentation } : {}),
        ...(t.embed !== undefined ? { embed: t.embed } : {}),
      },
    );
    const errorGap = printGaps(io, result.gaps.gaps);
    printNotices(io, t.target, result.notices ?? []);
    if (errorGap) {
      io.out(`✗ ${t.target}: aborted — unrepresentable feature (error gap)`);
      exit = 1;
      continue;
    }
    await opts.onResult?.(t, result);
    if (opts.write) {
      if (t.embed === undefined) {
        await io.materialize(result, t.out);
      } else {
        // The app is the host's: a path it already holds is never written over.
        try {
          await io.materialize(result, t.out, { claimExisting: false });
        } catch (e) {
          io.out(`✗ ${t.target}: ${(e as Error).message}`);
          exit = 1;
          continue;
        }
      }
      const protectedDir = t.protected ?? cfg.value.protected;
      if (protectedDir !== undefined) {
        const mirrored = await io.mirror(protectedDir, t.out, result.manifest.files);
        io.out(
          `✓ ${t.target}: mirrored ${protectedDir} → ${t.out} (${mirrored.copied.length} files)`,
        );
        for (const path of mirrored.removed) {
          io.out(
            `✓ ${t.target}: removed ${path}, mirrored before and no longer in ${protectedDir}`,
          );
        }
        for (const path of mirrored.keptChanged) {
          io.out(
            `⚠ ${t.target}: kept ${path}, mirrored before and no longer in ${protectedDir}, since it changed in ${t.out}; delete it by hand if it is not needed`,
          );
        }
        for (const path of mirrored.replacedGenerated) {
          io.out(
            `⚠ ${t.target}: ${protectedDir}/${path} replaces the file camis generates at ${path}; compare the two after each camis upgrade`,
          );
        }
        for (const path of mirrored.skippedLinks) {
          io.out(
            `⚠ ${t.target}: ${protectedDir}/${path} is a link, not copied: protect the file itself`,
          );
        }
        for (const path of mirrored.refusedRecorded) {
          io.out(
            `⚠ ${t.target}: ${t.out}/${PROTECTED_RECORD_PATH} names ${path}, which no mirror writes (outside the output, not a plain path, or through a link): not deleted`,
          );
        }
      }
      io.out(`✓ ${t.target}: wrote ${result.files.length} files → ${t.out}`);
    } else {
      io.out(`${t.target}: ${result.files.length} files → ${t.out} (dry-run)`);
    }
    if (t.target === "filament") {
      await warnUnlistedAuthProvider(io, result, t.out);
      await warnUnpatchedEndpointCors(io, result, t.out);
      await warnUnpatchedHttpSecurity(io, result, t.out);
      await warnUnpatchedEarly(io, result, t.out);
    }
  }
  return exit;
};
