import { describe, expect, it } from "vitest";
import { parseRunnerOutput } from "./runner-output";

describe("parseRunnerOutput", () => {
  it("reads a passing populate run", () => {
    expect(parseRunnerOutput("populate", "POPULATE VECTORS OK (53 checks)\n", 0)).toEqual({
      name: "populate",
      passed: 53,
      failed: 0,
      failures: [],
    });
  });

  it("reads each failure's want and got", () => {
    const out = [
      "FAIL connect an unknown documentId",
      '  want {"locale":""}',
      '  got  {"locale":"null"}',
      "POPULATE VECTORS: 1 of 53 failed",
    ].join("\n");
    expect(parseRunnerOutput("populate", out, 1)).toEqual({
      name: "populate",
      passed: 52,
      failed: 1,
      failures: [
        { check: "connect an unknown documentId", want: '{"locale":""}', got: '{"locale":"null"}' },
      ],
    });
  });

  it("reads the auth runner's count line", () => {
    const out =
      'FAIL users\n  want {"status":200}\n  got  {"status":403}\n9 of 92 auth vectors failed\n';
    expect(parseRunnerOutput("auth", out, 1)).toMatchObject({ passed: 83, failed: 9 });
  });

  it("reads the MCP runner's marks", () => {
    const out =
      '✗ list tools\n  expected {"a":1}\n  received {"a":2}\n1 of 40 MCP vectors failed\n';
    expect(parseRunnerOutput("mcp", out, 1)).toEqual({
      name: "mcp",
      passed: 39,
      failed: 1,
      failures: [{ check: "list tools", want: '{"a":1}', got: '{"a":2}' }],
    });
  });

  it("counts a runner that stopped without a count as one failure carrying its last lines", () => {
    const out = 'SEED FAIL authors:Ann (400): {"error":"x"}\n';
    expect(parseRunnerOutput("populate", out, 1)).toEqual({
      name: "populate",
      passed: 0,
      failed: 1,
      failures: [
        {
          check: "runner stopped (exit 1)",
          want: "a count of checks",
          got: 'SEED FAIL authors:Ann (400): {"error":"x"}',
        },
      ],
    });
  });
});
