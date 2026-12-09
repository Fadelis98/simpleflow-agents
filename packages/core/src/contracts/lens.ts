import { z } from "zod";

export const LensSourceSchema = z.enum(["preset", "global", "project", "user", "file", "inline"]);

export const LensLocaleEntrySchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
});

export const LensSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/, "Lens id must be lowercase slug"),
  name: z.string().min(1),
  tags: z.array(z.string().min(1)).default([]),
  description: z.string().default(""),
  prompt: z.string().min(1),
  i18n: z.record(z.string(), LensLocaleEntrySchema).optional(),
  source: LensSourceSchema.optional(),
  pack: z.string().optional(),
  filePath: z.string().optional(),
});

export type LensSource = z.infer<typeof LensSourceSchema>;
export type Lens = z.infer<typeof LensSchema>;
