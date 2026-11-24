import { extractJson } from "./json.ts";
import { loadAiProfiles } from "../../config/ai-providers.ts";
import { priceUsd } from "./pricing.ts";

const claude = loadAiProfiles().claude.rates;

describe("Claude provider helpers", () => {
  it("extracts the JSON object from plain, fenced or prefixed text", () => {
    expect(extractJson('{"roles":[{"title":"A"}]}')).toEqual({ roles: [{ title: "A" }] });
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Here is the research I found.\n{"cadreFull":"ANM"}')).toEqual({ cadreFull: "ANM" });
  });

  it("returns null when there is no valid JSON, so the step reports AI_OUTPUT_INVALID", () => {
    expect(extractJson("I could not find a JD.")).toBeNull();
    expect(extractJson('{"roles": [')).toBeNull();
  });

  it("prices calls by tier from the configured rates", () => {
    // ai-providers.json: Claude Sonnet 5.5 on both tiers, $2 / $10 per million tokens
    expect(priceUsd(claude, "complex", { inputTokens: 1_000_000, outputTokens: 100_000 })).toBeCloseTo(3);
    expect(priceUsd(claude, "default", { inputTokens: 500_000, outputTokens: 50_000 })).toBeCloseTo(1.5);
  });

  it("prices cache reads and writes at their own rates and adds the web search fee", () => {
    // 1M input of which 600K cache reads ($0.20) and 200K cache writes (1.25 x $2); 5 searches at $10 per 1,000
    const usd = priceUsd(claude, "complex", { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 600_000, cacheWriteTokens: 200_000, webSearches: 5 });
    expect(usd).toBeCloseTo(0.2 * 2 + 0.6 * 0.2 + 0.2 * 2 * 1.25 + 0.05);
  });
});

describe("extractJson tolerance", () => {
  it("reads past braces in a preamble and inside strings, and ignores a remark after the object", () => {
    expect(extractJson('Ladders for {C1}:\n{"ladders":[{"code":"C1","levels":[{"label":"Uses {x}","desc":"a"}]}]}\nNote: done {ok}')).toEqual({
      ladders: [{ code: "C1", levels: [{ label: "Uses {x}", desc: "a" }] }],
    });
  });

  it("repairs raw line breaks inside strings and trailing commas", () => {
    expect(extractJson('{"label":"Line one\nline two","levels":[1,2,],}')).toEqual({ label: "Line one\nline two", levels: [1, 2] });
  });

  it("still refuses an unescaped quote inside a string, and says where", async () => {
    const { jsonProblem } = await import("./json.ts");
    const bad = '{"desc":"Explains the "five cleans" to mothers"}';
    expect(extractJson(bad)).toBeNull();
    expect(jsonProblem(bad)).toMatch(/near/);
    expect(jsonProblem("")).toBe("the answer was empty");
  });
});

describe("Claude structured output", () => {
  it("enforces the JSON shape for fixed-shape tasks, but not for research (web search) or activities (free-key postings)", async () => {
    const { structuredFormat } = await import("./claude.ts");
    const { laddersOutput, activitiesOutput } = await import("../../services/ai/schemas.ts");
    const format = structuredFormat("ladders", laddersOutput);
    expect(format?.type).toBe("json_schema");
    expect(JSON.stringify(format?.schema)).toContain('"required":["code","levels"]');
    expect(structuredFormat("research", laddersOutput)).toBeNull();
    expect(structuredFormat("activities", activitiesOutput)).toBeNull();
    expect(structuredFormat("ladders", undefined)).toBeNull();
  });
});

