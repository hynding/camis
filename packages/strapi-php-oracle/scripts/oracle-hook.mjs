#!/usr/bin/env node
// The strapi-php side of strapi-auth-vectors.mjs --hook, the counterpart of adapter-filament's
// strapi-auth-hook.sh: changes what only an administrator can through strapi-php's admin API and
// reads what only the database knows. The replay sets ORACLE_ORIGIN, ORACLE_ADMIN_JWT and
// ORACLE_DATABASE (the oracle's SQLite file).
// usage: oracle-hook.mjs <the words of strapi-auth-hook.sh>
import { DatabaseSync } from "node:sqlite";

const { ORACLE_ORIGIN: origin, ORACLE_ADMIN_JWT: jwt, ORACLE_DATABASE: database } = process.env;
if (origin === undefined || jwt === undefined || database === undefined) {
  console.error("oracle-hook.mjs needs ORACLE_ORIGIN, ORACLE_ADMIN_JWT and ORACLE_DATABASE");
  process.exit(2);
}

const admin = async (method, path, body) => {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
  return text === "" ? undefined : JSON.parse(text);
};

const sql = (query, ...params) => {
  const db = new DatabaseSync(database);
  try {
    return db.prepare(query).all(...params);
  } finally {
    db.close();
  }
};
const value = (query, ...params) => {
  const row = sql(query, ...params)[0];
  return row === undefined ? "" : String(Object.values(row)[0] ?? "");
};

const roleId = (type) => value("SELECT id FROM up_roles WHERE type = ?", type);

/** Turns on each action (`api::book.book.find`, `plugin::users-permissions.user.create`) for a role. */
const grant = async (type, actions) => {
  const id = roleId(type);
  const { role } = await admin("GET", `/users-permissions/roles/${id}`);
  for (const action of actions) {
    const [scope, rest] = action.split(/\.(.+)/);
    const [controller, name] = rest.split(".");
    const entry = role.permissions?.[scope]?.controllers?.[controller]?.[name];
    if (entry === undefined) throw new Error(`role ${type} has no action ${action}`);
    entry.enabled = true;
  }
  await admin("PUT", `/users-permissions/roles/${id}`, {
    name: role.name,
    description: role.description,
    type: role.type,
    permissions: role.permissions,
  });
};

const tokenId = async (path, name) => {
  const { data } = await admin("GET", path);
  const token = data.find((t) => t.name === name);
  if (token === undefined) throw new Error(`no token named ${name} at ${path}`);
  return token.id;
};

const lookups = {
  reset: (username) =>
    value("SELECT reset_password_token FROM up_users WHERE username = ?", username),
  confirmation: (username) =>
    value("SELECT confirmation_token FROM up_users WHERE username = ?", username),
  user: (username) => value("SELECT id FROM up_users WHERE username = ?", username),
  role: (type) => roleId(type),
};

// Tables strapi-php keeps expiry in, as Unix milliseconds.
const expire = (table, name) =>
  sql(`UPDATE ${table} SET expires_at = ? WHERE name = ?`, Date.now() - 60_000, name);

const hooks = {
  lookup: async (kind, name) => lookups[kind](name),
  settings: async (json) => {
    const { settings } = await admin("GET", "/users-permissions/advanced");
    await admin("PUT", "/users-permissions/advanced", { ...settings, ...JSON.parse(json) });
  },
  provider: async (name, json) => {
    const providers = await admin("GET", "/users-permissions/providers");
    providers[name] = { ...providers[name], ...JSON.parse(json) };
    await admin("PUT", "/users-permissions/providers", { providers });
  },
  block: async (username) =>
    void sql("UPDATE up_users SET blocked = 1 WHERE username = ?", username),
  allow: async (action) => grant("authenticated", [`plugin::users-permissions.user.${action}`]),
  role: async (type, ...actions) => grant(type, actions),
  token: async (name, type, ...permissions) =>
    (
      await admin("POST", "/admin/api-tokens", {
        name,
        type,
        permissions,
        lifespan: null,
        description: "",
      })
    ).data.accessKey,
  expire: async (name) => void expire("strapi_api_tokens", name),
  revoke: async (name) =>
    void (await admin("DELETE", `/admin/api-tokens/${await tokenId("/admin/api-tokens", name)}`)),
  regenerate: async (name) =>
    (
      await admin(
        "POST",
        `/admin/api-tokens/${await tokenId("/admin/api-tokens", name)}/regenerate`,
      )
    ).data.accessKey,
  "transfer-token": async (name, ...permissions) =>
    (
      await admin("POST", "/admin/transfer/tokens", {
        name,
        permissions,
        lifespan: null,
        description: "",
      })
    ).data.accessKey,
  "transfer-expire": async (name) => void expire("strapi_transfer_tokens", name),
  "transfer-revoke": async (name) =>
    void (await admin(
      "DELETE",
      `/admin/transfer/tokens/${await tokenId("/admin/transfer/tokens", name)}`,
    )),
  "transfer-regenerate": async (name) =>
    (
      await admin(
        "POST",
        `/admin/transfer/tokens/${await tokenId("/admin/transfer/tokens", name)}/regenerate`,
      )
    ).data.accessKey,
  webhook: async (name, url, headers, ...events) =>
    void (await admin("POST", "/admin/webhooks", {
      name,
      url,
      headers: JSON.parse(headers),
      events,
    })),
  "webhook-disable": async (name) => {
    const { data } = await admin("GET", "/admin/webhooks");
    const hook = data.find((w) => w.name === name);
    const { name: n, url, headers, events } = hook;
    await admin("PUT", `/admin/webhooks/${hook.id}`, {
      name: n,
      url,
      headers,
      events,
      isEnabled: false,
    });
  },
};

const [verb, ...args] = process.argv.slice(2);
const hook = hooks[verb];
if (hook === undefined) {
  console.error(`unknown hook ${verb}`);
  process.exit(1);
}
const out = await hook(...args);
if (out !== undefined) process.stdout.write(String(out));
