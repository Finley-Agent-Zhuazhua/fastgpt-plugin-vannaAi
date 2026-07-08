import { createToolHandler, defineToolSet } from "@fastgpt-plugin/sdk-factory";
import { askQuestion, generateSql, runSql } from "./src/operations";
import {
  askQuestionInputSchema,
  askQuestionOutputSchema,
  generateSqlInputSchema,
  generateSqlOutputSchema,
  runSqlInputSchema,
  runSqlOutputSchema,
  vannaSecretSchema,
  type VannaSecrets,
} from "./src/schemas";

function getSecrets(secrets: VannaSecrets | undefined): VannaSecrets {
  if (!secrets?.baseUrl?.trim()) {
    throw new Error("Vanna baseUrl secret is required");
  }
  return secrets;
}

const generateSqlHandler = createToolHandler({
  inputSchema: generateSqlInputSchema,
  outputSchema: generateSqlOutputSchema,
  secretSchema: vannaSecretSchema,
  handler: async (input, ctx) => generateSql(input, getSecrets(ctx.secrets)),
});

const runSqlHandler = createToolHandler({
  inputSchema: runSqlInputSchema,
  outputSchema: runSqlOutputSchema,
  secretSchema: vannaSecretSchema,
  handler: async (input, ctx) => runSql(input, getSecrets(ctx.secrets)),
});

const askQuestionHandler = createToolHandler({
  inputSchema: askQuestionInputSchema,
  outputSchema: askQuestionOutputSchema,
  secretSchema: vannaSecretSchema,
  handler: async (input, ctx) => askQuestion(input, getSecrets(ctx.secrets)),
});

const toolSet = defineToolSet({
  manifest: {
    pluginId: "vannaAi",
    name: {
      en: "Vanna.AI",
      "zh-CN": "Vanna.AI Text2SQL",
    },
    description: {
      en: "Generate SQL from natural-language questions and optionally execute it through a Vanna-compatible server.",
      "zh-CN": "通过 Vanna 兼容服务将自然语言问题转换为 SQL，并可选择执行查询。",
    },
    version: "0.1.0",
    versionDescription: {
      en: "Initial version with SQL generation, SQL execution, and ask-and-run workflow tools.",
      "zh-CN": "初始版本，支持 SQL 生成、SQL 执行和问答查询链路。",
    },
    toolDescription:
      "Vanna.AI Text2SQL toolset for FastGPT. Configure a public HTTPS Vanna-compatible server and optional bearer token, then generate SQL from questions or execute SQL through the server.",
    tutorialUrl: "https://vanna.ai/docs/",
    tags: ["tools", "productivity"],
    permission: [],
  },
  secretSchema: vannaSecretSchema,
  children: [
    {
      id: "generateSql",
      name: {
        en: "Generate SQL",
        "zh-CN": "生成 SQL",
      },
      description: {
        en: "Send a natural-language question to Vanna and return generated SQL.",
        "zh-CN": "向 Vanna 发送自然语言问题并返回生成的 SQL。",
      },
      toolDescription: "Generate SQL for a natural-language analytics question through the configured Vanna server.",
      handler: generateSqlHandler,
    },
    {
      id: "runSql",
      name: {
        en: "Run SQL",
        "zh-CN": "执行 SQL",
      },
      description: {
        en: "Execute a SQL statement through the configured Vanna server and normalize rows.",
        "zh-CN": "通过配置的 Vanna 服务执行 SQL 并规范化返回行。",
      },
      toolDescription: "Run SQL through Vanna's run_sql endpoint and return normalized columns and rows.",
      handler: runSqlHandler,
    },
    {
      id: "askQuestion",
      name: {
        en: "Ask Question",
        "zh-CN": "提问查询",
      },
      description: {
        en: "Generate SQL for a question and optionally execute it in one workflow.",
        "zh-CN": "在一个工具中为问题生成 SQL，并可选择立即执行。",
      },
      toolDescription: "Generate SQL from a natural-language question and optionally execute the generated SQL.",
      handler: askQuestionHandler,
    },
  ],
});

export default toolSet;
