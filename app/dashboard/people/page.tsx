import type { Metadata } from "next";
import { PeoplePageContent } from "@/components/dashboard/PeoplePageContent";

export const metadata: Metadata = { title: "People" };
export const dynamic = "force-dynamic";

export default function PeoplePage() {
  return <PeoplePageContent />;
}
