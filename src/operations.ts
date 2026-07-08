import { lookup } from "node:dns/promises";
import net from "node:net";
import type {
  AskQuestionInput,
  AskQuestionOutput,
  GenerateSqlInput,
  GenerateSqlOutput,
  RunSqlInput,
  RunSqlOutput,
  VannaSecrets,
} from "./schemas";

const DEFAULT_TIMEOUT_MS = 15_000;
const BLOCKED_EXTRA_KEYS = new Set([
  "endpoint",
  "endpointUrl",
  "url",
  "baseUrl",
  "apiUrl",
  "apiKey",
  "authorization",
  "token",
  "headers",
]);

export interface HeadersLike {
  get(name: string): string | null;
}

export interface HttpResponseLike {
  status: number;
  url: string;
  headers: HeadersLike;
  text(): Promise<string>;
}

export interface FetchInitLike {
  method: "POST";
  headers: Record<string, string>;
  body: string;
  redirect: "manual";
  signal?: AbortSignal;
}

export type FetchLike = (url: string, init: FetchInitLike) => Promise<HttpResponseLike>;
export type ResolveHostnameLike = (hostname: string) => Promise<string[]>;

export interface OperationDependencies {
  fetch?: FetchLike;
  resolveHostname?: ResolveHostnameLike;
}

interface RequestOptions {
  secrets: VannaSecrets | undefined;
  timeoutMs: number | null | undefined;
  extraPayload?: Record<string, unknown> | null | undefined;
}

export async function generateSql(
  input: GenerateSqlInput,
  secrets: VannaSecrets | undefined,
  deps: OperationDependencies = {},
): Promise<GenerateSqlOutput> {
  const raw = await postVannaJson("/api/v0/generate_sql", { question: input.question }, {
    secrets,
    timeoutMs: input.timeoutMs,
    extraPayload: input.extraPayload,
  }, deps);
  const sql = extractSql(raw.body);
  const output: GenerateSqlOutput = {
    success: true,
    endpoint: raw.endpoint,
    sql,
    raw: raw.body,
  };
  const id = extractString(raw.body, ["id", "request_id", "question_id"]);
  if (id) output.id = id;
  const text = extractString(raw.body, ["text", "answer", "message"]);
  if (text) output.text = text;
  return output;
}

export async function runSql(
  input: RunSqlInput,
  secrets: VannaSecrets | undefined,
  deps: OperationDependencies = {},
): Promise<RunSqlOutput> {
  const payload: Record<string, unknown> = { sql: input.sql };
  if (input.requestId) payload.id = input.requestId;
  const raw = await postVannaJson("/api/v0/run_sql", payload, {
    secrets,
    timeoutMs: input.timeoutMs,
    extraPayload: input.extraPayload,
  }, deps);
  const { columns, rows } = normalizeRows(raw.body);
  return {
    success: true,
    endpoint: raw.endpoint,
    columns,
    rows,
    rowCount: rows.length,
    raw: raw.body,
  };
}

export async function askQuestion(
  input: AskQuestionInput,
  secrets: VannaSecrets | undefined,
  deps: OperationDependencies = {},
): Promise<AskQuestionOutput> {
  const sql = await generateSql(
    { question: input.question, timeoutMs: input.timeoutMs, extraPayload: input.extraPayload },
    secrets,
    deps,
  );
  if (input.executeSql !== true) {
    return { success: true, sql };
  }
  const result = await runSql(
    { sql: sql.sql, requestId: sql.id, timeoutMs: input.timeoutMs, extraPayload: input.extraPayload },
    secrets,
    deps,
  );
  return { success: true, sql, result };
}

