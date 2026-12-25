// Races the change of an account's address (issue #162) on a served strapi-style app overlaid with
// the email-change bundle: EmailChangeTest holds each order still, this sends them for real. One
// code confirmed many times at once, two accounts confirming one address, a confirmation against a
// change of password, and an account asking many times at once. Serve the app with several workers
// and its mails in a log file:
//
//   MAIL_MAILER=log MAIL_LOG_CHANNEL=single LOG_LEVEL=debug PHP_CLI_SERVER_WORKERS=4 … php artisan serve
//   node email-change-race.mjs http://127.0.0.1:8765/api storage/logs/laravel.log
import { readFileSync } from "node:fs";

const [base, mails, rounds = "8"] = process.argv.slice(2);
if (!base || !mails) throw new Error("usage: email-change-race.mjs <base-url> <mail log> [rounds]");

const PASSWORD = "secret1";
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
const address = (name) => `${name}-${run}@camis.test`;
const register = async (name) => {
  const { status, body } = await send("/auth/local/register", {
    username: `${name}-${run}`,
    email: address(name),
    password: PASSWORD,
  });
  if (status !== 200) throw new Error(`register: ${status} ${JSON.stringify(body)}`);
  return body.jwt;
};
/** Every code mailed so far, in order. */
const codes = () =>
  [...readFileSync(mails, "utf8").matchAll(/\?code=([A-Za-z0-9_-]{43})/g)].map(([, code]) => code);
const ask = (jwt, email) => send("/account/email-change", { email, password: PASSWORD }, jwt);
const asked = async (name, email) => {
  const jwt = await register(name);
  const { status, body } = await ask(jwt, email);
  if (status !== 200) throw new Error(`ask: ${status} ${JSON.stringify(body)}`);
  return { jwt, code: codes().at(-1) };
};
const confirm = (token) => send("/account/email-change/confirm", { token });
const signsIn = async (email, password = PASSWORD) =>
  (await send("/auth/local", { identifier: email, password })).status === 200;

const failures = [];
const seen = { confirmed: 0, changed: 0 };
const check = (what, ok, detail) => {
  if (!ok) failures.push(`${what}: ${JSON.stringify(detail)}`);
};

for (let round = 0; round < Number(rounds); round += 1) {
  const once = await asked(`once${round}`, address(`once-new${round}`));
  const confirmed = await Promise.all(Array.from({ length: 6 }, () => confirm(once.code)));
  check(
    `round ${round}: one of six confirmations of a code succeeds`,
    confirmed.filter(({ status }) => status === 200).length === 1 &&
      confirmed.every(({ status }) => [200, 400].includes(status)),
    confirmed,
  );

  const wanted = address(`wanted${round}`);
  const pair = [await asked(`left${round}`, wanted), await asked(`right${round}`, wanted)];
  const taken = await Promise.all(pair.map(({ code }) => confirm(code)));
  const kept = await Promise.all(
    [`left${round}`, `right${round}`].map((name) => signsIn(address(name))),
  );
  check(
    `round ${round}: one of two accounts gets the address, and the other keeps its own`,
    taken.filter(({ status }) => status === 200).length === 1 &&
      kept.every((signs, i) => signs === (taken[i].status !== 200)),
    [taken, kept],
  );

  const mover = await asked(`mover${round}`, address(`mover-new${round}`));
  const change = () =>
    send(
      "/auth/change-password",
      { currentPassword: PASSWORD, password: "secret2", passwordConfirmation: "secret2" },
      mover.jwt,
    );
  const [moved, changed] = await Promise.all(
    round % 2 === 0 ? [confirm(mover.code), change()] : [change(), confirm(mover.code)].reverse(),
  );
  check(
    `round ${round}: of a confirmation and a change of password at once, one succeeds`,
    (moved.status === 200) !== (changed.status === 200),
    [moved, changed.status],
  );
  seen[moved.status === 200 ? "confirmed" : "changed"] += 1;

  const many = await register(`many${round}`);
  const before = codes().length;
  const answers = await Promise.all(
    Array.from({ length: 4 }, (_, i) => ask(many, address(`many-new${round}-${i}`))),
  );
  const waiting = (await send("/email-changes", undefined, many)).body.data;
  const good = [];
  for (const code of codes().slice(before))
    if ((await confirm(code)).status === 200) good.push(code);
  check(
    `round ${round}: of four changes asked for at once, one waits and one link is good`,
    answers.some(({ status }) => status === 200) && waiting.length === 1 && good.length === 1,
    [answers, waiting, good.length],
  );
}

console.log(JSON.stringify(seen));
for (const failure of failures) console.error(`FAIL ${failure}`);
if (failures.length > 0) process.exit(1);
console.log("EMAIL CHANGE RACE OK");
