import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const input = z
  .object({
    view: z.enum(["dashboard", "patients"]),
    q: z.string().max(200).default(""),
    filter: z.enum([
      "active",
      "all",
      "favorite",
      "overdue",
      "old_follow_up",
      "partial",
      "shared",
      "has_phone",
      "no_phone",
      "review",
      "archived",
      "suspended",
    ]),
    offset: z.number().int().min(0).default(0),
    version: z.string().max(64).optional(),
  })
  .strict();
export type PatientPageInput = z.infer<typeof input>;

export const getDashboardPatientStats = createServerFn({ method: "GET" }).handler(async () => {
  const { readDashboardPatientStats } = await import("./patient-list.server");
  return readDashboardPatientStats();
});

export const getPatientStatusPage = createServerFn({ method: "POST" })
  .inputValidator((value: unknown) => input.parse(value))
  .handler(async ({ data }) => {
    const { readPatientStatusPage } = await import("./patient-list.server");
    return readPatientStatusPage(data);
  });
