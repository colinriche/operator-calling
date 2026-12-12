export const dynamic = "force-dynamic";

import type { Metadata } from "next";
import { DesktopLogin } from "@/components/auth/DesktopLogin";
import { normalizeDesktopCode } from "@/lib/desktop-login";

export const metadata: Metadata = { title: "Sign in the Operator desktop app", robots: { index: false } };

interface Props {
  searchParams: Promise<{ code?: string }>;
}

/** The desktop app opens this page with its sign-in code; the person verifies their phone here. */
export default async function DesktopLoginPage({ searchParams }: Props) {
  const { code } = await searchParams;
  return <DesktopLogin code={normalizeDesktopCode(code)} />;
}
