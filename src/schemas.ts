import type {
  InputSchemaMetaType,
  OutputSchemaMetaType,
  SecretSchemaMetaType,
} from "@fastgpt-plugin/sdk-factory";
import z from "zod";

export const vannaSecretSchema = z.object({
  baseUrl: z.string().url().meta({
    title: "Vanna server URL",
    description: "Public HTTPS base URL of a Vanna-compatible server, for example https://vanna.example.com. Private-network targets are blocked.",
    isSecret: false,
  } satisfies SecretSchemaMetaType),
  apiKey: z.string().min(1).optional().nullable().meta({
    title: "API key",
    description: "Optional bearer token for a protected Vanna server.",
    isSecret: true,
  } satisfies SecretSchemaMetaType),
});

const questionSchema = z.string().min(1).max(4_000).meta({
  title: "Question",
  description: "Natural-language analytics question to translate into SQL.",
  toolDescription: "Natural-language question for Text2SQL generation.",
} satisfies InputSchemaMetaType);

const sqlSchema = z.string().min(1).max(50_000).meta({
  title: "SQL",
  description: "SQL statement to execute through the configured Vanna server.",
  toolDescription: "SQL statement to run through Vanna.",
} satisfies InputSchemaMetaType);

const requestIdSchema = z.string().min(1).max(256).optional().nullable().meta({
  title: "Request ID",
  description: "Optional Vanna request ID returned by generateSql. Some Vanna servers use it to associate a generated SQL statement with execution.",
  toolDescription: "Optional Vanna request ID.",
} satisfies InputSchemaMetaType);

const timeoutMsSchema = z.number().int().min(1000).max(30_000).optional().nullable().meta({
  title: "Timeout (ms)",
  description: "Per-request timeout in milliseconds. Default is 15000.",
  toolDescription: "Per-request timeout in milliseconds.",
} satisfies InputSchemaMetaType);

const extraPayloadSchema = z.record(z.string(), z.unknown()).optional().nullable().meta({
  title: "Extra payload",
  description: "Optional extra JSON fields sent to Vanna. Endpoint, URL, auth, and token override keys are ignored for safety.",
  toolDescription: "Additional Vanna request fields. Unsafe endpoint/auth override keys are ignored.",
} satisfies InputSchemaMetaType);

export const generateSqlInputSchema = z.object({
  question: questionSchema,
  timeoutMs: timeoutMsSchema,
  extraPayload: extraPayloadSchema,
});

export const runSqlInputSchema = z.object({
  sql: sqlSchema,
  requestId: requestIdSchema,
  timeoutMs: timeoutMsSchema,
  extraPayload: extraPayloadSchema,
});

export const askQuestionInputSchema = z.object({
  question: questionSchema,
  executeSql: z.boolean().optional().nullable().meta({
    title: "Execute SQL",
    description: "When true, call run_sql after SQL generation. Default is false.",
    toolDescription: "Whether to execute generated SQL after generation.",
  } satisfies InputSchemaMetaType),
  timeoutMs: timeoutMsSchema,
  extraPayload: extraPayloadSchema,
});

const jsonValueSchema: z.ZodType<unknown> = z.unknown();
const rowSchema = z.record(z.string(), jsonValueSchema);

export const generateSqlOutputSchema = z.object({
  success: z.literal(true).meta({ title: "Success" } satisfies OutputSchemaMetaType),
  endpoint: z.string().meta({ title: "Endpoint" } satisfies OutputSchemaMetaType),
  id: z.string().optional().meta({ title: "Request ID" } satisfies OutputSchemaMetaType),
  sql: z.string().meta({ title: "SQL" } satisfies OutputSchemaMetaType),
  text: z.string().optional().meta({ title: "Raw text" } satisfies OutputSchemaMetaType),
  raw: z.record(z.string(), jsonValueSchema).meta({ title: "Raw response" } satisfies OutputSchemaMetaType),
});

export const runSqlOutputSchema = z.object({
  success: z.literal(true).meta({ title: "Success" } satisfies OutputSchemaMetaType),
  endpoint: z.string().meta({ title: "Endpoint" } satisfies OutputSchemaMetaType),
  columns: z.array(z.string()).meta({ title: "Columns" } satisfies OutputSchemaMetaType),
  rows: z.array(rowSchema).meta({ title: "Rows" } satisfies OutputSchemaMetaType),
  rowCount: z.number().int().nonnegative().meta({ title: "Row count" } satisfies OutputSchemaMetaType),
  raw: z.record(z.string(), jsonValueSchema).meta({ title: "Raw response" } satisfies OutputSchemaMetaType),
});

export const askQuestionOutputSchema = z.object({
  success: z.literal(true).meta({ title: "Success" } satisfies OutputSchemaMetaType),
  sql: generateSqlOutputSchema.meta({ title: "Generated SQL" } satisfies OutputSchemaMetaType),
  result: runSqlOutputSchema.optional().meta({ title: "Execution result" } satisfies OutputSchemaMetaType),
});

export type VannaSecrets = z.output<typeof vannaSecretSchema>;
export type GenerateSqlInput = z.output<typeof generateSqlInputSchema>;
export type RunSqlInput = z.output<typeof runSqlInputSchema>;
export type AskQuestionInput = z.output<typeof askQuestionInputSchema>;
export type GenerateSqlOutput = z.output<typeof generateSqlOutputSchema>;
export type RunSqlOutput = z.output<typeof runSqlOutputSchema>;
export type AskQuestionOutput = z.output<typeof askQuestionOutputSchema>;