async function postVannaJson(
  path: string,
  payload: Record<string, unknown>,
  options: RequestOptions,
  deps: OperationDependencies,
): Promise<{ endpoint: string; body: Record<string, unknown> }> {
  const secrets = requireSecrets(options.secrets);
  const baseUrl = await resolveSafeBaseUrl(secrets.baseUrl, deps.resolveHostname ?? defaultResolveHostname);
  const endpoint = new URL(path, baseUrl).toString();
  const fetcher = deps.fetch ?? defaultFetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = {
      accept: "application/json",
      "content-type": "application/json",
    };
    if (secrets.apiKey?.trim()) {
      headers.authorization = `Bearer ${secrets.apiKey.trim()}`;
    }
    const response = await fetcher(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ ...sanitizeExtraPayload(options.extraPayload), ...payload }),
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error(`Vanna endpoint returned redirect status ${response.status}; redirects are not followed.`);
    }
    const body = await parseJsonResponse(response);
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Vanna endpoint returned HTTP ${response.status}: ${JSON.stringify(body).slice(0, 500)}`);
    }
    return { endpoint, body };
  } finally {
    clearTimeout(timeout);
  }
}

function requireSecrets(secrets: VannaSecrets | undefined): VannaSecrets {
  if (!secrets?.baseUrl?.trim()) {
    throw new Error("Vanna baseUrl secret is required.");
  }
  return secrets;
}

async function defaultFetch(url: string, init: FetchInitLike): Promise<HttpResponseLike> {
  return fetch(url, init);
}

async function defaultResolveHostname(hostname: string): Promise<string[]> {
  const addresses = await lookup(hostname, { all: true, verbatim: false });
  return addresses.map((entry) => entry.address);
}

async function resolveSafeBaseUrl(baseUrlValue: string, resolveHostname: ResolveHostnameLike): Promise<URL> {
  const baseUrl = new URL(baseUrlValue);
  if (baseUrl.protocol !== "https:") {
    throw new Error("Vanna baseUrl must use https.");
  }
  if (baseUrl.username || baseUrl.password) {
    throw new Error("Vanna baseUrl must not contain credentials.");
  }
  const hostname = baseUrl.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new Error(`Blocked non-public Vanna host: ${hostname}`);
  }
  const addresses = net.isIP(hostname) ? [hostname] : await resolveHostname(hostname);
  if (addresses.length === 0) {
    throw new Error(`Vanna host did not resolve: ${hostname}`);
  }
  for (const address of addresses) {
    if (!isPublicIp(address)) {
      throw new Error(`Blocked non-public Vanna address for ${hostname}: ${address}`);
    }
  }
  baseUrl.pathname = baseUrl.pathname.endsWith("/") ? baseUrl.pathname : `${baseUrl.pathname}/`;
  baseUrl.search = "";
  baseUrl.hash = "";
  return baseUrl;
}

function isPublicIp(address: string): boolean {
  const version = net.isIP(address);
  if (version === 4) return isPublicIpv4(address);
  if (version === 6) return isPublicIpv6(address);
  return false;
}

function isPublicIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 0 || b === 168)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

function isPublicIpv6(address: string): boolean {
  const value = address.toLowerCase();
  if (value === "::" || value === "::1") return false;
  if (value.startsWith("fc") || value.startsWith("fd")) return false;
  if (value.startsWith("fe80") || value.startsWith("fe9") || value.startsWith("fea") || value.startsWith("feb")) return false;
  if (value.startsWith("ff")) return false;
  if (value.startsWith("::ffff:")) {
    const embedded = value.replace("::ffff:", "");
    return net.isIP(embedded) === 4 && isPublicIpv4(embedded);
  }
  return true;
}

function sanitizeExtraPayload(extraPayload: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!extraPayload) return {};
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(extraPayload)) {
    if (!BLOCKED_EXTRA_KEYS.has(key)) {
      clean[key] = value;
    }
  }
  return clean;
}

async function parseJsonResponse(response: HttpResponseLike): Promise<Record<string, unknown>> {
  const text = await response.text();
  if (!text.trim()) return {};
  const parsed = JSON.parse(text) as unknown;
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return { value: parsed };
}

function extractSql(body: Record<string, unknown>): string {
  const candidates = [
    body.sql,
    body.text,
    body.answer,
    getNested(body, ["result", "sql"]),
    getNested(body, ["data", "sql"]),
  ];
  const sql = candidates.find((candidate): candidate is string => typeof candidate === "string" && candidate.trim().length > 0);
  if (!sql) {
    throw new Error("Vanna response did not contain generated SQL.");
  }
  return sql;
}

function extractString(body: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = body[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return undefined;
}

function getNested(body: Record<string, unknown>, path: [string, string]): unknown {
  const parent = body[path[0]];
  if (parent && typeof parent === "object" && !Array.isArray(parent)) {
    return (parent as Record<string, unknown>)[path[1]];
  }
  return undefined;
}

function normalizeRows(body: Record<string, unknown>): { columns: string[]; rows: Array<Record<string, unknown>> } {
  const rowsValue = body.rows ?? body.data ?? getNested(body, ["result", "rows"]);
  const columnsValue = body.columns ?? getNested(body, ["result", "columns"]);
  const columns = Array.isArray(columnsValue) ? columnsValue.filter((column): column is string => typeof column === "string") : [];

  if (!Array.isArray(rowsValue)) {
    return { columns, rows: [] };
  }

  const rows = rowsValue.map((row) => normalizeRow(row, columns)).filter((row): row is Record<string, unknown> => row !== null);
  const inferredColumns = columns.length > 0 ? columns : [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return { columns: inferredColumns, rows };
}

function normalizeRow(row: unknown, columns: string[]): Record<string, unknown> | null {
  if (row && typeof row === "object" && !Array.isArray(row)) {
    return row as Record<string, unknown>;
  }
  if (Array.isArray(row)) {
    const output: Record<string, unknown> = {};
    row.forEach((value, index) => {
      output[columns[index] ?? `column_${index + 1}`] = value;
    });
    return output;
  }
  return null;
}
