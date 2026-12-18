/**
 * How a json field's maxBytes counts a value, by example: the bytes of its JSON in UTF-8 as
 * JavaScript's JSON.stringify writes the value the request's JSON decodes to. Each target that
 * checks maxBytes (the Express target, the Strapi API style's validator under PHP) is tested
 * against every vector, so they count alike: a number as JavaScript writes it (1e+21, 0 for -0.0,
 * 10 for 10.0, null for one past a double such as 1e400), an object as an object even where its
 * keys run 0, 1, ..., and no slash, non-ASCII character or line terminator escaped.
 */
export const JSON_BYTES_VECTORS: readonly { json: string; bytes: number }[] = [
  { json: '{"a":"éééé"}', bytes: 16 },
  { json: '"a/b"', bytes: 5 },
  { json: '"\\u2028"', bytes: 5 },
  { json: '["😀"]', bytes: 8 },
  { json: '"a\\"b\\\\c\\u0001"', bytes: 15 },
  { json: "1e21", bytes: 5 },
  { json: "1000000000000000000000000000000", bytes: 5 },
  { json: "123456789012345678901", bytes: 21 },
  { json: "1.7976931348623157e308", bytes: 23 },
  { json: "-1.25e+30", bytes: 9 },
  { json: "1.5e-7", bytes: 6 },
  { json: "-1e-7", bytes: 5 },
  { json: "5e-324", bytes: 6 },
  { json: "0.000001", bytes: 8 },
  { json: "0.00001", bytes: 7 },
  { json: "1e17", bytes: 18 },
  { json: "123.456", bytes: 7 },
  { json: "0.1", bytes: 3 },
  { json: "-0.0", bytes: 1 },
  { json: "10.0", bytes: 2 },
  { json: "100", bytes: 3 },
  { json: "-5", bytes: 2 },
  { json: "[1.0,2.50,-3]", bytes: 10 },
  { json: '{"x":1E2,"y":[true,false,null]}', bytes: 31 },
  { json: "[]", bytes: 2 },
  { json: "{}", bytes: 2 },
  { json: '{"0":"aaaaaaaaaaaa","1":"bbbbbbbbbbb"}', bytes: 38 },
  { json: '{"1":"a","0":"b"}', bytes: 17 },
  { json: '{"0":[1.0,{"0":2.5}]}', bytes: 19 },
  { json: "[1e400]", bytes: 6 },
  { json: '{"a":-1e400}', bytes: 10 },
];
