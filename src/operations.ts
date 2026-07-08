import { lookup } from "node:dns/promises";
import * as http from "node:http";
import * as https from "node:https";
import net from "node:net";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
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
  pinnedAddress: string;
  pinnedAddressFamily: 4 | 6;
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

interface SafeBaseUrl {
  url: URL;
  address: string;
  family: 4 | 6;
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
  const endpoint = new URL(path, baseUrl.url).toString();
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
      pinnedAddress: baseUrl.address,
      pinnedAddressFamily: baseUrl.family,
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
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(url);
    const transport = parsedUrl.protocol === "http:" ? http : https;
    const requestOptions: http.RequestOptions = {
      method: init.method,
      headers: init.headers,
      lookup: createPinnedLookup(init.pinnedAddress, init.pinnedAddressFamily),
      signal: init.signal,
    };

    if (parsedUrl.protocol === "https:" && net.isIP(stripIpv6Brackets(parsedUrl.hostname)) === 0) {
      (requestOptions as https.RequestOptions).servername = parsedUrl.hostname;
    }

    const request = transport.request(parsedUrl, requestOptions, (response) => {
      resolve(new NodeHttpResponse(url, response));
    });
    request.on("error", reject);
    request.write(init.body);
    request.end();
  });
}

class NodeHeaders implements HeadersLike {
  constructor(private readonly headers: IncomingHttpHeaders) {}

  get(name: string): string | null {
    const value = this.headers[name.toLowerCase()];
    if (Array.isArray(value)) return value.join(", ");
    if (value === undefined) return null;
    return String(value);
  }
}

class NodeHttpResponse implements HttpResponseLike {
  readonly status: number;
  readonly headers: HeadersLike;

  constructor(
    readonly url: string,
    private readonly response: IncomingMessage,
  ) {
    this.status = response.statusCode ?? 0;
    this.headers = new NodeHeaders(response.headers);
  }

  async text(): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of this.response) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString("utf8");
  }
}

function createPinnedLookup(address: string, family: 4 | 6): NonNullable<http.RequestOptions["lookup"]> {
  type PinnedLookupCallback = (
    error: NodeJS.ErrnoException | null,
    address: string | Array<{ address: string; family: number }>,
    family?: number,
  ) => void;

  return ((_hostname: string, options: unknown, callback?: unknown) => {
    const cb = (typeof options === "function" ? options : callback) as PinnedLookupCallback | undefined;
    if (!cb) {
      throw new Error("Pinned DNS lookup callback was not provided.");
    }

    const wantsAll = typeof options === "object" && options !== null && "all" in options && Boolean((options as { all?: boolean }).all);
    if (wantsAll) {
      cb(null, [{ address, family }]);
      return;
    }
    cb(null, address, family);
  }) as NonNullable<http.RequestOptions["lookup"]>;
}

async function defaultResolveHostname(hostname: string): Promise<string[]> {
  const addresses = await lookup(hostname, { all: true, verbatim: false });
  return addresses.map((entry) => entry.address);
}

async function resolveSafeBaseUrl(baseUrlValue: string, resolveHostname: ResolveHostnameLike): Promise<SafeBaseUrl> {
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
  const hostnameAddress = stripIpv6Brackets(hostname);
  const addresses = net.isIP(hostnameAddress) ? [hostnameAddress] : await resolveHostname(hostname);
  if (addresses.length === 0) {
    throw new Error(`Vanna host did not resolve: ${hostname}`);
  }
  let selectedAddress: string | undefined;
  let selectedFamily: 4 | 6 | undefined;
  for (const address of addresses) {
    if (!isPublicIp(address)) {
      throw new Error(`Blocked non-public Vanna address for ${hostname}: ${address}`);
    }
    selectedAddress ??= stripIpv6Brackets(address);
    selectedFamily ??= getIpAddressFamily(address);
  }
  if (!selectedAddress || !selectedFamily) {
    throw new Error(`Vanna host did not resolve to a valid IP address: ${hostname}`);
  }
  baseUrl.pathname = baseUrl.pathname.endsWith("/") ? baseUrl.pathname : `${baseUrl.pathname}/`;
  baseUrl.search = "";
  baseUrl.hash = "";
  return { url: baseUrl, address: selectedAddress, family: selectedFamily };
}

function isPublicIp(address: string): boolean {
  const normalizedAddress = stripIpv6Brackets(address);
  const version = net.isIP(normalizedAddress);
  if (version === 4) return isPublicIpv4(normalizedAddress);
  if (version === 6) return isPublicIpv6(normalizedAddress);
  return false;
}

function getIpAddressFamily(address: string): 4 | 6 | undefined {
  const version = net.isIP(stripIpv6Brackets(address));
  return version === 4 || version === 6 ? version : undefined;
}

function stripIpv6Brackets(value: string): string {
  return value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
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
