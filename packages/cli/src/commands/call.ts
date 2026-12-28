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
import { getBoolFlag, getStringArrayFlag, getStringFlag, type ParsedArgs } from "../args.js";

export async function handleCall(
  parsed: ParsedArgs
): Promise<{ exitCode: number; envelope: CliEnvelope; humanText: string }> {
  const kind = parsed.positionals[0];
  if (!kind || !["agent", "synthesize"].includes(kind)) {
    throw new Error("Usage: simpleflow call <agent|synthesize> --prompt \"...\" [options]");
  }

  const cwd = resolve(getStringFlag(parsed.flags, "cwd") ?? process.cwd());
  const id = getStringFlag(parsed.flags, "id") ?? `call_${kind}`;
  const provider = getStringFlag(parsed.flags, "provider");
  const model = getStringFlag(parsed.flags, "model");
  const prompt = getStringFlag(parsed.flags, "prompt");
  const injectBase = getStringFlag(parsed.flags, "inject");
  const injectFiles = getStringArrayFlag(parsed, "inject-file");
  const injectParts: string[] = [];
  if (injectBase) injectParts.push(injectBase);
  for (const filePath of injectFiles) {
    injectParts.push(readFileSync(resolve(cwd, filePath), "utf8"));
  }
  const inject = injectParts.length > 0 ? injectParts.join("\n\n") : undefined;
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

  if (kind === "agent" && fromFileRaw !== undefined) {
    throw new Error("Option '--from-file' is only supported for 'simpleflow call synthesize'.");
  }
  if (kind === "synthesize") {
    if (modeRaw !== undefined) {
      throw new Error("Option '--mode' is only supported for 'simpleflow call agent'.");
    }
    if (sessionId !== undefined) {
      throw new Error("Option '--session-id' is only supported for 'simpleflow call agent'.");
    }
  }

  if (kind === "agent" && (!prompt || !prompt.trim())) {
    throw new Error(`'simpleflow call ${kind}' requires '--prompt <text>'.`);
  }

  const agentMode = kind === "agent" ? (modeRaw ? SessionModeSchema.parse(modeRaw) : "fresh") : undefined;
  if (kind === "agent") {
    if (sessionId && agentMode === "fresh") {
      throw new Error(
        "'--session-id' cannot be combined with '--mode fresh' (default). Pass '--mode resume' or '--mode fork' explicitly."
      );
    }
    if ((agentMode === "fork" || agentMode === "resume") && !sessionId) {
      throw new Error(`'simpleflow call agent --mode ${agentMode}' requires '--session-id <id>'.`);
    }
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
    record = await client.agent({
      id,
      provider,
      model,
      prompt: prompt!,
      mode: agentMode!,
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
