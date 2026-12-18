/**
 * What a json field stores, by example: the JSON JavaScript's JSON.stringify writes the value the
 * request's JSON decodes to, as Strapi stores it. A number past a double (1e400) decodes to
 * Infinity, which it writes as null, so the entry is made holding null there. Each target storing
 * a sent json value (the Express target, the Strapi API style under PHP) is tested against these.
 */
export const JSON_STORED_VECTORS: readonly { json: string; stored: string }[] = [
  { json: "1e400", stored: "null" },
  { json: "[1e400]", stored: "[null]" },
  { json: '{"a":-1e400}', stored: '{"a":null}' },
  { json: '[1,{"b":[2,-1e400]}]', stored: '[1,{"b":[2,null]}]' },
  { json: '{"0":1e400,"1":"x"}', stored: '{"0":null,"1":"x"}' },
  { json: '{"a":[1,2],"b":"1e400"}', stored: '{"a":[1,2],"b":"1e400"}' },
];
