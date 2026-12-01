import { createFileRoute } from "@tanstack/react-router";
import { CockpitDashboard } from "@/components/cockpit/CockpitDashboard";

const T = "لوحة القيادة — PHIF Tracker";
const D = "لوحة قيادة PHIF Tracker لمتابعة المستفيدين المستحقين والمتأخرين والصرف والتكلفة وأدوية التجهيز والمزامنة.";

export const Route = createFileRoute("/management/cockpit")({
  component: CockpitDashboard,
  head: () => ({ meta: [{ title: T }, { name: "description", content: D }, { property: "og:title", content: T }, { property: "og:description", content: D }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" }] }),
});
