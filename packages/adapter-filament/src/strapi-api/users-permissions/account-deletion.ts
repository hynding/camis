import type { IrDocument } from "@camis/ir-schema";
import { ownedRelations, type Role } from "@camis/permissions";
import { PHP_MARKER } from "../../hooks/names";
import { migrationOrder } from "../../migration-order";
import { filamentNames, snakeColumn } from "../../names";
import { runtimePhp } from "../../runtime-php";

export const STRAPI_ACCOUNTS_PATH = "app/Support/StrapiAccounts.php";
export const STRAPI_OWNED_ROWS_PATH = "app/Support/StrapiOwnedRows.php";

/** Deleting an account with the rows it owns, its sessions and tokens, in one transaction. */
export const emitStrapiAccounts = (): string =>
  runtimePhp(new URL(`./php/${STRAPI_ACCOUNTS_PATH}`, import.meta.url));

/**
 * The rows an account owns, per model: the columns of the relations a grant assigns from
 * `user.id`. A type holding a key to another owned type is deleted first (the reverse of the
 * migration order), so that key never refuses the other type's delete.
 */
export const emitStrapiOwnedRows = (doc: IrDocument, roles: Role[]): string => {
  const owned = ownedRelations(doc, roles);
  const types = doc.contentTypes.filter((ct) => ct.builtin === undefined && owned.has(ct.name));
  const entries = migrationOrder(doc, types)
    .order.reverse()
    .map((ct) => {
      const columns = owned.get(ct.name)!.map((field) => `'${snakeColumn(field)}_id'`);
      return `\n        \\App\\Models\\${filamentNames(ct).model}::class => [${columns.join(", ")}],`;
    });
  return `<?php
${PHP_MARKER}

declare(strict_types=1);

namespace App\\Support;

/** The rows an account owns, which StrapiAccounts deletes with it, in the order it deletes them. */
final class StrapiOwnedRows
{
    /** @var array<class-string<\\Illuminate\\Database\\Eloquent\\Model>, list<string>> */
    public const TYPES = [${entries.join("")}${entries.length > 0 ? "\n    " : ""}];
}
`;
};
