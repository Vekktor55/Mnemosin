import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { V1MatchConfigSchema } from '@mnemosin/contracts';
import { z } from 'zod';

const durationMs = z.number().int().positive().max(600_000);
const radiusCells = z.number().finite().positive().max(4);

/** Внешние prototype-параметры A5; доменные инварианты остаются в core. */
export const V1RuntimeConfigSchema = z
  .object({
    roleSeed: z.number().int().nonnegative().safe(),
    interactionRadiusCells: radiusCells,
    syringeRadiusCells: radiusCells,
    maxScanResults: z.number().int().positive().max(32),
    match: V1MatchConfigSchema,
    mechanics: z
      .object({
        detectiveMaxScansPerFloor: z.number().int().positive().max(2),
        detectiveScanHoldMs: durationMs,
        detectiveScanCooldownMs: z.number().int().nonnegative().max(600_000),
        detectiveScanRadiusCells: radiusCells,
        contaminateHoldMs: durationMs,
        contaminateClickAtMs: z.number().int().nonnegative().max(600_000),
        symptomDelayMs: durationMs,
        purifierDurationMs: durationMs,
        generatorSabotageHoldMs: durationMs,
        generatorRepairHoldMs: durationMs,
        generatorSabotageCooldownMs: z.number().int().nonnegative().max(600_000),
        trashBinHoldMs: durationMs,
        maxContaminationsPerFloor: z.number().int().positive().max(16),
        neutralizerCount: z.number().int().positive().max(2),
        clickRadiusCells: radiusCells,
      })
      .strict(),
    perception: z
      .object({
        terminalCountShiftMax: z.number().int().nonnegative().max(64),
        terminalTimestampShiftMaxMs: z.number().int().nonnegative().safe(),
        terminalOmitEntryChance: z.number().finite().min(0).max(1),
        generatorResetLabel: z.string().min(1).max(120),
      })
      .strict(),
    realtime: z
      .object({
        /** Минимальный интервал между публикациями v1-состояния при активном hold/scan. */
        publishThrottleMs: z.number().int().positive().max(5_000),
      })
      .strict(),
  })
  .strict();

export type V1RuntimeConfig = z.infer<typeof V1RuntimeConfigSchema>;
export const V1_RUNTIME_CONFIG_PATH = 'assets/data/v1-runtime.json';

export function loadV1RuntimeConfig(root: string): V1RuntimeConfig {
  const path = resolve(root, V1_RUNTIME_CONFIG_PATH);
  return V1RuntimeConfigSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}
