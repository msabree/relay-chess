import { z } from 'zod';

/**
 * Settings that follow a signed-in account across devices. Guests keep theirs
 * on the device. To add one: add it here, then give it a key in the web app's
 * lib/settings.ts. Every field is optional; unset means "use the default".
 */
export const accountSettingsSchema = z
  .object({
    /** board color scheme (BOARD_COLOR_SCHEMES value) */
    board: z.string().max(40),
    /** supporter arena (ARENAS value), '' for none */
    arena: z.string().max(40),
  })
  .partial();

export type AccountSettings = z.infer<typeof accountSettingsSchema>;

/** Clean stored or incoming settings: unknown keys and bad values are dropped. */
export function toAccountSettings(input: unknown): AccountSettings {
  if (!input || typeof input !== 'object') return {};
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(accountSettingsSchema.shape)) {
    const value = (input as Record<string, unknown>)[key];
    if (value !== undefined && field.safeParse(value).success) out[key] = value;
  }
  return out as AccountSettings;
}
