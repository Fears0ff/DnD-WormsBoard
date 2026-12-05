import { z } from "zod";

/**
 * Invite codes: the master generates a code, hands it to a player over any
 * channel, and registration consumes it. Codes are single-use by default;
 * multi-use and expiring codes are supported via invites.create input.
 */

export const inviteCodeSchema = z.string().trim().min(4).max(64);

export const inviteCreateInputSchema = z.object({
  /** How many registrations the code allows. Defaults to 1. */
  maxUses: z.number().int().min(1).max(100).optional(),
  /** Lifetime in hours from creation; null/omitted = never expires. */
  expiresInHours: z.number().int().min(1).max(720).nullish(),
});
export type InviteCreateInput = z.infer<typeof inviteCreateInputSchema>;

export const inviteIdInputSchema = z.object({
  id: z.number().int().positive(),
});
export type InviteIdInput = z.infer<typeof inviteIdInputSchema>;

/** Safe DTO: codes are visible to the master only (router enforces it). */
export interface InviteDto {
  id: number;
  code: string;
  createdBy: number;
  createdByName: string;
  maxUses: number;
  uses: number;
  revoked: boolean;
  /** ISO-8601 or null for a non-expiring code. */
  expiresAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}
