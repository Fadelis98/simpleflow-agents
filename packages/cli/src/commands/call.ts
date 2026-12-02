import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createSimpleFlow,
  NodeAccessSchema,
  SessionModeSchema,
  type CliEnvelope,
  type NodeAccess,
  type OutputSchemaRef,
  type StepRecord,
} from "@simpleflow/core";
import { getBoolFlag, getStringFlag, type ParsedArgs } from "../args.js";

export async function handleCall(
  parsed: ParsedArgs
): Promise<{ exitCode: number; envelope: CliEnvelope; humanText: string }> {
  const kind = parsed.positionals[0];
  if (!kind || !["agent", "probe", "synthesize"].includes(kind)) {
    throw new Error("Usage: simpleflow call <agent|probe|synthesize> --prompt \"...\" [options]");
  }

  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const id = getStringFlag(parsed.flags, "id") ?? `call_${kind}`;
  const provider = getStringFlag(parsed.flags, "provider");
  const model = getStringFlag(parsed.flags, "model");
  const prompt = getStringFlag(parsed.flags, "prompt");
  const inject = getStringFlag(parsed.flags, "inject");
  const sessionId = getStringFlag(parsed.flags, "session-id");
  const accessRaw = getStringFlag(parsed.flags, "access");
  const access: NodeAccess | undefined = accessRaw ? NodeAccessSchema.parse(accessRaw) : undefined;
  const readonlyFlag = getBoolFlag(parsed.flags, "readonly");
  if (access === "write" && readonlyFlag) {
    throw new Error("Conflicting flags: '--access write' cannot be combined with '--readonly'.");
  }
  const modeRaw = getStringFlag(parsed.flags, "mode");
  const lensesRaw = getStringFlag(parsed.flags, "lenses");
  const lenses = lensesRaw ? lensesRaw.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const schemaRaw = getStringFlag(parsed.flags, "output-schema");
  const fromFileRaw = getStringFlag(parsed.flags, "from-file");

  if ((kind === "agent" || kind === "probe") && (!prompt || !prompt.trim())) {
    throw new Error(`'simpleflow call ${kind}' requires '--prompt <text>'.`);
  }

  let outputSchema: OutputSchemaRef | undefined;
  if (schemaRaw) {
    if (schemaRaw !== "SynthesizeResult" && schemaRaw !== "JsonObject") {
      throw new Error("Unsupported --output-schema. Use 'SynthesizeResult' or 'JsonObject'.");
    }
    outputSchema = schemaRaw;
  }

  const client = createSimpleFlow({
    cwd,
    flowId: `cli-call-${kind}`,
    flowName: `CLI Call (${kind})`,
    codingProvider: kind !== "synthesize" ? provider : undefined,
    decisionProvider: kind === "synthesize" ? provider : undefined,
  });

  if (sessionId) {
    const now = new Date().toISOString();
    client.getState().steps.__cli_session = {
      id: "__cli_session",
      type: "agent",
      status: "COMPLETED",
      sessionId,
      startedAt: now,
      completedAt: now,
    };
  }

  let record: StepRecord;
  if (kind === "agent") {
    const mode = modeRaw ? SessionModeSchema.parse(modeRaw) : "fresh";
    record = await client.agent({
      id,
      provider,
      model,
      prompt: prompt!,
      mode,
      from: sessionId ? "__cli_session" : undefined,
      access: access ?? (readonlyFlag ? "readonly" : undefined),
      lenses,
      inject,
      outputSchema,
    });
  } else if (kind === "probe") {
    const mode = modeRaw ? SessionModeSchema.parse(modeRaw) : "resume";
    record = await client.probe({
      id,
      provider,
      model,
      prompt: prompt!,
      mode,
      from: sessionId ? "__cli_session" : undefined,
      access: access ?? (readonlyFlag ? "readonly" : undefined),
      lenses,
      inject,
      outputSchema,
    });
  } else {
    const sourceIds: string[] = [];
    if (fromFileRaw) {
      const files = fromFileRaw.split(",").map((s) => s.trim()).filter(Boolean);
      const now = new Date().toISOString();
      files.forEach((f, idx) => {
        const text = readFileSync(resolve(cwd, f), "utf8");
        const srcId = `file_${idx + 1}`;
        sourceIds.push(srcId);
        client.getState().steps[srcId] = {
          id: srcId,
          type: "agent",
          status: "COMPLETED",
          provider: f,
          outputText: text,
          startedAt: now,
          completedAt: now,
        };
      });
    }
    record = await client.synthesize({
      id,
      provider,
      model,
      from: sourceIds.length > 0 ? sourceIds : undefined,
      prompt,
      access: access ?? (readonlyFlag ? "readonly" : undefined),
      lenses,
      inject,
      outputSchema: outputSchema ?? "SynthesizeResult",
    });
  }

  const finalState = client.finish();
  return {
    exitCode: 0,
    envelope: {
      ok: true,
      runId: finalState.runId,
      status: finalState.status,
      data: {
        step: record,
        outputText: record.outputText,
        structured: record.data,
        sessionId: record.sessionId,
      },
    },
    humanText: record.outputText ?? `[SIMPLEFLOW][CALL] ${kind} ${id} completed (runId=${finalState.runId})`,
  };
}