describe("Claude web search citations", () => {
  it("collects retrieved and cited pages once each, skipping anything that is not a web link", async () => {
    const { searchCitations } = await import("./claude.ts");
    const content = [
      { type: "server_tool_use", name: "web_search" },
      {
        type: "web_search_tool_result",
        content: [
          { type: "web_search_result", url: "https://nhm.gov.in/a.pdf", title: "ASHA guidelines" },
          { type: "web_search_result", url: "javascript:alert(1)", title: "bad" },
        ],
      },
      { type: "web_search_tool_result", content: { type: "web_search_tool_result_error", error_code: "unavailable" } },
      { type: "text", text: "…", citations: [{ type: "web_search_result_location", url: "https://nhm.gov.in/a.pdf", title: "ASHA guidelines" }, { url: "https://mohfw.gov.in/b", title: "IPHS" }] },
    ];
    expect(searchCitations(content)).toEqual([
      { url: "https://nhm.gov.in/a.pdf", title: "ASHA guidelines" },
      { url: "https://mohfw.gov.in/b", title: "IPHS" },
    ]);
  });
});

describe("Claude prompt caching", () => {
  it("sends the part before the cache break as a cached block, and the rest after it", async () => {
    const { promptContent } = await import("./claude.ts");
    const { CACHE_BREAK } = await import("./types.ts");
    expect(promptContent(`SHARED RULES${CACHE_BREAK}BATCH 1`)).toEqual([
      { type: "text", text: "SHARED RULES", cache_control: { type: "ephemeral" } },
      { type: "text", text: "BATCH 1" },
    ]);
  });

  it("sends a prompt without a cache break as plain text", async () => {
    const { promptContent } = await import("./claude.ts");
    expect(promptContent("ONE CALL")).toBe("ONE CALL");
  });
});

describe("Claude live progress (research)", () => {
  it("reports each web search, its pages and the start of the answer, once each", async () => {
    const { EventEmitter } = await import("node:events");
    const { watchActivity } = await import("./claude.ts");
    const stream = new EventEmitter();
    const seen: unknown[] = [];
    watchActivity(stream as never, (a) => seen.push(a));
    stream.emit("contentBlock", { type: "thinking" });
    stream.emit("contentBlock", { type: "server_tool_use", input: { query: "ASHA job responsibilities Karnataka" } });
    stream.emit("contentBlock", { type: "web_search_tool_result", content: [
      { url: "https://www.nhm.gov.in/a" }, { url: "https://nhsrcindia.org/b" }, { url: "https://nhm.gov.in/c" },
    ] });
    stream.emit("streamEvent", { type: "content_block_start", content_block: { type: "text" } });
    stream.emit("streamEvent", { type: "content_block_start", content_block: { type: "text" } });
    expect(seen).toEqual([
      { kind: "search", query: "ASHA job responsibilities Karnataka" },
      { kind: "results", count: 3, sites: ["nhm.gov.in", "nhsrcindia.org"] },
      { kind: "writing" },
    ]);
  });

  it("never lets a failing progress listener break the call", async () => {
    const { EventEmitter } = await import("node:events");
    const { watchActivity } = await import("./claude.ts");
    const stream = new EventEmitter();
    watchActivity(stream as never, () => { throw new Error("progress write failed"); });
    expect(() => stream.emit("streamEvent", { type: "content_block_start", content_block: { type: "text" } })).not.toThrow();
  });
});

describe("research progress messages", () => {
  it("reads as the user will see them", async () => {
    const { JOB_MESSAGES } = await import("../../services/queue/job-messages.ts");
    expect(JOB_MESSAGES.researchSearch("ASHA duties Karnataka", 1, 3)).toBe("Searching: ASHA duties Karnataka (1 of 3)…");
    expect(JOB_MESSAGES.researchSearch("ASHA duties", 1, 1)).toBe("Searching: ASHA duties…");
    expect(JOB_MESSAGES.researchResults(4, ["nhm.gov.in", "nhsrcindia.org", "mohfw.gov.in"])).toBe("Read 4 pages, e.g. nhm.gov.in, nhsrcindia.org…");
    expect(JOB_MESSAGES.researchResults(1, [])).toBe("Read 1 page…");
  });
});
