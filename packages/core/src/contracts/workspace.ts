import { z } from "zod";
import { RunStatusSchema } from "./run.js";

export const AssetScopeSchema = z.enum(["project", "global"]);
export type AssetScope = z.infer<typeof AssetScopeSchema>;

export const WorkspaceRecordSchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  name: z.string().min(1),
  lastUsedAt: z.string(),
});

export const WorkspacesRegistrySchema = z.object({
  version: z.literal(1).default(1),
  workspaces: z.array(WorkspaceRecordSchema).default([]),
});

export const RunIndexEntrySchema = z.object({
  runId: z.string().min(1),
  workspaceId: z.string().optional(),
  cwd: z.string().min(1),
  runsDir: z.string().min(1),
  flowId: z.string().min(1),
  flowName: z.string().min(1),
  status: RunStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
  stale: z.boolean().optional(),
});

export type WorkspaceRecord = z.infer<typeof WorkspaceRecordSchema>;
export type WorkspacesRegistry = z.infer<typeof WorkspacesRegistrySchema>;
export type RunIndexEntry = z.infer<typeof RunIndexEntrySchema>;
