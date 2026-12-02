import type { Lens, NodeAccess, OutputSchemaRef } from "./contracts/index.js";
import { evaluateExpression, type ExprContext } from "./expr.js";

const TEMPLATE_EXPR_RE = /\{\{\s*([^}]+?)\s*\}\}/g;

function formatInterpolatedValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value, null, 2);
}

export function renderTemplate(template: string, ctx: ExprContext): string {
  return template.replace(TEMPLATE_EXPR_RE, (_match, expr: string) => {
    const val = evaluateExpression(expr, ctx);
    return formatInterpolatedValue(val);
  });
}

export interface AssemblePromptParams {
  basePrompt: string;
  ctx: ExprContext;
  lenses: Lens[];
  access?: NodeAccess;
  readonly?: boolean;
  allowNoop?: boolean;
  inject?: string;
  contextInputsText?: string;
  humanNote?: string;
  selectedFindingsText?: string;
  outputSchema?: OutputSchemaRef;
  extraConstraints?: string[];
}

function buildOutputSchemaInstruction(schema: OutputSchemaRef): string {
  if (schema === "SynthesizeResult") {
    return [
      "Return ONLY valid JSON matching the SynthesizeResult contract:",
      "{",
      '  "verdict": "PASS" | "MINOR_FIX" | "NEEDS_HUMAN_TRADEOFF" | "MAJOR_REWORK",',
      '  "summary": "concise executive summary",',
      '  "actionable": [{ "id": "F1", "bucket": "actionable", "severity": "blocker|suggestion|nit", "title": "...", "detail": "...", "sources": ["branch_id"] }],',
      '  "tradeoffs": [{ "id": "T1", "bucket": "tradeoff", "severity": "suggestion", "title": "...", "detail": "...", "sources": ["branch_id"], "conflictSummary": "..." }],',
      '  "scopeRisks": [{ "id": "S1", "bucket": "scope_risk", "severity": "suggestion", "title": "...", "detail": "...", "sources": ["branch_id"] }],',
      '  "noopNotes": ["Explicitly acceptable areas needing no changes"]',
      "}",
    ].join("\n");
  }
  if (schema === "JsonObject") {
    return "Return ONLY a valid JSON object matching the task requirements.";
  }
  return `Return ONLY valid JSON matching this schema: ${JSON.stringify(schema)}`;
}

export function assemblePrompt(params: AssemblePromptParams): string {
  const sections: string[] = [];

  sections.push(renderTemplate(params.basePrompt, params.ctx).trim());

  if (params.lenses.length > 0) {
    const lensBlocks = params.lenses.map(
      (lens) => `### Lens: ${lens.name} (${lens.id})\n${lens.prompt.trim()}`
    );
    sections.push(`## Engineering Lenses\n\n${lensBlocks.join("\n\n")}`);
  }

  if (params.contextInputsText) {
    sections.push(`## Context Inputs\n\n${params.contextInputsText.trim()}`);
  }

  if (params.selectedFindingsText) {
    sections.push(`## Selected Review Findings\n${params.selectedFindingsText.trim()}`);
  }

  if (params.humanNote) {
    sections.push(`## Human Gate Decision / Guidance\n${params.humanNote.trim()}`);
  }

  if (params.inject) {
    sections.push(`## Ad-Hoc Instruction\n${renderTemplate(params.inject, params.ctx).trim()}`);
  }

  const constraints: string[] = [];
  if (params.access === "none") {
    constraints.push(
      "NO TOOL ACCESS: Do NOT invoke tools, read files, or run commands. Answer strictly from the provided prompt and inputs."
    );
  } else if (params.access === "readonly" || (params.access === undefined && params.readonly)) {
    constraints.push(
      "READONLY MODE: Inspect and analyze only. Do NOT modify workspace files or run mutating commands."
    );
  }
  if (params.allowNoop) {
    constraints.push(
      "NO_OP ALLOWED: If the current state is already sound, respond starting with `NO_OP:` and do not invent nitpicks."
    );
  }
  for (const extra of params.extraConstraints ?? []) {
    if (extra.trim()) constraints.push(extra.trim());
  }
  if (constraints.length > 0) {
    sections.push(`## Execution Constraints\n- ${constraints.join("\n- ")}`);
  }

  if (params.outputSchema) {
    sections.push(`## Output Format\n${buildOutputSchemaInstruction(params.outputSchema)}`);
  }

  return sections.join("\n\n");
}
