import { describe, expect, it } from "vitest";
import { askQuestion, generateSql, runSql, type FetchLike, type HttpResponseLike, type ResolveHostnameLike } from "../src/operations";
import { askQuestionInputSchema, generateSqlInputSchema, runSqlInputSchema, type VannaSecrets } from "../src/schemas";

class FakeHeaders {
  get(_name: string): string | null {
    return "application/json";
  }
}

class FakeResponse implements HttpResponseLike {
  readonly headers = new FakeHeaders();

  constructor(readonly url: string, readonly status: number, private readonly body: unknown) {}

  async text(): Promise<string> {
    return JSON.stringify(this.body);
  }
}

const secrets: VannaSecrets = { baseUrl: "https://vanna.example.com", apiKey: "test-key" };
const publicResolver: ResolveHostnameLike = async () => ["93.184.216.34"];

type FetchCall = {
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
  pinnedAddress?: string;
  pinnedAddressFamily?: 4 | 6;
};

function queueFetch(responses: FakeResponse[], calls: FetchCall[] = []): FetchLike {
  return async (url, init) => {
    const pinning = init as typeof init & { pinnedAddress?: string; pinnedAddressFamily?: 4 | 6 };
    calls.push({
      url,
      body: JSON.parse(init.body) as Record<string, unknown>,
      headers: init.headers,
      pinnedAddress: pinning.pinnedAddress,
      pinnedAddressFamily: pinning.pinnedAddressFamily,
    });
    const response = responses.shift();
    if (!response) throw new Error(`Unexpected URL: ${url}`);
    return response;
  };
}

describe("Vanna.AI operations", () => {
  it("generates SQL with bearer auth and ignores unsafe extra payload keys", async () => {
    const calls: FetchCall[] = [];
    const result = await generateSql(
      generateSqlInputSchema.parse({
        question: "total revenue by month",
        extraPayload: { database: "analytics", endpoint: "https://ignored.example.com", token: "ignored" },
      }),
      secrets,
      {
        fetch: queueFetch([new FakeResponse("https://vanna.example.com/api/v0/generate_sql", 200, { id: "q1", sql: "select month, sum(revenue) from orders group by month" })], calls),
        resolveHostname: publicResolver,
      },
    );

    expect(result.success).toBe(true);
    expect(result.id).toBe("q1");
    expect(result.sql).toContain("sum(revenue)");
    expect(calls[0]?.url).toBe("https://vanna.example.com/api/v0/generate_sql");
    expect(calls[0]?.headers.authorization).toBe("Bearer test-key");
    expect(calls[0]?.body).toMatchObject({ question: "total revenue by month", database: "analytics" });
    expect(calls[0]?.body.endpoint).toBeUndefined();
    expect(calls[0]?.body.token).toBeUndefined();
  });

  it("passes the validated Vanna DNS address to the fetch layer for connection pinning", async () => {
    const calls: FetchCall[] = [];
    await generateSql(generateSqlInputSchema.parse({ question: "total revenue" }), secrets, {
      fetch: queueFetch([new FakeResponse("https://vanna.example.com/api/v0/generate_sql", 200, { sql: "select 1" })], calls),
      resolveHostname: publicResolver,
    });

    expect(calls[0]).toMatchObject({
      url: "https://vanna.example.com/api/v0/generate_sql",
      pinnedAddress: "93.184.216.34",
      pinnedAddressFamily: 4,
    });
  });

  it("blocks hostnames if any resolved Vanna address is private before fetching", async () => {
    const calls: FetchCall[] = [];
    await expect(
      generateSql(generateSqlInputSchema.parse({ question: "anything" }), secrets, {
        fetch: queueFetch([], calls),
        resolveHostname: async () => ["93.184.216.34", "127.0.0.1"],
      }),
    ).rejects.toThrow(/Blocked non-public Vanna address/);
    expect(calls).toEqual([]);
  });

  it("runs SQL and normalizes object rows", async () => {
    const result = await runSql(
      runSqlInputSchema.parse({ sql: "select 1 as count", requestId: "q1" }),
      secrets,
      {
        fetch: queueFetch([
          new FakeResponse("https://vanna.example.com/api/v0/run_sql", 200, {
            columns: ["count"],
            rows: [{ count: 1 }],
          }),
        ]),
        resolveHostname: publicResolver,
      },
    );

    expect(result.columns).toEqual(["count"]);
    expect(result.rows).toEqual([{ count: 1 }]);
    expect(result.rowCount).toBe(1);
  });

  it("can generate and execute SQL in one askQuestion flow", async () => {
    const calls: FetchCall[] = [];
    const result = await askQuestion(
      askQuestionInputSchema.parse({ question: "top customers", executeSql: true }),
      secrets,
      {
        fetch: queueFetch(
          [
            new FakeResponse("https://vanna.example.com/api/v0/generate_sql", 200, { id: "q2", text: "select name from customers limit 2" }),
            new FakeResponse("https://vanna.example.com/api/v0/run_sql", 200, { columns: ["name"], data: [["Ada"], ["Lin"]] }),
          ],
          calls,
        ),
        resolveHostname: publicResolver,
      },
    );

    expect(result.sql.sql).toBe("select name from customers limit 2");
    expect(result.result?.rows).toEqual([{ name: "Ada" }, { name: "Lin" }]);
    expect(calls.map((call) => call.url)).toEqual([
      "https://vanna.example.com/api/v0/generate_sql",
      "https://vanna.example.com/api/v0/run_sql",
    ]);
  });

  it("blocks private Vanna server addresses before fetching", async () => {
    await expect(
      generateSql(generateSqlInputSchema.parse({ question: "anything" }), { baseUrl: "https://127.0.0.1" }, {
        fetch: queueFetch([]),
        resolveHostname: publicResolver,
      }),
    ).rejects.toThrow(/Blocked non-public Vanna address/);
  });

  it("requires HTTPS base URLs", async () => {
    await expect(
      generateSql(generateSqlInputSchema.parse({ question: "anything" }), { baseUrl: "http://vanna.example.com" }, {
        fetch: queueFetch([]),
        resolveHostname: publicResolver,
      }),
    ).rejects.toThrow(/must use https/);
  });
});
