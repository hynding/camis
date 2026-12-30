// Races a password change against sign-ins with the old password, refreshes of an old session and a
// second change, on a served strapi-style app: nothing that rested on the old password may outlive
// the change (issue #159). AccountSessionsTest holds each order still; this sends them for real, so
// serve the app with several workers and a database that takes writes at once:
//
//   PHP_CLI_SERVER_WORKERS=4 CAMIS_AUTH_THROTTLE_PER_MINUTE=100000 \
//     CAMIS_AUTH_ADDRESS_THROTTLE_PER_MINUTE=100000 CAMIS_REFRESH_THROTTLE_PER_MINUTE=100000 \
//     CAMIS_JWT_MANAGEMENT=refresh php artisan serve --no-reload
//   node account-race.mjs http://127.0.0.1:8765/api refresh
import { setTimeout as wait } from "node:timers/promises";

const [base, mode = "legacy-support", rounds = "12"] = process.argv.slice(2);
if (!base) throw new Error("usage: account-race.mjs <base-url> [legacy-support|refresh] [rounds]");

const OLD = "secret1";
const NEW = "secret2";
const run = Date.now().toString(36);

const send = async (path, body, jwt) => {
  const response = await fetch(`${base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      ...(jwt === undefined ? {} : { authorization: `Bearer ${jwt}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = await response.json().catch(() => undefined);
  if (response.status === 429 || response.status >= 500)
    throw new Error(`${path}: ${response.status} ${JSON.stringify(answer)}`);
  return { status: response.status, body: answer };
};
const register = async (name) => {
  const username = `${name}-${run}`;
  const { status, body } = await send("/auth/local/register", {
    username,
    email: `${username}@example.test`,
    password: OLD,
  });
  if (status !== 200) throw new Error(`register: ${status} ${JSON.stringify(body)}`);
  return { username, ...body };
};
const signIn = (username, password) => send("/auth/local", { identifier: username, password });
const change = (jwt, password) =>
  send(
    "/auth/change-password",
    { currentPassword: OLD, password, passwordConfirmation: password },
    jwt,
  );
const accepted = async (jwt) => (await send("/users/me", undefined, jwt)).status === 200;

const failures = [];
const seen = { signedIn: 0, refused: 0, refreshed: 0 };

for (let round = 0; round < Number(rounds); round += 1) {
  const { username, jwt } = await register(`racer${round}`);
  let { refreshToken } = (await signIn(username, OLD)).body;
  if ((mode === "refresh") !== (refreshToken !== undefined))
    throw new Error(`the app does not run with CAMIS_JWT_MANAGEMENT=${mode}`);
  let changed = false;
  const issued = [];
  const signingIn = async () => {
    // One more once the change has been answered: refused by then in any case.
    for (let last = false; !last; ) {
      last = changed;
      const { status, body } = await signIn(username, OLD);
      if (status === 200) issued.push({ how: "sign-in", ...body });
      seen[status === 200 ? "signedIn" : "refused"] += 1;
    }
  };
  const refreshing = async () => {
    while (!changed) {
      const { status, body } = await send("/auth/refresh", { refreshToken });
      if (status !== 200) return;
      issued.push({ how: "refresh", ...body });
      seen.refreshed += 1;
      ({ refreshToken } = body);
    }
  };
  const callers = [signingIn(), signingIn(), signingIn()];
  if (mode === "refresh") callers.push(refreshing());
  await wait(40 * (round % 6));
  const answer = await change(jwt, NEW);
  changed = true;
  await Promise.all(callers);
  if (answer.status !== 200) failures.push(`round ${round}: the change answered ${answer.status}`);
  if (!(await accepted(answer.body.jwt)))
    failures.push(`round ${round}: the new session is refused`);
  for (const { how, jwt: token, refreshToken: child } of issued) {
    if (await accepted(token))
      failures.push(`round ${round}: a ${how}'s token outlived the change`);
    if (child && (await send("/auth/refresh", { refreshToken: child })).status === 200)
      failures.push(`round ${round}: a ${how}'s refresh token outlived the change`);
  }
}
if (seen.signedIn === 0 || seen.refused === 0) failures.push("the race met one side only");

for (let round = 0; round < Number(rounds); round += 1) {
  const { username, jwt } = await register(`twice${round}`);
  const choices = ["first choice", "second choice"];
  const answers = await Promise.all(choices.map((password) => change(jwt, password)));
  const made = choices.filter((_, index) => answers[index].status === 200);
  const other = answers.find(({ status }) => status !== 200)?.status;
  // 401 where it came once the other change had ended the session it was sent with.
  if (![400, 401].includes(other))
    failures.push(`round ${round}: of two changes at once, the other answered ${other}`);
  const works = [];
  for (const password of choices)
    if ((await signIn(username, password)).status === 200) works.push(password);
  if (made.length !== 1 || works.join() !== made.join())
    failures.push(`round ${round}: two changes at once: made ${made}, signs in with ${works}`);
}

console.log(`${mode}: ${JSON.stringify(seen)}`);
for (const failure of failures) console.error(`FAIL ${failure}`);
if (failures.length > 0) process.exit(1);
console.log("ACCOUNT RACE OK");
